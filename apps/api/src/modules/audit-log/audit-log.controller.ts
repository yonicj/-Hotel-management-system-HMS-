import { Request, Response, NextFunction } from 'express';
import * as service from './audit-log.service';
import { sendPaginated, sendSuccess } from '../../shared/utils/response';
import { listAuditLogsQuerySchema } from './audit-log.schema';

function wantsCsv(req: Request, format?: 'json' | 'csv'): boolean {
  if (format === 'csv') return true;
  if (format === 'json') return false;
  return (req.headers.accept || '').toLowerCase().includes('text/csv');
}

export async function getAuditLogs(req: Request, res: Response, next: NextFunction) {
  try {
    const query = listAuditLogsQuerySchema.parse(req.query);
    if (wantsCsv(req, query.format)) {
      const csv = await service.exportAuditLogsCsv(req.user!.hotelId, query);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="audit-logs.csv"');
      return res.status(200).send(csv);
    }

    const result = await service.getAuditLogs(req.user!.hotelId, query);
    sendPaginated(res, result.items, result.pagination);
  } catch (err) {
    next(err);
  }
}

export async function getAuditLogById(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(res, await service.getAuditLogById(req.params.id, req.user!.hotelId));
  } catch (err) {
    next(err);
  }
}
