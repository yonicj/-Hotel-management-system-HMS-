import { Router } from 'express';
import { PERMISSIONS } from '@ehms/config';
import * as ctrl from './billing.controller';
import { authenticate } from '../../shared/middleware/authenticate';
import { authorize } from '../../shared/middleware/authorize';
import { validate } from '../../shared/middleware/validate';
import {
  addChargeSchema,
  addPaymentSchema,
  addRefundSchema,
  closeFolioSchema,
  listFoliosQuerySchema,
  listPaymentsQuerySchema,
  reverseChargeSchema,
} from './billing.schema';
import { issueInvoiceSchema } from '../invoices/invoices.schema';

const router = Router();
router.use(authenticate);

router.get(
  '/',
  authorize(PERMISSIONS.BILLING_READ),
  validate(listFoliosQuerySchema, 'query'),
  ctrl.listFolios
);
router.get(
  '/payments',
  authorize(PERMISSIONS.BILLING_READ),
  validate(listPaymentsQuerySchema, 'query'),
  ctrl.listPayments
);
router.get('/:id', authorize(PERMISSIONS.BILLING_READ), ctrl.getFolio);
router.get('/:id/invoice', authorize(PERMISSIONS.BILLING_READ), ctrl.getInvoice);
router.post(
  '/:id/invoices',
  authorize(PERMISSIONS.BILLING_CREATE),
  validate(issueInvoiceSchema),
  ctrl.issueInvoice
);
router.post('/:id/charges', authorize(PERMISSIONS.BILLING_CREATE), validate(addChargeSchema), ctrl.addCharge);
router.post(
  '/:id/charges/:chargeId/reverse',
  authorize(PERMISSIONS.BILLING_REVERSE),
  validate(reverseChargeSchema),
  ctrl.reverseCharge
);
router.post('/:id/payments', authorize(PERMISSIONS.BILLING_CREATE), validate(addPaymentSchema), ctrl.addPayment);
router.post('/:id/refunds', authorize(PERMISSIONS.PAYMENTS_REFUND), validate(addRefundSchema), ctrl.addRefund);
router.post('/:id/close', authorize(PERMISSIONS.BILLING_UPDATE), validate(closeFolioSchema), ctrl.closeFolio);

export default router;
