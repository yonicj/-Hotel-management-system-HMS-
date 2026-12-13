import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../../config/database';
import { redis } from '../../config/redis';
import { env } from '../../config/env';
import { AppError } from '../../shared/utils/app-error';
import { hashAuthToken } from '../../shared/middleware/authenticate';
import { ErrorCode } from '@ehms/types';
import { PERMISSIONS } from '@ehms/config';
import { recordAuditLog, AUDIT_ACTIONS } from '../../shared/utils/audit';
import { ChangePasswordInput, LoginInput } from './auth.schema';

const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;
const LOCKOUT_MAX_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;

interface RefreshFamilyRecord {
  userId: string;
  currentHash: string;
}

interface UsedRefreshRecord {
  familyId: string;
  userId: string;
}

async function withAuthRedis<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (err: any) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError(
      'Authentication service temporarily unavailable',
      503,
      ErrorCode.SERVICE_UNAVAILABLE
    );
  }
}

async function trackUserTokenFamily(userId: string, familyId: string): Promise<void> {
  const key = `auth:rt:families:${userId}`;
  const raw = await redis.get(key);
  let families: string[] = [];
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) families = parsed;
    } catch {
      families = [];
    }
  }
  const next = [...families.filter((id) => id !== familyId).slice(-19), familyId];
  await redis.set(key, JSON.stringify(next), 'EX', REFRESH_TTL_SECONDS);
}

async function revokeAllUserTokenFamilies(userId: string, extraFamilyId?: string): Promise<void> {
  const key = `auth:rt:families:${userId}`;
  const raw = await redis.get(key);
  const families = new Set<string>();
  if (extraFamilyId) families.add(extraFamilyId);

  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const id of parsed) families.add(String(id));
      }
    } catch {
      // Ignore malformed list
    }
  }

  for (const familyId of families) {
    await redis.del(`auth:rt:family:${familyId}`);
  }
  await redis.del(key);
}

export async function getUserProfile(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      role: {
        include: {
          rolePermissions: {
            include: { permission: true },
          },
        },
      },
      hotel: true,
    },
  });

  if (!user) {
    throw new AppError('User not found', 404, ErrorCode.NOT_FOUND);
  }

  const permissions =
    user.role?.name === 'Super Admin' || user.role?.name === 'SUPER_ADMIN'
      ? Object.values(PERMISSIONS)
      : (user.role?.rolePermissions || []).map(
          (rp: any) => `${rp.permission.resource}:${rp.permission.action}`
        );

  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    hotelId: user.hotelId,
    hotelName: user.hotel?.name || 'Grand HMS Hotel',
    role: user.role.name,
    mustChangePassword: Boolean(user.mustChangePassword),
    permissions,
  };
}

export async function login(input: LoginInput) {
  const user = await prisma.user.findUnique({
    where: { email: input.email },
    include: {
      role: {
        include: {
          rolePermissions: {
            include: { permission: true },
          },
        },
      },
      hotel: true,
    },
  });

  if (!user) {
    await recordAuditLog({
      userId: 'system',
      action: AUDIT_ACTIONS.LOGIN_FAILED,
      entityType: 'User',
      entityId: input.email,
      changes: { attemptedEmail: input.email, reason: 'USER_NOT_FOUND' },
    });
    throw new AppError('Invalid email or password', 401, ErrorCode.UNAUTHORIZED);
  }

  if (!user.isActive) {
    await recordAuditLog({
      hotelId: user.hotelId,
      userId: user.id,
      action: AUDIT_ACTIONS.LOGIN_FAILED,
      entityType: 'User',
      entityId: user.id,
      changes: { attemptedEmail: input.email, reason: 'ACCOUNT_INACTIVE' },
    });
    throw new AppError('Invalid email or password', 401, ErrorCode.UNAUTHORIZED);
  }

  if (user.lockedUntil && new Date(user.lockedUntil) > new Date()) {
    await recordAuditLog({
      hotelId: user.hotelId,
      userId: user.id,
      action: AUDIT_ACTIONS.LOGIN_FAILED,
      entityType: 'User',
      entityId: user.id,
      changes: { attemptedEmail: input.email, reason: 'ACCOUNT_LOCKED', lockedUntil: user.lockedUntil },
    });
    throw new AppError(
      'Account is temporarily locked due to too many failed login attempts',
      401,
      ErrorCode.UNAUTHORIZED
    );
  }

  const isMatch = await bcrypt.compare(input.password, user.passwordHash);
  if (!isMatch) {
    const nextFailedCount = (user.failedLoginCount ?? 0) + 1;
    const lockedUntil =
      nextFailedCount >= LOCKOUT_MAX_ATTEMPTS
        ? new Date(Date.now() + LOCKOUT_DURATION_MS)
        : null;

    await prisma.user.update({
      where: { id: user.id },
      data: {
        failedLoginCount: nextFailedCount,
        ...(lockedUntil ? { lockedUntil } : {}),
      },
    });

    await recordAuditLog({
      hotelId: user.hotelId,
      userId: user.id,
      action: AUDIT_ACTIONS.LOGIN_FAILED,
      entityType: 'User',
      entityId: user.id,
      changes: { attemptedEmail: input.email, reason: 'INVALID_PASSWORD' },
    });
    throw new AppError('Invalid email or password', 401, ErrorCode.UNAUTHORIZED);
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { lastLogin: new Date(), failedLoginCount: 0, lockedUntil: null },
  });

  const familyId = crypto.randomUUID();
  const payload = {
    userId: user.id,
    email: user.email,
    role: user.role.name,
    hotelId: user.hotelId,
    familyId,
    jti: crypto.randomUUID(),
  };

  const accessToken = jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_EXPIRES_IN,
  } as any);

  const refreshToken = jwt.sign(payload, env.JWT_REFRESH_SECRET, {
    expiresIn: env.JWT_REFRESH_EXPIRES_IN,
  } as any);

  const refreshHash = hashAuthToken(refreshToken);

  await withAuthRedis(async () => {
    const familyData: RefreshFamilyRecord = {
      userId: user.id,
      currentHash: refreshHash,
    };
    await redis.set(
      `auth:rt:family:${familyId}`,
      JSON.stringify(familyData),
      'EX',
      REFRESH_TTL_SECONDS
    );
    await trackUserTokenFamily(user.id, familyId);
  });

  await recordAuditLog({
    hotelId: user.hotelId,
    userId: user.id,
    action: AUDIT_ACTIONS.LOGIN_SUCCESS,
    entityType: 'User',
    entityId: user.id,
    changes: {
      email: user.email,
      role: user.role.name,
      hotelId: user.hotelId,
    },
  });

  const permissions =
    user.role?.name === 'Super Admin' || user.role?.name === 'SUPER_ADMIN'
      ? Object.values(PERMISSIONS)
      : (user.role?.rolePermissions || []).map(
          (rp: any) => `${rp.permission.resource}:${rp.permission.action}`
        );

  return {
    accessToken,
    refreshToken,
    user: {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role.name,
      hotelId: user.hotelId,
      hotelName: user.hotel?.name || 'Grand HMS Hotel',
      mustChangePassword: Boolean(user.mustChangePassword),
      permissions,
    },
  };
}

export async function refreshTokens(token: string) {
  if (!token) {
    throw new AppError('Refresh token required', 401, ErrorCode.UNAUTHORIZED);
  }

  const tokenHash = hashAuthToken(token);

  // 1. Check explicit revocation blacklist (fail closed with 503 if Redis unreachable)
  const isRevoked = await withAuthRedis(() => redis.get(`bl:refresh:${tokenHash}`));
  if (isRevoked) {
    throw new AppError('Refresh token has been revoked', 401, ErrorCode.UNAUTHORIZED);
  }

  // 2. Validate token signature and expiration
  let payload: {
    userId: string;
    email: string;
    role: string;
    hotelId: string;
    familyId?: string;
  };
  try {
    payload = jwt.verify(token, env.JWT_REFRESH_SECRET) as any;
  } catch {
    throw new AppError('Invalid or expired refresh token', 401, ErrorCode.UNAUTHORIZED);
  }

  const familyId = payload.familyId || payload.userId;

  // 3. Detect reuse of already rotated tokens and validate against stored hashed token
  const usedRaw = await withAuthRedis(() => redis.get(`auth:rt:used:${tokenHash}`));
  const familyRaw = await withAuthRedis(() => redis.get(`auth:rt:family:${familyId}`));

  if (usedRaw) {
    let usedFamilyId = familyId;
    try {
      const parsed = JSON.parse(usedRaw) as UsedRefreshRecord;
      if (parsed.familyId) usedFamilyId = parsed.familyId;
    } catch {
      // Ignore parse issues
    }

    await withAuthRedis(() => revokeAllUserTokenFamilies(payload.userId, usedFamilyId));
    await recordAuditLog({
      hotelId: payload.hotelId,
      userId: payload.userId,
      action: AUDIT_ACTIONS.TOKEN_REUSE_DETECTED,
      entityType: 'User',
      entityId: payload.userId,
      changes: {
        familyId: usedFamilyId,
        reason: 'ROTATED_REFRESH_TOKEN_REUSED',
      },
    });
    throw new AppError(
      'Refresh token reuse detected; session revoked',
      401,
      ErrorCode.UNAUTHORIZED
    );
  }

  if (!familyRaw) {
    throw new AppError('Invalid or expired refresh token', 401, ErrorCode.UNAUTHORIZED);
  }

  let familyRecord: RefreshFamilyRecord;
  try {
    familyRecord = JSON.parse(familyRaw) as RefreshFamilyRecord;
  } catch {
    throw new AppError('Invalid or expired refresh token', 401, ErrorCode.UNAUTHORIZED);
  }

  if (familyRecord.currentHash !== tokenHash) {
    await withAuthRedis(() => revokeAllUserTokenFamilies(payload.userId, familyId));
    await recordAuditLog({
      hotelId: payload.hotelId,
      userId: payload.userId,
      action: AUDIT_ACTIONS.TOKEN_REUSE_DETECTED,
      entityType: 'User',
      entityId: payload.userId,
      changes: {
        familyId,
        reason: 'REFRESH_TOKEN_HASH_MISMATCH',
      },
    });
    throw new AppError(
      'Refresh token reuse detected; session revoked',
      401,
      ErrorCode.UNAUTHORIZED
    );
  }

  // 4. Verify user existence and active status in DB
  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    include: { role: true },
  });

  if (!user || !user.isActive) {
    await withAuthRedis(async () => {
      await revokeAllUserTokenFamilies(payload.userId, familyId);
      await redis.set(`bl:refresh:${tokenHash}`, '1', 'EX', REFRESH_TTL_SECONDS);
    });
    throw new AppError('User account is inactive or no longer exists', 401, ErrorCode.UNAUTHORIZED);
  }

  // 5. Rotate within the same family and store only hashes in Redis
  const tokenPayload = {
    userId: user.id,
    email: user.email,
    role: user.role.name,
    hotelId: user.hotelId,
    familyId,
    jti: crypto.randomUUID(),
  };

  const newAccessToken = jwt.sign(tokenPayload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_EXPIRES_IN,
  } as any);

  const newRefreshToken = jwt.sign(tokenPayload, env.JWT_REFRESH_SECRET, {
    expiresIn: env.JWT_REFRESH_EXPIRES_IN,
  } as any);

  const newHash = hashAuthToken(newRefreshToken);

  await withAuthRedis(async () => {
    const usedRecord: UsedRefreshRecord = { familyId, userId: user.id };
    await redis.set(
      `auth:rt:used:${tokenHash}`,
      JSON.stringify(usedRecord),
      'EX',
      REFRESH_TTL_SECONDS
    );
    const nextFamily: RefreshFamilyRecord = {
      userId: user.id,
      currentHash: newHash,
    };
    await redis.set(
      `auth:rt:family:${familyId}`,
      JSON.stringify(nextFamily),
      'EX',
      REFRESH_TTL_SECONDS
    );
  });

  await recordAuditLog({
    hotelId: user.hotelId,
    userId: user.id,
    action: AUDIT_ACTIONS.TOKEN_REFRESH,
    entityType: 'User',
    entityId: user.id,
    changes: {
      email: user.email,
      familyId,
    },
  });

  return {
    accessToken: newAccessToken,
    refreshToken: newRefreshToken,
  };
}

export async function logout(userId: string, accessToken?: string, refreshToken?: string) {
  let tokenFamilyId: string | undefined;
  if (refreshToken) {
    try {
      const decoded = jwt.decode(refreshToken) as { familyId?: string } | null;
      tokenFamilyId = decoded?.familyId;
    } catch {
      // Ignore decode failure
    }
  }

  await withAuthRedis(async () => {
    await revokeAllUserTokenFamilies(userId, tokenFamilyId);

    if (refreshToken) {
      await redis.set(
        `bl:refresh:${hashAuthToken(refreshToken)}`,
        '1',
        'EX',
        REFRESH_TTL_SECONDS
      );
    }

    if (accessToken) {
      const accessHash = hashAuthToken(accessToken);
      try {
        const decoded = jwt.decode(accessToken) as { exp?: number } | null;
        const exp = decoded?.exp;
        const now = Math.floor(Date.now() / 1000);
        const ttl = exp && exp > now ? exp - now : 15 * 60;
        await redis.set(`bl:access:${accessHash}`, '1', 'EX', ttl);
      } catch {
        await redis.set(`bl:access:${accessHash}`, '1', 'EX', 15 * 60);
      }
    }
  });

  await recordAuditLog({
    userId,
    action: AUDIT_ACTIONS.LOGOUT,
    entityType: 'User',
    entityId: userId,
    changes: {
      timestamp: new Date().toISOString(),
    },
  });
}

export async function changePassword(userId: string, input: ChangePasswordInput) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!user || !user.isActive) {
    throw new AppError('User not found', 404, ErrorCode.NOT_FOUND);
  }

  const isCurrentValid = await bcrypt.compare(input.currentPassword, user.passwordHash);
  if (!isCurrentValid) {
    throw new AppError('Current password is incorrect', 400, ErrorCode.VALIDATION_ERROR);
  }

  if (input.currentPassword === input.newPassword) {
    throw new AppError(
      'New password must be different from current password',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  const newHash = await bcrypt.hash(input.newPassword, 12);
  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash: newHash,
      mustChangePassword: false,
    },
  });

  await withAuthRedis(() => revokeAllUserTokenFamilies(user.id));

  await recordAuditLog({
    hotelId: user.hotelId,
    userId: user.id,
    action: AUDIT_ACTIONS.PASSWORD_CHANGED,
    entityType: 'User',
    entityId: user.id,
    changes: {
      mustChangePasswordCleared: user.mustChangePassword,
    },
  });

  return { mustChangePassword: false };
}
