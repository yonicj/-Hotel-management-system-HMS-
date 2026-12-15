import { Request, Response, NextFunction } from 'express';
import * as service from './tax-rules.service';
import { sendSuccess } from '../../shared/utils/response';

export async function listTaxRules(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.listTaxRules(req.user!.hotelId));
  } catch (e) {
    next(e);
  }
}

export async function updateTaxRule(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.updateTaxRule(req.params.id, req.user!.hotelId, req.body, req.user!.userId),
      'Tax rule updated (applies to future charges only)'
    );
  } catch (e) {
    next(e);
  }
}
