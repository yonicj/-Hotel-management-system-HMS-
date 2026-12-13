import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { authenticate, hashAuthToken } from './authenticate';
import { env } from '../../config/env';
import { redis } from '../../config/redis';
import { prisma } from '../../config/database';
import { AppError } from '../utils/app-error';
import { ErrorCode } from '@ehms/types';

vi.mock('../../config/redis', () => ({
  redis: {
    get: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
  },
}));

vi.mock('../../config/database', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
    },
  },
}));

describe('authenticate middleware', () => {
  let req: Partial<Request>;
  let res: Partial<Response>;
  let next: NextFunction;

  beforeEach(() => {
    vi.clearAllMocks();
    req = { headers: {}, baseUrl: '/api/rooms', path: '/', originalUrl: '/api/rooms' };
    res = {};
    next = vi.fn() as unknown as NextFunction;
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      isActive: true,
      mustChangePassword: false,
    } as any);
  });

  it('should return 401 UNAUTHORIZED when Authorization header is missing', async () => {
    await authenticate(req as Request, res as Response, next);

    expect(next).toHaveBeenCalledTimes(1);
    const err = (next as any).mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(401);
    expect(err.code).toBe(ErrorCode.UNAUTHORIZED);
    expect(err.message).toBe('Authentication required');
  });

  it('should fail closed with 503 SERVICE_UNAVAILABLE when Redis is unreachable', async () => {
    const token = jwt.sign(
      { userId: 'user-123', email: 'a@b.com', role: 'Receptionist', hotelId: 'h1' },
      env.JWT_ACCESS_SECRET
    );
    req.headers = { authorization: `Bearer ${token}` };

    vi.mocked(redis.get).mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:6379'));

    await authenticate(req as Request, res as Response, next);

    expect(next).toHaveBeenCalledTimes(1);
    const err = (next as any).mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(503);
    expect(err.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
  });

  it('should return 401 UNAUTHORIZED when hashed token is blacklisted/revoked', async () => {
    const token = 'revoked-token-xyz';
    req.headers = { authorization: `Bearer ${token}` };

    vi.mocked(redis.get).mockResolvedValueOnce('1');

    await authenticate(req as Request, res as Response, next);

    expect(redis.get).toHaveBeenCalledWith(`bl:access:${hashAuthToken(token)}`);
    expect(next).toHaveBeenCalledTimes(1);
    const err = (next as any).mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(401);
    expect(err.code).toBe(ErrorCode.UNAUTHORIZED);
    expect(err.message).toBe('Token has been revoked');
  });

  it('should return 401 UNAUTHORIZED when token has invalid signature', async () => {
    req.headers = { authorization: 'Bearer invalid.jwt.token' };
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    await authenticate(req as Request, res as Response, next);

    expect(next).toHaveBeenCalledTimes(1);
    const err = (next as any).mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(401);
    expect(err.code).toBe(ErrorCode.UNAUTHORIZED);
    expect(err.message).toBe('Invalid or expired token');
  });

  it('should authenticate valid token and populate req.user and req.token', async () => {
    const payload = {
      userId: 'user-123',
      email: 'admin@grandhotel.com',
      role: 'Super Admin',
      hotelId: 'hotel-001',
    };
    const token = jwt.sign(payload, env.JWT_ACCESS_SECRET);
    req.headers = { authorization: `Bearer ${token}` };
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    await authenticate(req as Request, res as Response, next);

    expect(next).toHaveBeenCalledWith();
    expect(req.user).toBeDefined();
    expect(req.user?.userId).toBe('user-123');
    expect(req.user?.email).toBe('admin@grandhotel.com');
    expect(req.token).toBe(token);
  });

  it('blocks non-exempt routes with 403 PASSWORD_CHANGE_REQUIRED when mustChangePassword is true', async () => {
    const token = jwt.sign(
      { userId: 'user-123', email: 'a@b.com', role: 'Super Admin', hotelId: 'h1' },
      env.JWT_ACCESS_SECRET
    );
    req.headers = { authorization: `Bearer ${token}` };
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      isActive: true,
      mustChangePassword: true,
    } as any);

    await authenticate(req as Request, res as Response, next);

    const err = (next as any).mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(403);
    expect(err.code).toBe(ErrorCode.PASSWORD_CHANGE_REQUIRED);

    // Exempt routes (/api/auth/me, /api/auth/change-password, /api/auth/logout) succeed
    for (const exemptPath of ['/api/auth/me', '/api/auth/change-password', '/api/auth/logout']) {
      const n2 = vi.fn() as unknown as NextFunction;
      const r2 = {
        headers: { authorization: `Bearer ${token}` },
        baseUrl: '/api/auth',
        path: exemptPath.replace('/api/auth', ''),
        originalUrl: exemptPath,
      } as Partial<Request>;
      vi.mocked(redis.get).mockResolvedValueOnce(null);
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        isActive: true,
        mustChangePassword: true,
      } as any);

      await authenticate(r2 as Request, res as Response, n2);
      expect(n2).toHaveBeenCalledWith();
    }
  });
});
