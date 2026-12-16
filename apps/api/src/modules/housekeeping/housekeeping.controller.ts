import { Request, Response, NextFunction } from 'express';
import * as service from './housekeeping.service';
import { sendSuccess, sendCreated } from '../../shared/utils/response';

export async function getTasks(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.getTasks(
        req.user!.hotelId,
        req.user!.userId,
        req.user!.role,
        req.query as any
      )
    );
  } catch (e) {
    next(e);
  }
}

export async function createTask(req: Request, res: Response, next: NextFunction) {
  try {
    sendCreated(
      res,
      await service.createTask(req.user!.hotelId, req.body, req.user!.userId, req.user!.role),
      'Task created'
    );
  } catch (e) {
    next(e);
  }
}

export async function assignTask(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.assignTask(req.params.id, req.user!.hotelId, req.body, req.user!.userId),
      'Task assigned'
    );
  } catch (e) {
    next(e);
  }
}

export async function autoAssignTasks(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.autoAssignTasks(req.user!.hotelId, req.user!.userId, req.body?.date),
      'Tasks auto-assigned'
    );
  } catch (e) {
    next(e);
  }
}

export async function claimTask(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.claimTask(req.params.id, req.user!.hotelId, req.user!.userId),
      'Task claimed'
    );
  } catch (e) {
    next(e);
  }
}

export async function updateTaskStatus(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.updateTaskStatus(
        req.params.id,
        req.user!.hotelId,
        req.body,
        req.user!.userId,
        req.user!.role
      ),
      'Task updated'
    );
  } catch (e) {
    next(e);
  }
}

export async function startTask(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.updateTaskStatus(
        req.params.id,
        req.user!.hotelId,
        { status: 'IN_PROGRESS', notes: req.body?.notes },
        req.user!.userId,
        req.user!.role
      ),
      'Task started'
    );
  } catch (e) {
    next(e);
  }
}

export async function completeTask(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.updateTaskStatus(
        req.params.id,
        req.user!.hotelId,
        { status: 'COMPLETED', notes: req.body?.notes },
        req.user!.userId,
        req.user!.role
      ),
      'Task completed'
    );
  } catch (e) {
    next(e);
  }
}

export async function getHousekeepingBoard(req: Request, res: Response, next: NextFunction) {
  try {
    sendSuccess(
      res,
      await service.getHousekeepingBoard(req.user!.hotelId, req.user!.userId, req.user!.role)
    );
  } catch (e) {
    next(e);
  }
}
