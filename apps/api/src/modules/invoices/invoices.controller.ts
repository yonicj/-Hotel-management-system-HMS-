import { Request, Response, NextFunction } from 'express';
import * as service from './invoices.service';
import { sendCreated, sendSuccess } from '../../shared/utils/response';

export async function listInvoices(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.listInvoices(req.user!.hotelId, req.query as any));
  } catch (e) {
    next(e);
  }
}

export async function getInvoiceById(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getInvoiceById(req.params.id, req.user!.hotelId));
  } catch (e) {
    next(e);
  }
}

export async function issueCreditNote(req: Request, res: Response, next: NextFunction) {
  try {
    sendCreated(
      res,
      await service.issueCreditNote(req.params.id, req.user!.hotelId, req.body, req.user!.userId),
      'Credit note issued'
    );
  } catch (e) {
    next(e);
  }
}

export async function recordFiscalDetails(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.recordFiscalDetails(
        req.params.id,
        req.user!.hotelId,
        req.body,
        req.user!.userId
      ),
      'Fiscal details recorded'
    );
  } catch (e) {
    next(e);
  }
}
