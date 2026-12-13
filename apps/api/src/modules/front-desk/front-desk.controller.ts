import { Request, Response, NextFunction } from 'express';
import * as service from './front-desk.service';
import { sendSuccess } from '../../shared/utils/response';

export async function checkIn(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await service.checkIn(
      req.params.reservationId,
      req.user!.userId,
      req.body?.roomId,
      req.user!.hotelId,
      req.user!.role,
      req.body
    );
    sendSuccess(res, result, 'Guest checked in');
  } catch (e) {
    next(e);
  }
}

export async function walkInCheckIn(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await service.walkInCheckIn(
      req.body,
      req.user!.userId,
      req.user!.hotelId
    );
    sendSuccess(res, result, 'Walk-in guest checked in', 201);
  } catch (e) {
    next(e);
  }
}

export async function checkOut(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await service.checkOut(
      req.params.reservationId,
      req.user!.userId,
      req.user!.hotelId,
      req.user!.role,
      req.body
    );
    sendSuccess(res, result, 'Guest checked out');
  } catch (e) {
    next(e);
  }
}

export async function getArrivals(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.getArrivals(req.user!.hotelId, req.query.date as string | undefined)
    );
  } catch (e) {
    next(e);
  }
}

export async function getDepartures(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.getDepartures(req.user!.hotelId, req.query.date as string | undefined)
    );
  } catch (e) {
    next(e);
  }
}

export async function getInHouse(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getInHouse(req.user!.hotelId));
  } catch (e) {
    next(e);
  }
}

export async function getRoomRack(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getRoomRack(req.user!.hotelId));
  } catch (e) {
    next(e);
  }
}
