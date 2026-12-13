import { Router } from 'express';
import { PERMISSIONS, ROLES } from '@ehms/config';
import * as ctrl from './users.controller';
import { authenticate } from '../../shared/middleware/authenticate';
import { authorize, requireRoles } from '../../shared/middleware/authorize';
import { validate } from '../../shared/middleware/validate';
import { assignRoleSchema, createUserSchema, updateUserSchema } from './users.schema';

const router = Router();
router.use(authenticate);

router.get('/', authorize(PERMISSIONS.USERS_READ), ctrl.getUsers);
router.get('/:id', authorize(PERMISSIONS.USERS_READ), ctrl.getUserById);
router.post('/', authorize(PERMISSIONS.USERS_CREATE), validate(createUserSchema), ctrl.createUser);
router.put('/:id', authorize(PERMISSIONS.USERS_UPDATE), validate(updateUserSchema), ctrl.updateUser);
router.patch('/:id', authorize(PERMISSIONS.USERS_UPDATE), validate(updateUserSchema), ctrl.updateUser);
router.patch('/:id/deactivate', authorize(PERMISSIONS.USERS_UPDATE), ctrl.deactivateUser);
router.post('/:id/deactivate', authorize(PERMISSIONS.USERS_UPDATE), ctrl.deactivateUser);
router.patch('/:id/role', authorize(PERMISSIONS.USERS_UPDATE), validate(assignRoleSchema), ctrl.assignRole);
router.put('/:id/role', authorize(PERMISSIONS.USERS_UPDATE), validate(assignRoleSchema), ctrl.assignRole);
router.post(
  '/:id/reset-password',
  requireRoles(ROLES.SUPER_ADMIN, ROLES.HOTEL_MANAGER),
  authorize(PERMISSIONS.USERS_UPDATE),
  ctrl.resetPassword
);
router.delete('/:id', authorize(PERMISSIONS.USERS_DELETE), ctrl.deactivateUser);

export default router;
