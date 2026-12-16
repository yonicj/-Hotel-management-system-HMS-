import { Request, Response, NextFunction } from 'express';
import * as service from './reports.service';
import { sendSuccess } from '../../shared/utils/response';
import {
  balancesReportQuerySchema,
  cashierShiftsReportQuerySchema,
  dateRangeReportQuerySchema,
  taxReportQuerySchema,
} from './reports.schema';

function wantsCsv(req: Request, parsedFormat?: 'json' | 'csv'): boolean {
  if (parsedFormat === 'csv') return true;
  if (parsedFormat === 'json') return false;
  const accept = (req.headers.accept || '').toLowerCase();
  return accept.includes('text/csv');
}

function sendCsv(res: Response, filename: string, csv: string) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.status(200).send(csv);
}

export async function getOccupancyReport(req: Request, res: Response, next: NextFunction) {
  try {
    const query = dateRangeReportQuerySchema.parse(req.query);
    const report = await service.getOccupancyReport(req.user!.hotelId, query);
    if (wantsCsv(req, query.format)) {
      return sendCsv(
        res,
        `occupancy-${report.from}-to-${report.to}.csv`,
        service.occupancyReportToCsv(report)
      );
    }
    sendSuccess(res, report);
  } catch (e) {
    next(e);
  }
}

export async function getRevenueReport(req: Request, res: Response, next: NextFunction) {
  try {
    const query = dateRangeReportQuerySchema.parse(req.query);
    const report = await service.getRevenueReport(req.user!.hotelId, query);
    if (wantsCsv(req, query.format)) {
      return sendCsv(
        res,
        `revenue-${report.from}-to-${report.to}.csv`,
        service.revenueReportToCsv(report)
      );
    }
    sendSuccess(res, report);
  } catch (e) {
    next(e);
  }
}

export async function getTaxReport(req: Request, res: Response, next: NextFunction) {
  try {
    const query = taxReportQuerySchema.parse(req.query);
    const report = await service.getTaxReport(req.user!.hotelId, query);
    if (wantsCsv(req, query.format)) {
      const rangePart =
        report.from && report.to ? `${report.from}-to-${report.to}` : report.folioId ?? 'all';
      return sendCsv(res, `tax-${rangePart}.csv`, service.taxReportToCsv(report));
    }
    sendSuccess(res, report);
  } catch (e) {
    next(e);
  }
}

export async function getCashierShiftsReport(req: Request, res: Response, next: NextFunction) {
  try {
    const query = cashierShiftsReportQuerySchema.parse(req.query);
    const report = await service.getCashierShiftsReport(req.user!.hotelId, query);
    if (wantsCsv(req, query.format)) {
      const rangePart =
        report.from && report.to ? `${report.from}-to-${report.to}` : 'all';
      return sendCsv(
        res,
        `cashier-shifts-cash-counts-${rangePart}.csv`,
        service.cashierShiftsReportToCsv(report)
      );
    }
    sendSuccess(res, report);
  } catch (e) {
    next(e);
  }
}

export async function getBalancesReport(req: Request, res: Response, next: NextFunction) {
  try {
    const query = balancesReportQuerySchema.parse(req.query);
    const report = await service.getBalancesReport(req.user!.hotelId);
    if (wantsCsv(req, query.format)) {
      return sendCsv(res, 'balances-report.csv', service.balancesReportToCsv(report));
    }
    sendSuccess(res, report);
  } catch (e) {
    next(e);
  }
}

export async function getVisitorRegisterReport(req: Request, res: Response, next: NextFunction) {
  try {
    const query = dateRangeReportQuerySchema.parse(req.query);
    const isCsv = wantsCsv(req, query.format);
    const requestIdHeader = req.headers['x-request-id'];
    const report = await service.getVisitorRegisterReport(
      req.user!.hotelId,
      query,
      {
        userId: req.user!.userId,
        role: req.user!.role,
        ip: req.ip ?? null,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        requestId: Array.isArray(requestIdHeader)
          ? requestIdHeader[0]
          : (requestIdHeader ?? null),
      },
      isCsv
    );
    if (isCsv) {
      return sendCsv(
        res,
        `visitor-register-${report.from}-to-${report.to}.csv`,
        service.visitorRegisterReportToCsv(report)
      );
    }
    sendSuccess(res, report);
  } catch (e) {
    next(e);
  }
}

export async function getArrivalsDeparturesReport(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.getArrivalsDeparturesReport(req.user!.hotelId, req.query.date as string | undefined)
    );
  } catch (e) {
    next(e);
  }
}

export async function getHousekeepingSummary(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.getHousekeepingSummary(req.user!.hotelId, req.query.date as string | undefined)
    );
  } catch (e) {
    next(e);
  }
}

export async function getGuestLedger(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getGuestLedger(req.user!.hotelId));
  } catch (e) {
    next(e);
  }
}
