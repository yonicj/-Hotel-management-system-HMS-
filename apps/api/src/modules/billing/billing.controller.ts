import { Request, Response, NextFunction } from 'express';
import * as service from './billing.service';
import * as invoicesService from '../invoices/invoices.service';
import { sendSuccess, sendCreated } from '../../shared/utils/response';

export async function listFolios(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.listFolios(req.user!.hotelId, req.query as any));
  } catch (e) {
    next(e);
  }
}

export async function listPayments(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.listPaymentsAndRefunds(req.user!.hotelId, req.query as any));
  } catch (e) {
    next(e);
  }
}

export async function getFolio(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getFolio(req.params.id, req.user!.hotelId));
  } catch (e) {
    next(e);
  }
}

export async function addCharge(req: Request, res: Response, next: NextFunction) {
  try {
    sendCreated(
      res,
      await service.addCharge(req.params.id, req.body, req.user!.userId, req.user!.hotelId),
      'Charge added'
    );
  } catch (e) {
    next(e);
  }
}

export async function reverseCharge(req: Request, res: Response, next: NextFunction) {
  try {
    sendCreated(
      res,
      await service.reverseCharge(
        req.params.id,
        req.params.chargeId,
        req.body,
        req.user!.userId,
        req.user!.hotelId
      ),
      'Charge reversed'
    );
  } catch (e) {
    next(e);
  }
}

export async function addPayment(req: Request, res: Response, next: NextFunction) {
  try {
    sendCreated(
      res,
      await service.addPayment(req.params.id, req.body, req.user!.userId, req.user!.hotelId),
      'Payment recorded'
    );
  } catch (e) {
    next(e);
  }
}

export async function addRefund(req: Request, res: Response, next: NextFunction) {
  try {
    sendCreated(
      res,
      await service.addRefund(req.params.id, req.body, req.user!.userId, req.user!.hotelId),
      'Refund recorded'
    );
  } catch (e) {
    next(e);
  }
}

export async function closeFolio(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.closeFolio(
        req.params.id,
        req.user!.userId,
        req.user!.hotelId,
        req.user!.role,
        req.body
      ),
      'Folio closed'
    );
  } catch (e) {
    next(e);
  }
}

export async function getInvoice(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getInvoice(req.params.id, req.user!.hotelId));
  } catch (e) {
    next(e);
  }
}

export async function issueInvoice(req: Request, res: Response, next: NextFunction) {
  try {
    sendCreated(
      res,
      await invoicesService.issueInvoiceForFolio(
        req.params.id,
        req.user!.hotelId,
        req.body,
        req.user!.userId
      ),
      'Invoice issued'
    );
  } catch (e) {
    next(e);
  }
}
