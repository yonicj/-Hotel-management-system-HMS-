import { z } from 'zod';

export const ELECTRONIC_PAYMENT_METHODS = new Set([
  'CREDIT_CARD',
  'DEBIT_CARD',
  'BANK_TRANSFER',
  'TELEBIRR',
  'CBE_BIRR',
]);

export const addChargeSchema = z.object({
  chargeType: z.enum([
    'ROOM_RATE',
    'FNB',
    'MINIBAR',
    'LAUNDRY',
    'TAX',
    'SERVICE_CHARGE',
    'MISC',
    'CANCELLATION_FEE',
    'NO_SHOW_FEE',
  ]),
  description: z.string().min(1),
  quantity: z.number().int().min(1, 'Quantity must be at least 1'),
  unitPrice: z.number().positive('Unit price must be greater than zero'),
  businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  taxable: z.boolean().optional(),
  reversesChargeId: z.string().uuid().optional(),
  parentChargeId: z.string().uuid().optional(),
  postingKey: z.string().min(1).optional(),
});

export const addPaymentSchema = z
  .object({
    amount: z.number().positive('Payment amount must be greater than zero'),
    method: z.enum([
      'CASH',
      'CREDIT_CARD',
      'DEBIT_CARD',
      'BANK_TRANSFER',
      'TELEBIRR',
      'CBE_BIRR',
      'VOUCHER',
    ]),
    referenceNumber: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (ELECTRONIC_PAYMENT_METHODS.has(data.method) && !data.referenceNumber?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Reference number is required for ${data.method} payments`,
        path: ['referenceNumber'],
      });
    }
  });

export const addRefundSchema = z
  .object({
    paymentId: z.string().uuid(),
    amount: z.number().positive('Refund amount must be greater than zero'),
    reason: z.string().trim().min(1, 'Refund reason is required'),
    method: z.enum([
      'CASH',
      'CREDIT_CARD',
      'DEBIT_CARD',
      'BANK_TRANSFER',
      'TELEBIRR',
      'CBE_BIRR',
      'VOUCHER',
    ]),
    referenceNumber: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (ELECTRONIC_PAYMENT_METHODS.has(data.method) && !data.referenceNumber?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Reference number is required for ${data.method} refunds`,
        path: ['referenceNumber'],
      });
    }
  });

export const closeFolioSchema = z
  .object({
    overrideBalance: z.boolean().optional(),
    overrideReason: z.string().optional(),
  })
  .optional()
  .default({});

export const reverseChargeSchema = z.object({
  reason: z.string().trim().min(1, 'Reversal reason is required'),
});

export const listFoliosQuerySchema = z.object({
  status: z.enum(['OPEN', 'CLOSED']).optional(),
  search: z.string().trim().optional(),
  reservationId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const listPaymentsQuerySchema = z.object({
  method: z
    .enum([
      'CASH',
      'CREDIT_CARD',
      'DEBIT_CARD',
      'BANK_TRANSFER',
      'TELEBIRR',
      'CBE_BIRR',
      'VOUCHER',
    ])
    .optional(),
  status: z.string().trim().optional(),
  search: z.string().trim().optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export type AddChargeInput = z.infer<typeof addChargeSchema>;
export type AddPaymentInput = z.infer<typeof addPaymentSchema>;
export type AddRefundInput = z.infer<typeof addRefundSchema>;
export type CloseFolioInput = z.infer<typeof closeFolioSchema>;
export type ReverseChargeInput = z.infer<typeof reverseChargeSchema>;
export type ListFoliosQuery = z.infer<typeof listFoliosQuerySchema>;
export type ListPaymentsQuery = z.infer<typeof listPaymentsQuerySchema>;
