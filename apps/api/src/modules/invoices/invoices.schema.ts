import { z } from 'zod';

export const issueInvoiceSchema = z
  .object({
    buyerName: z.string().trim().min(1).optional(),
    buyerTin: z.string().trim().min(1).optional(),
    fiscalReceiptNumber: z.string().trim().min(1).optional(),
    fiscalMachineId: z.string().trim().min(1).optional(),
    eInvoiceIrn: z.string().trim().min(1).optional(),
  })
  .optional()
  .default({});

export const createCreditNoteSchema = z.object({
  reason: z.string().trim().min(1, 'Credit note reason is required'),
  lineIds: z.array(z.string().uuid()).min(1).optional(),
});

export const recordFiscalSchema = z
  .object({
    fiscalReceiptNumber: z.string().trim().min(1).optional(),
    fiscalMachineId: z.string().trim().min(1).optional(),
    eInvoiceIrn: z.string().trim().min(1).optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.fiscalReceiptNumber && !data.fiscalMachineId && !data.eInvoiceIrn) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide at least one of fiscalReceiptNumber, fiscalMachineId, or eInvoiceIrn',
        path: ['fiscalReceiptNumber'],
      });
    }
  });

export const listInvoicesQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  type: z.enum(['INVOICE', 'CREDIT_NOTE']).optional(),
  guest: z.string().trim().min(1).optional(),
  guestId: z.string().uuid().optional(),
  number: z.string().trim().min(1).optional(),
  invoiceNumber: z.string().trim().min(1).optional(),
  folioId: z.string().uuid().optional(),
  reservationId: z.string().uuid().optional(),
});

export type IssueInvoiceInput = z.infer<typeof issueInvoiceSchema>;
export type CreateCreditNoteInput = z.infer<typeof createCreditNoteSchema>;
export type RecordFiscalInput = z.infer<typeof recordFiscalSchema>;
export type ListInvoicesQuery = z.infer<typeof listInvoicesQuerySchema>;
