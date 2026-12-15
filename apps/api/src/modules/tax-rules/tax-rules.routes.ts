import { Router } from 'express';
import { PERMISSIONS, ROLES } from '@ehms/config';
import * as ctrl from './tax-rules.controller';
import { authenticate } from '../../shared/middleware/authenticate';
import { authorize, requireRoles } from '../../shared/middleware/authorize';
import { validate } from '../../shared/middleware/validate';
import { updateTaxRuleSchema } from './tax-rules.schema';

const managerOrAdmin = requireRoles(ROLES.SUPER_ADMIN, ROLES.HOTEL_MANAGER);

const router = Router();
router.use(authenticate);

router.get('/', authorize(PERMISSIONS.BILLING_READ), ctrl.listTaxRules);
router.patch(
  '/:id',
  managerOrAdmin,
  authorize(PERMISSIONS.HOTELS_UPDATE),
  validate(updateTaxRuleSchema),
  ctrl.updateTaxRule
);
router.put(
  '/:id',
  managerOrAdmin,
  authorize(PERMISSIONS.HOTELS_UPDATE),
  validate(updateTaxRuleSchema),
  ctrl.updateTaxRule
);

export default router;
