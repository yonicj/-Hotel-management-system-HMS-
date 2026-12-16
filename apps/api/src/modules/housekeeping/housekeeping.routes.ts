import { Router } from 'express';
import { PERMISSIONS, ROLES } from '@ehms/config';
import * as ctrl from './housekeeping.controller';
import { authenticate } from '../../shared/middleware/authenticate';
import { authorize, requireRoles } from '../../shared/middleware/authorize';
import { validate } from '../../shared/middleware/validate';
import {
  assignTaskSchema,
  autoAssignTasksSchema,
  createTaskSchema,
  listTasksQuerySchema,
  taskActionNotesSchema,
  updateTaskStatusSchema,
} from './housekeeping.schema';

const managerOrAdmin = requireRoles(ROLES.SUPER_ADMIN, ROLES.HOTEL_MANAGER);

const router = Router();
router.use(authenticate);

router.get('/board', authorize(PERMISSIONS.HOUSEKEEPING_READ), ctrl.getHousekeepingBoard);
router.get(
  '/tasks',
  authorize(PERMISSIONS.HOUSEKEEPING_READ),
  validate(listTasksQuerySchema, 'query'),
  ctrl.getTasks
);
router.post(
  '/tasks',
  authorize(PERMISSIONS.HOUSEKEEPING_CREATE),
  validate(createTaskSchema),
  ctrl.createTask
);
router.post(
  '/tasks/auto-assign',
  managerOrAdmin,
  authorize(PERMISSIONS.HOUSEKEEPING_UPDATE),
  validate(autoAssignTasksSchema),
  ctrl.autoAssignTasks
);
router.patch(
  '/tasks/:id/assign',
  managerOrAdmin,
  authorize(PERMISSIONS.HOUSEKEEPING_UPDATE),
  validate(assignTaskSchema),
  ctrl.assignTask
);
router.post(
  '/tasks/:id/claim',
  authorize(PERMISSIONS.HOUSEKEEPING_UPDATE),
  ctrl.claimTask
);
router.patch(
  '/tasks/:id/status',
  authorize(PERMISSIONS.HOUSEKEEPING_UPDATE),
  validate(updateTaskStatusSchema),
  ctrl.updateTaskStatus
);
router.post(
  '/tasks/:id/start',
  authorize(PERMISSIONS.HOUSEKEEPING_UPDATE),
  validate(taskActionNotesSchema),
  ctrl.startTask
);
router.post(
  '/tasks/:id/complete',
  authorize(PERMISSIONS.HOUSEKEEPING_UPDATE),
  validate(taskActionNotesSchema),
  ctrl.completeTask
);

export default router;
