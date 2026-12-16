import { Router } from 'express';
import { PERMISSIONS, ROLES } from '@ehms/config';
import * as ctrl from './maintenance.controller';
import { authenticate } from '../../shared/middleware/authenticate';
import { authorize, requireRoles } from '../../shared/middleware/authorize';
import { validate } from '../../shared/middleware/validate';
import {
  createMaintenanceReportSchema,
  resolveMaintenanceSchema,
  updateMaintenanceStatusSchema,
} from './maintenance.schema';

const router = Router();
router.use(authenticate);

router.get('/', authorize(PERMISSIONS.MAINTENANCE_READ), ctrl.getMaintenanceReports);
router.get('/:id', authorize(PERMISSIONS.MAINTENANCE_READ), ctrl.getMaintenanceReportById);
router.post(
  '/',
  authorize(PERMISSIONS.MAINTENANCE_CREATE),
  validate(createMaintenanceReportSchema),
  ctrl.createMaintenanceReport
);
router.patch(
  '/:id/resolve',
  requireRoles(ROLES.SUPER_ADMIN, ROLES.HOTEL_MANAGER),
  authorize(PERMISSIONS.MAINTENANCE_UPDATE),
  validate(resolveMaintenanceSchema),
  ctrl.resolveMaintenanceReport
);
router.patch(
  '/:id/status',
  authorize(PERMISSIONS.MAINTENANCE_UPDATE),
  validate(updateMaintenanceStatusSchema),
  ctrl.updateMaintenanceStatus
);

export default router;
