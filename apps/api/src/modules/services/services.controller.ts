import { Request, Response, NextFunction } from 'express';
import * as service from './services.service';
import { sendCreated, sendSuccess } from '../../shared/utils/response';

export async function listServices(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.listServices(req.user!.hotelId, req.query as any));
  } catch (e) {
    next(e);
  }
}

export async function getServiceById(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getServiceById(req.params.id, req.user!.hotelId));
  } catch (e) {
    next(e);
  }
}

export async function createService(req: Request, res: Response, next: NextFunction) {
  try {
    sendCreated(
      res,
      await service.createService(req.user!.hotelId, req.body, req.user!.userId),
      'Service created'
    );
  } catch (e) {
    next(e);
  }
}

export async function updateService(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.updateService(req.params.id, req.user!.hotelId, req.body, req.user!.userId),
      'Service updated'
    );
  } catch (e) {
    next(e);
  }
}

export async function deactivateService(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.deactivateService(req.params.id, req.user!.hotelId, req.user!.userId),
      'Service deactivated'
    );
  } catch (e) {
    next(e);
  }
}
