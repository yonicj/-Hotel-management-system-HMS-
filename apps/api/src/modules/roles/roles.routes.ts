import { Router } from 'express';
import { PERMISSIONS } from '@ehms/config';
import * as ctrl from './roles.controller';
import { authenticate } from '../../shared/middleware/authenticate';
import { authorize } from '../../shared/middleware/authorize';
import { validate } from '../../shared/middleware/validate';
import { createRoleSchema, updateRolePermissionsSchema } from './roles.schema';

const router = Router();
router.use(authenticate);

router.get('/', authorize(PERMISSIONS.ROLES_READ), ctrl.getRoles);
router.get('/:id', authorize(PERMISSIONS.ROLES_READ), ctrl.getRoleById);
router.post('/', authorize(PERMISSIONS.ROLES_CREATE), validate(createRoleSchema), ctrl.createRole);
router.put(
  '/:id/permissions',
  authorize(PERMISSIONS.ROLES_UPDATE),
  validate(updateRolePermissionsSchema),
  ctrl.updateRolePermissions
);

export default router;
