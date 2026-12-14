import { Request, Response, NextFunction } from 'express';
import * as service from './front-desk.service';
import { sendPaginated, sendSuccess } from '../../shared/utils/response';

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
    const { items, pagination } = await service.getArrivals(
      req.user!.hotelId,
      req.query.date as string | undefined,
      req.query.page,
      req.query.limit
    );
    sendPaginated(res, items, pagination);
  } catch (e) {
    next(e);
  }
}

export async function getDepartures(req: Request, res: Response, next: NextFunction) {
  try {
    const { items, pagination } = await service.getDepartures(
      req.user!.hotelId,
      req.query.date as string | undefined,
      req.query.page,
      req.query.limit
    );
    sendPaginated(res, items, pagination);
  } catch (e) {
    next(e);
  }
}

export async function getInHouse(req: Request, res: Response, next: NextFunction) {
  try {
    const { items, pagination } = await service.getInHouse(
      req.user!.hotelId,
      req.query.page,
      req.query.limit
    );
    sendPaginated(res, items, pagination);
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

export async function getSummary(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getSummary(req.user!.hotelId));
  } catch (e) {
    next(e);
  }
}

export async function extendStay(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await service.extendStay(
      req.params.reservationId,
      req.body,
      req.user!.userId,
      req.user!.hotelId
    );
    sendSuccess(res, result, 'Stay extended');
  } catch (e) {
    next(e);
  }
}

export async function shortenStay(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await service.shortenStay(
      req.params.reservationId,
      req.body,
      req.user!.userId,
      req.user!.hotelId
    );
    sendSuccess(res, result, 'Stay shortened');
  } catch (e) {
    next(e);
  }
}

export async function moveRoom(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await service.moveRoom(
      req.params.reservationId,
      req.body,
      req.user!.userId,
      req.user!.hotelId,
      req.user!.role
    );
    sendSuccess(res, result, 'Guest moved to new room');
  } catch (e) {
    next(e);
  }
}

export async function undoCheckIn(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await service.undoCheckIn(
      req.params.reservationId,
      req.body ?? {},
      req.user!.userId,
      req.user!.hotelId,
      req.user!.role
    );
    sendSuccess(res, result, 'Check-in undone');
  } catch (e) {
    next(e);
  }
}
