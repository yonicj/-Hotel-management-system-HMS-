import { Request, Response, NextFunction } from 'express';
import * as usersService from './users.service';
import { sendSuccess, sendCreated, sendPaginated } from '../../shared/utils/response';

export async function getUsers(req: Request, res: Response, next: NextFunction) {
  try {
    const { users, pagination } = await usersService.getUsers(
      req.user!.hotelId,
      req.query.page,
      req.query.limit
    );
    sendPaginated(res, users, pagination);
  } catch (err) {
    next(err);
  }
}

export async function getUserById(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await usersService.getUserById(req.params.id, req.user!.hotelId));
  } catch (err) {
    next(err);
  }
}

export async function createUser(req: Request, res: Response, next: NextFunction) {
  try {
    sendCreated(
      res,
      await usersService.createUser(
        req.body,
        req.user!.hotelId,
        req.user!.userId,
        req.user!.role
      ),
      'User created'
    );
  } catch (err) {
    next(err);
  }
}

export async function updateUser(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await usersService.updateUser(
        req.params.id,
        req.user!.hotelId,
        req.body,
        req.user!.userId,
        req.user!.role
      ),
      'User updated'
    );
  } catch (err) {
    next(err);
  }
}

export async function deactivateUser(req: Request, res: Response, next: NextFunction) {
  try {
    const user = await usersService.deactivateUser(
      req.params.id,
      req.user!.hotelId,
      req.user!.userId,
      req.user!.role
    );
    sendSuccess(res, user, 'User deactivated');
  } catch (err) {
    next(err);
  }
}

export async function assignRole(req: Request, res: Response, next: NextFunction) {
  try {
    const user = await usersService.assignRole(
      req.params.id,
      req.user!.hotelId,
      req.body.roleId,
      req.user!.userId,
      req.user!.role
    );
    sendSuccess(res, user, 'User role updated');
  } catch (err) {
    next(err);
  }
}

export async function resetPassword(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await usersService.resetPassword(
      req.params.id,
      req.user!.hotelId,
      req.user!.userId,
      req.user!.role
    );
    sendSuccess(res, result, 'Temporary password generated');
  } catch (err) {
    next(err);
  }
}
