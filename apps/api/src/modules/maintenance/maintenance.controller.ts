import { Request, Response, NextFunction } from 'express';
import * as service from './maintenance.service';
import { sendSuccess, sendCreated } from '../../shared/utils/response';

export async function getMaintenanceReports(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.getMaintenanceReports(
        req.user!.hotelId,
        {
          roomId: req.query.roomId as string | undefined,
          status: req.query.status as string | undefined,
          priority: req.query.priority as string | undefined,
        },
        req.user!.role
      )
    );
  } catch (err) {
    next(err);
  }
}

export async function getMaintenanceReportById(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.getMaintenanceReportById(
        req.params.id,
        req.user!.hotelId,
        req.user!.role
      )
    );
  } catch (err) {
    next(err);
  }
}

export async function createMaintenanceReport(req: Request, res: Response, next: NextFunction) {
  try {
    sendCreated(
      res,
      await service.createMaintenanceReport(
        req.user!.hotelId,
        req.body,
        req.user!.userId,
        req.user!.role
      ),
      'Maintenance report created'
    );
  } catch (err) {
    next(err);
  }
}

export async function updateMaintenanceStatus(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.updateMaintenanceStatus(
        req.params.id,
        req.user!.hotelId,
        req.body.status,
        req.user!.userId,
        {
          notes: req.body.notes,
          roomStatus: req.body.roomStatus,
          userRole: req.user!.role,
        }
      ),
      'Maintenance status updated'
    );
  } catch (err) {
    next(err);
  }
}

export async function resolveMaintenanceReport(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.resolveMaintenanceReport(
        req.params.id,
        req.user!.hotelId,
        req.user!.userId,
        req.body
      ),
      'Maintenance report resolved'
    );
  } catch (err) {
    next(err);
  }
}
