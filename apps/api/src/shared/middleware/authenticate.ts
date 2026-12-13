import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { ErrorCode } from '@ehms/types';
import { env } from '../../config/env';
import { redis } from '../../config/redis';
import { prisma } from '../../config/database';
import { AppError } from '../utils/app-error';

export interface JwtPayload {
  userId: string;
  email: string;
  role: string;
  hotelId: string;
  familyId?: string;
  jti?: string;
  exp?: number;
}

// Extend Express Request to include authenticated user and token
declare global {
  namespace Express {
    interface Request {
      user?: JwtPayload;
      token?: string;
    }
  }
}

export function hashAuthToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

const PASSWORD_CHANGE_EXEMPT_SUFFIXES = [
  '/api/auth/change-password',
  '/api/auth/me',
  '/api/auth/logout',
];

function isPasswordChangeExemptRoute(req: Request): boolean {
  const fullPath = `${req.baseUrl || ''}${req.path || ''}`.replace(/\/+$/, '');
  const rawPath = (req.originalUrl || '').split('?')[0].replace(/\/+$/, '');
  const candidate = fullPath || rawPath;
  return PASSWORD_CHANGE_EXEMPT_SUFFIXES.some(
    (suffix) => candidate === suffix || candidate.endsWith(suffix)
  );
}

export async function verifyAccessToken(token: string): Promise<JwtPayload> {
  // Fail closed with 503 if Redis is unreachable for revocation checks
  let isRevoked: string | null;
  try {
    isRevoked = await redis.get(`bl:access:${hashAuthToken(token)}`);
  } catch {
    throw new AppError(
      'Authentication service temporarily unavailable',
      503,
      ErrorCode.SERVICE_UNAVAILABLE
    );
  }

  if (isRevoked) {
    throw new AppError('Token has been revoked', 401, ErrorCode.UNAUTHORIZED);
  }

  try {
    return jwt.verify(token, env.JWT_ACCESS_SECRET) as JwtPayload;
  } catch (err: any) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError('Invalid or expired token', 401, ErrorCode.UNAUTHORIZED);
  }
}

export async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return next(new AppError('Authentication required', 401, ErrorCode.UNAUTHORIZED));
  }

  const token = authHeader.split(' ')[1];

  try {
    const payload = await verifyAccessToken(token);

    const dbUser = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { isActive: true, mustChangePassword: true },
    });

    if (!dbUser || !dbUser.isActive) {
      return next(
        new AppError('User account is inactive or no longer exists', 401, ErrorCode.UNAUTHORIZED)
      );
    }

    req.user = payload;
    req.token = token;

    if (dbUser.mustChangePassword && !isPasswordChangeExemptRoute(req)) {
      return next(
        new AppError(
          'Password change is required before accessing this resource',
          403,
          ErrorCode.PASSWORD_CHANGE_REQUIRED
        )
      );
    }

    next();
  } catch (err: any) {
    if (err instanceof AppError) {
      return next(err);
    }
    return next(new AppError('Invalid or expired token', 401, ErrorCode.UNAUTHORIZED));
  }
}
