import { Request, Response, NextFunction } from 'express';
import { recordAuditLog } from '../utils/audit';

declare global {
  namespace Express {
    interface Request {
      recordAudit?: (
        action: string,
        entityType: string,
        entityId: string,
        changes?: Record<string, any>
      ) => Promise<any>;
    }
  }
}

export function auditMiddleware(req: Request, _res: Response, next: NextFunction) {
  req.recordAudit = async (
    action: string,
    entityType: string,
    entityId: string,
    changes?: Record<string, any>
  ) => {
    const userId = req.user?.userId || 'system';
    const requestIdHeader = req.headers['x-request-id'];
    return recordAuditLog({
      hotelId: req.user?.hotelId ?? null,
      userId,
      action,
      entityType,
      entityId,
      changes,
      ip: req.ip ?? null,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      requestId: Array.isArray(requestIdHeader) ? requestIdHeader[0] : (requestIdHeader ?? null),
    });
  };
  next();
}
