import { Request, Response, NextFunction } from 'express';
import * as service from './service-orders.service';
import { sendCreated, sendSuccess } from '../../shared/utils/response';

export async function listServiceOrders(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.listServiceOrders(req.user!.hotelId, req.query as any));
  } catch (e) {
    next(e);
  }
}

export async function getServiceOrderById(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getServiceOrderById(req.params.id, req.user!.hotelId));
  } catch (e) {
    next(e);
  }
}

export async function createServiceOrder(req: Request, res: Response, next: NextFunction) {
  try {
    sendCreated(
      res,
      await service.createServiceOrder(req.user!.hotelId, req.body, req.user!.userId),
      'Service order posted'
    );
  } catch (e) {
    next(e);
  }
}

export async function cancelServiceOrder(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.cancelServiceOrder(req.params.id, req.user!.hotelId, req.body, req.user!.userId),
      'Service order cancelled'
    );
  } catch (e) {
    next(e);
  }
}
