import { Router } from 'express';
import { PERMISSIONS } from '@ehms/config';
import * as ctrl from './services.controller';
import { authenticate } from '../../shared/middleware/authenticate';
import { authorize } from '../../shared/middleware/authorize';
import { validate } from '../../shared/middleware/validate';
import {
  createServiceSchema,
  listServicesQuerySchema,
  updateServiceSchema,
} from './services.schema';

const router = Router();
router.use(authenticate);

router.get(
  '/',
  authorize(PERMISSIONS.SERVICES_READ),
  validate(listServicesQuerySchema, 'query'),
  ctrl.listServices
);
router.get('/:id', authorize(PERMISSIONS.SERVICES_READ), ctrl.getServiceById);
router.post('/', authorize(PERMISSIONS.SERVICES_CREATE), validate(createServiceSchema), ctrl.createService);
router.put('/:id', authorize(PERMISSIONS.SERVICES_UPDATE), validate(updateServiceSchema), ctrl.updateService);
router.patch('/:id', authorize(PERMISSIONS.SERVICES_UPDATE), validate(updateServiceSchema), ctrl.updateService);
router.patch('/:id/deactivate', authorize(PERMISSIONS.SERVICES_UPDATE), ctrl.deactivateService);
router.post('/:id/deactivate', authorize(PERMISSIONS.SERVICES_UPDATE), ctrl.deactivateService);
router.delete('/:id', authorize(PERMISSIONS.SERVICES_UPDATE), ctrl.deactivateService);

export default router;
