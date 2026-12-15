import { Router } from 'express';
import { PERMISSIONS } from '@ehms/config';
import * as ctrl from './service-orders.controller';
import { authenticate } from '../../shared/middleware/authenticate';
import { authorize } from '../../shared/middleware/authorize';
import { validate } from '../../shared/middleware/validate';
import {
  cancelServiceOrderSchema,
  createServiceOrderSchema,
  listServiceOrdersQuerySchema,
} from './service-orders.schema';

const router = Router();
router.use(authenticate);

router.get(
  '/',
  authorize(PERMISSIONS.SERVICE_ORDERS_READ),
  validate(listServiceOrdersQuerySchema, 'query'),
  ctrl.listServiceOrders
);
router.get('/:id', authorize(PERMISSIONS.SERVICE_ORDERS_READ), ctrl.getServiceOrderById);
router.post(
  '/',
  authorize(PERMISSIONS.SERVICE_ORDERS_CREATE),
  validate(createServiceOrderSchema),
  ctrl.createServiceOrder
);
router.post(
  '/:id/cancel',
  authorize(PERMISSIONS.SERVICE_ORDERS_UPDATE),
  authorize(PERMISSIONS.BILLING_REVERSE),
  validate(cancelServiceOrderSchema),
  ctrl.cancelServiceOrder
);

export default router;
