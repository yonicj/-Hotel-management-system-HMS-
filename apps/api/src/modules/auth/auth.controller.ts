import { Request, Response, NextFunction } from 'express';
import { env } from '../../config/env';
import * as authService from './auth.service';
import { sendSuccess } from '../../shared/utils/response';

const REFRESH_COOKIE_BASE = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/api/auth',
};

const REFRESH_COOKIE_OPTIONS = {
  ...REFRESH_COOKIE_BASE,
  maxAge: 7 * 24 * 60 * 60 * 1000,
};

export async function loginController(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await authService.login(req.body);
    res.cookie('refreshToken', result.refreshToken, REFRESH_COOKIE_OPTIONS);
    sendSuccess(
      res,
      {
        accessToken: result.accessToken,
        user: result.user,
      },
      'Login successful'
    );
  } catch (err) {
    next(err);
  }
}

export async function refreshController(req: Request, res: Response, next: NextFunction) {
  try {
    const token = req.cookies?.refreshToken;
    const result = await authService.refreshTokens(token);
    res.cookie('refreshToken', result.refreshToken, REFRESH_COOKIE_OPTIONS);
    sendSuccess(res, { accessToken: result.accessToken }, 'Token refreshed');
  } catch (err) {
    next(err);
  }
}

export async function logoutController(req: Request, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;
    const accessToken = authHeader?.startsWith('Bearer ') ? authHeader.split(' ')[1] : req.token;
    const refreshToken = req.cookies?.refreshToken;

    await authService.logout(req.user!.userId, accessToken, refreshToken);
    res.clearCookie('refreshToken', REFRESH_COOKIE_BASE);
    sendSuccess(res, null, 'Logged out successfully');
  } catch (err) {
    next(err);
  }
}

export async function meController(req: Request, res: Response, next: NextFunction) {
  try {
    const profile = await authService.getUserProfile(req.user!.userId);
    sendSuccess(res, profile, 'Current user profile');
  } catch (err) {
    next(err);
  }
}

export async function changePasswordController(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await authService.changePassword(req.user!.userId, req.body);
    sendSuccess(res, result, 'Password updated successfully');
  } catch (err) {
    next(err);
  }
}
