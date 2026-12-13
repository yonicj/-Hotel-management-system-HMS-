import { Router, Request, Response, NextFunction } from 'express';
import { ErrorCode } from '@ehms/types';
import { env } from '../../config/env';
import {
  loginController,
  refreshController,
  logoutController,
  meController,
  changePasswordController,
} from './auth.controller';
import { validate } from '../../shared/middleware/validate';
import { authenticate } from '../../shared/middleware/authenticate';
import { authRateLimiter } from '../../shared/middleware/rate-limiter';
import { AppError } from '../../shared/utils/app-error';
import { loginSchema, changePasswordSchema } from './auth.schema';

function requireAuthCsrf(req: Request, _res: Response, next: NextFunction): void {
  const requestedWith = req.get('X-Requested-With');
  if (!requestedWith || !requestedWith.trim()) {
    return next(
      new AppError('Missing required X-Requested-With header', 403, ErrorCode.FORBIDDEN)
    );
  }

  const origin = req.get('Origin');
  if (origin) {
    const allowedOrigins = env.CORS_ORIGIN.split(',')
      .map((o) => o.trim())
      .filter(Boolean);
    if (!allowedOrigins.includes(origin)) {
      return next(new AppError('Foreign Origin header rejected', 403, ErrorCode.FORBIDDEN));
    }
  }

  next();
}

const router = Router();

router.post('/login', authRateLimiter, validate(loginSchema), loginController);
router.post('/refresh', requireAuthCsrf, refreshController);
router.post('/logout', requireAuthCsrf, authenticate, logoutController);
router.get('/me', authenticate, meController);
router.post(
  '/change-password',
  authenticate,
  validate(changePasswordSchema),
  changePasswordController
);

export default router;
