import { Router } from 'express';
import { PERMISSIONS } from '@ehms/config';
import * as ctrl from './invoices.controller';
import { authenticate } from '../../shared/middleware/authenticate';
import { authorize } from '../../shared/middleware/authorize';
import { validate } from '../../shared/middleware/validate';
import {
  createCreditNoteSchema,
  listInvoicesQuerySchema,
  recordFiscalSchema,
} from './invoices.schema';

const router = Router();
router.use(authenticate);

router.get(
  '/',
  authorize(PERMISSIONS.BILLING_READ),
  validate(listInvoicesQuerySchema, 'query'),
  ctrl.listInvoices
);
router.get('/:id', authorize(PERMISSIONS.BILLING_READ), ctrl.getInvoiceById);
router.post(
  '/:id/credit-note',
  authorize(PERMISSIONS.BILLING_REVERSE),
  validate(createCreditNoteSchema),
  ctrl.issueCreditNote
);
router.post(
  '/:id/fiscal',
  authorize(PERMISSIONS.BILLING_UPDATE),
  validate(recordFiscalSchema),
  ctrl.recordFiscalDetails
);
router.patch(
  '/:id/fiscal',
  authorize(PERMISSIONS.BILLING_UPDATE),
  validate(recordFiscalSchema),
  ctrl.recordFiscalDetails
);

export default router;
