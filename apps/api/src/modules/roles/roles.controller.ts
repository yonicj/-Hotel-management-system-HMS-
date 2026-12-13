import { Request, Response, NextFunction } from 'express';
import * as service from './roles.service';
import { sendSuccess, sendCreated } from '../../shared/utils/response';

export async function getRoles(_req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getRoles());
  } catch (err) {
    next(err);
  }
}

export async function getRoleById(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getRoleById(req.params.id));
  } catch (err) {
    next(err);
  }
}

export async function getPermissions(_req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getPermissions());
  } catch (err) {
    next(err);
  }
}

export async function createRole(req: Request, res: Response, next: NextFunction) {
  try {
    sendCreated(
      res,
      await service.createRole(req.body, req.user!.userId, req.user!.hotelId),
      'Role created'
    );
  } catch (err) {
    next(err);
  }
}

export async function updateRolePermissions(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.updateRolePermissions(
        req.params.id,
        req.body,
        req.user!.userId,
        req.user!.hotelId
      ),
      'Role permissions updated'
    );
  } catch (err) {
    next(err);
  }
}
