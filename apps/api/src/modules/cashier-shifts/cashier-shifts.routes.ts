import { Router } from 'express';
import { PERMISSIONS } from '@ehms/config';
import * as ctrl from './cashier-shifts.controller';
import { authenticate } from '../../shared/middleware/authenticate';
import { authorize } from '../../shared/middleware/authorize';
import { validate } from '../../shared/middleware/validate';
import {
  closeShiftSchema,
  listShiftsQuerySchema,
  openShiftSchema,
} from './cashier-shifts.schema';

const router = Router();
router.use(authenticate);

router.get(
  '/',
  authorize(PERMISSIONS.BILLING_READ),
  validate(listShiftsQuerySchema, 'query'),
  ctrl.listShifts
);
router.get('/current', authorize(PERMISSIONS.BILLING_READ), ctrl.getCurrentShift);
router.post(
  '/open',
  authorize(PERMISSIONS.BILLING_CREATE),
  validate(openShiftSchema),
  ctrl.openShift
);
router.post(
  '/:id/close',
  authorize(PERMISSIONS.BILLING_CREATE),
  validate(closeShiftSchema),
  ctrl.closeShift
);

export default router;
