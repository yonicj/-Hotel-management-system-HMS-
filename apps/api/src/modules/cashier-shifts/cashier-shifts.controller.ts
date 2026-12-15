import { Request, Response, NextFunction } from 'express';
import * as service from './cashier-shifts.service';
import { sendCreated, sendSuccess } from '../../shared/utils/response';

export async function openShift(req: Request, res: Response, next: NextFunction) {
  try {
    sendCreated(
      res,
      await service.openShift(req.user!.hotelId, req.user!.userId, req.body),
      'Cashier shift opened'
    );
  } catch (e) {
    next(e);
  }
}

export async function getCurrentShift(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.getCurrentShift(req.user!.hotelId, req.user!.userId)
    );
  } catch (e) {
    next(e);
  }
}

export async function closeShift(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.closeShift(
        req.params.id,
        req.user!.hotelId,
        req.user!.userId,
        req.user!.role,
        req.body
      ),
      'Cashier shift closed'
    );
  } catch (e) {
    next(e);
  }
}

export async function listShifts(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.listShifts(
        req.user!.hotelId,
        req.user!.userId,
        req.user!.role,
        req.query as any
      )
    );
  } catch (e) {
    next(e);
  }
}
