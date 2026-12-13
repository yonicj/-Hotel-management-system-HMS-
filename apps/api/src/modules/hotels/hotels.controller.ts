import { Request, Response, NextFunction } from 'express';
import * as service from './hotels.service';
import { sendSuccess } from '../../shared/utils/response';

export async function getMyHotel(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getHotelById(req.user!.hotelId, req.user!.hotelId));
  } catch (err) {
    next(err);
  }
}

export async function updateMyHotel(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.updateHotel(req.user!.hotelId, req.body, req.user!.userId, req.user!.hotelId),
      'Hotel updated'
    );
  } catch (err) {
    next(err);
  }
}

export async function getHotels(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getHotels(req.user!.hotelId));
  } catch (err) {
    next(err);
  }
}

export async function getHotelById(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getHotelById(req.params.id, req.user!.hotelId));
  } catch (err) {
    next(err);
  }
}

export async function updateHotel(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.updateHotel(req.params.id, req.body, req.user!.userId, req.user!.hotelId),
      'Hotel updated'
    );
  } catch (err) {
    next(err);
  }
}
