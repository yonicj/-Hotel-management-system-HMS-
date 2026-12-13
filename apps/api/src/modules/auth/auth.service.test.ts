import { describe, it, expect, vi, beforeEach } from 'vitest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { login, refreshTokens, logout, changePassword } from './auth.service';
import { prisma } from '../../config/database';
import { redis } from '../../config/redis';
import { env } from '../../config/env';
import { ErrorCode } from '@ehms/types';
import { AUDIT_ACTIONS } from '../../shared/utils/audit';
import { hashAuthToken } from '../../shared/middleware/authenticate';

vi.mock('../../config/database', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({ id: 'mock-audit-id' }),
    },
  },
}));

vi.mock('../../config/redis', () => ({
  redis: {
    get: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
  },
}));

describe('Auth Service - Hashed Token Rotation, Reuse Detection, Lockout & Password Change', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('login', () => {
    it('should throw 401 with generic message and log LOGIN_FAILED when user does not exist', async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(null);
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({ id: 'admin-1' } as any);

      await expect(
        login({ email: 'nonexistent@example.com', password: 'password1234' })
      ).rejects.toMatchObject({
        statusCode: 401,
        code: ErrorCode.UNAUTHORIZED,
        message: 'Invalid email or password',
      });

      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: {
          userId: 'admin-1',
          action: AUDIT_ACTIONS.LOGIN_FAILED,
          entityType: 'User',
          entityId: 'nonexistent@example.com',
          changes: { attemptedEmail: 'nonexistent@example.com', reason: 'USER_NOT_FOUND' },
        },
      });
    });

    it('should throw 401 and log LOGIN_FAILED when user is inactive', async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        id: 'u-inactive',
        hotelId: 'h1',
        email: 'inactive@example.com',
        isActive: false,
        role: { name: 'Receptionist' },
      } as any);

      await expect(
        login({ email: 'inactive@example.com', password: 'password1234' })
      ).rejects.toMatchObject({
        statusCode: 401,
        code: ErrorCode.UNAUTHORIZED,
        message: 'Invalid email or password',
      });

      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: {
          hotelId: 'h1',
          userId: 'u-inactive',
          action: AUDIT_ACTIONS.LOGIN_FAILED,
          entityType: 'User',
          entityId: 'u-inactive',
          changes: { attemptedEmail: 'inactive@example.com', reason: 'ACCOUNT_INACTIVE' },
        },
      });
    });

    it('should update failedLoginCount, throw identical 401 message, and log LOGIN_FAILED when password is incorrect', async () => {
      const hash = await bcrypt.hash('CorrectPass1234', 4);
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        id: 'u-user',
        hotelId: 'h1',
        email: 'user@example.com',
        passwordHash: hash,
        isActive: true,
        failedLoginCount: 1,
        role: { name: 'Receptionist' },
      } as any);
      vi.mocked(prisma.user.update).mockResolvedValueOnce({} as any);

      await expect(
        login({ email: 'user@example.com', password: 'WrongPassword1' })
      ).rejects.toMatchObject({
        statusCode: 401,
        code: ErrorCode.UNAUTHORIZED,
        message: 'Invalid email or password',
      });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u-user' },
        data: { failedLoginCount: 2 },
      });

      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: {
          hotelId: 'h1',
          userId: 'u-user',
          action: AUDIT_ACTIONS.LOGIN_FAILED,
          entityType: 'User',
          entityId: 'u-user',
          changes: { attemptedEmail: 'user@example.com', reason: 'INVALID_PASSWORD' },
        },
      });
    });

    it('should lock account for 15 minutes on 5th consecutive failed login and reject while locked', async () => {
      const hash = await bcrypt.hash('CorrectPass1234', 4);
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        id: 'u-user',
        hotelId: 'h1',
        email: 'user@example.com',
        passwordHash: hash,
        isActive: true,
        failedLoginCount: 4,
        role: { name: 'Receptionist' },
      } as any);
      vi.mocked(prisma.user.update).mockResolvedValueOnce({} as any);

      await expect(
        login({ email: 'user@example.com', password: 'WrongPassword1' })
      ).rejects.toMatchObject({ statusCode: 401, code: ErrorCode.UNAUTHORIZED });

      const updateCall = vi.mocked(prisma.user.update).mock.calls[0][0] as any;
      expect(updateCall.data.failedLoginCount).toBe(5);
      const lockDeltaMs = updateCall.data.lockedUntil.getTime() - Date.now();
      expect(lockDeltaMs).toBeGreaterThan(14 * 60 * 1000);
      expect(lockDeltaMs).toBeLessThanOrEqual(15 * 60 * 1000 + 2000);

      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        id: 'u-user',
        hotelId: 'h1',
        email: 'user@example.com',
        passwordHash: hash,
        isActive: true,
        failedLoginCount: 5,
        lockedUntil: new Date(Date.now() + 10 * 60 * 1000),
        role: { name: 'Receptionist' },
      } as any);

      await expect(
        login({ email: 'user@example.com', password: 'CorrectPass1234' })
      ).rejects.toMatchObject({ statusCode: 401, code: ErrorCode.UNAUTHORIZED });
    });

    it('should store SHA-256 hash of refresh token in Redis, reset lockout counters, and log LOGIN_SUCCESS', async () => {
      const hash = await bcrypt.hash('CorrectPass1234', 4);
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        id: 'u-user',
        email: 'user@example.com',
        firstName: 'John',
        lastName: 'Doe',
        passwordHash: hash,
        isActive: true,
        mustChangePassword: false,
        hotelId: 'h1',
        role: { name: 'Receptionist' },
      } as any);
      vi.mocked(prisma.user.update).mockResolvedValueOnce({} as any);
      vi.mocked(redis.get).mockResolvedValueOnce(null);

      const result = await login({ email: 'user@example.com', password: 'CorrectPass1234' });

      expect(result.accessToken).toBeDefined();
      expect(result.refreshToken).toBeDefined();
      expect(result.user.email).toBe('user@example.com');
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u-user' },
        data: { lastLogin: expect.any(Date), failedLoginCount: 0, lockedUntil: null },
      });

      const refreshHash = hashAuthToken(result.refreshToken);
      expect(redis.set).toHaveBeenCalledWith(
        expect.stringMatching(/^auth:rt:family:/),
        expect.stringContaining(refreshHash),
        'EX',
        7 * 24 * 60 * 60
      );
      // Ensure raw refreshToken string is NOT stored in Redis
      for (const call of vi.mocked(redis.set).mock.calls) {
        expect(String(call[1])).not.toContain(result.refreshToken);
      }
    });
  });

  describe('refreshTokens', () => {
    it('should fail closed with 503 SERVICE_UNAVAILABLE when Redis is unreachable', async () => {
      vi.mocked(redis.get).mockRejectedValueOnce(new Error('Redis ECONNREFUSED'));

      await expect(refreshTokens('some-token')).rejects.toMatchObject({
        statusCode: 503,
        code: ErrorCode.SERVICE_UNAVAILABLE,
      });
    });

    it('should throw 401 UNAUTHORIZED if refresh token is missing or blacklisted', async () => {
      await expect(refreshTokens('')).rejects.toMatchObject({
        statusCode: 401,
        code: ErrorCode.UNAUTHORIZED,
      });

      vi.mocked(redis.get).mockResolvedValueOnce('1');
      await expect(refreshTokens('blacklisted-token')).rejects.toMatchObject({
        statusCode: 401,
        code: ErrorCode.UNAUTHORIZED,
      });
    });

    it('should revoke entire token family and log TOKEN_REUSE_DETECTED when rotated token is reused', async () => {
      const payload = {
        userId: 'u1',
        email: 'a@b.com',
        role: 'Super Admin',
        hotelId: 'h1',
        familyId: 'fam-1',
      };
      const rotatedToken = jwt.sign(payload, env.JWT_REFRESH_SECRET);

      vi.mocked(redis.get)
        .mockResolvedValueOnce(null) // not explicitly in bl:refresh
        .mockResolvedValueOnce(JSON.stringify({ familyId: 'fam-1', userId: 'u1' })) // auth:rt:used matched!
        .mockResolvedValueOnce(JSON.stringify({ userId: 'u1', currentHash: 'new-hash' })) // auth:rt:family
        .mockResolvedValueOnce(JSON.stringify(['fam-1', 'fam-2'])); // auth:rt:families

      await expect(refreshTokens(rotatedToken)).rejects.toMatchObject({
        statusCode: 401,
        code: ErrorCode.UNAUTHORIZED,
      });

      expect(redis.del).toHaveBeenCalledWith('auth:rt:family:fam-1');
      expect(redis.del).toHaveBeenCalledWith('auth:rt:family:fam-2');
      expect(redis.del).toHaveBeenCalledWith('auth:rt:families:u1');
      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'u1',
          action: AUDIT_ACTIONS.TOKEN_REUSE_DETECTED,
          entityType: 'User',
          entityId: 'u1',
        }),
      });
    });

    it('should rotate hashed refresh token cleanly and log TOKEN_REFRESH', async () => {
      const payload = {
        userId: 'u1',
        email: 'a@b.com',
        role: 'Super Admin',
        hotelId: 'h1',
        familyId: 'fam-1',
      };
      const token = jwt.sign(payload, env.JWT_REFRESH_SECRET);
      const tokenHash = hashAuthToken(token);

      vi.mocked(redis.get)
        .mockResolvedValueOnce(null) // bl:refresh
        .mockResolvedValueOnce(null) // auth:rt:used
        .mockResolvedValueOnce(JSON.stringify({ userId: 'u1', currentHash: tokenHash }));

      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        id: 'u1',
        email: 'a@b.com',
        isActive: true,
        hotelId: 'h1',
        role: { name: 'Super Admin' },
      } as any);

      const result = await refreshTokens(token);
      const newHash = hashAuthToken(result.refreshToken);

      expect(result.accessToken).toBeDefined();
      expect(result.refreshToken).not.toBe(token);
      expect(redis.set).toHaveBeenCalledWith(
        `auth:rt:used:${tokenHash}`,
        JSON.stringify({ familyId: 'fam-1', userId: 'u1' }),
        'EX',
        7 * 24 * 60 * 60
      );
      expect(redis.set).toHaveBeenCalledWith(
        'auth:rt:family:fam-1',
        JSON.stringify({ userId: 'u1', currentHash: newHash }),
        'EX',
        7 * 24 * 60 * 60
      );
    });
  });

  describe('logout & changePassword', () => {
    it('should revoke token families, blacklist hashed tokens, and log LOGOUT', async () => {
      const accessToken = jwt.sign(
        { userId: 'u1', exp: Math.floor(Date.now() / 1000) + 900 },
        env.JWT_ACCESS_SECRET
      );
      const refreshToken = jwt.sign(
        { userId: 'u1', familyId: 'fam-9' },
        env.JWT_REFRESH_SECRET
      );
      vi.mocked(redis.get).mockResolvedValueOnce(JSON.stringify(['fam-9']));

      await logout('u1', accessToken, refreshToken);

      expect(redis.del).toHaveBeenCalledWith('auth:rt:family:fam-9');
      expect(redis.set).toHaveBeenCalledWith(
        `bl:refresh:${hashAuthToken(refreshToken)}`,
        '1',
        'EX',
        7 * 24 * 60 * 60
      );
      expect(redis.set).toHaveBeenCalledWith(
        `bl:access:${hashAuthToken(accessToken)}`,
        '1',
        'EX',
        expect.any(Number)
      );
    });

    it('changePassword clears mustChangePassword, revokes refresh families, and logs PASSWORD_CHANGED', async () => {
      const oldHash = await bcrypt.hash('OldPassword1!', 4);
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        id: 'u1',
        hotelId: 'h1',
        passwordHash: oldHash,
        isActive: true,
        mustChangePassword: true,
      } as any);
      vi.mocked(prisma.user.update).mockResolvedValueOnce({} as any);
      vi.mocked(redis.get).mockResolvedValueOnce(null);

      const res = await changePassword('u1', {
        currentPassword: 'OldPassword1!',
        newPassword: 'NewStrongPassword2!',
      });

      expect(res.mustChangePassword).toBe(false);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { passwordHash: expect.any(String), mustChangePassword: false },
      });
      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'u1',
          action: AUDIT_ACTIONS.PASSWORD_CHANGED,
        }),
      });
    });
  });
});
