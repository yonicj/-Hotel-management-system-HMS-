import { z } from 'zod';

function isValidTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const updateHotelSchema = z.object({
  name: z.string().min(1).optional(),
  address: z.string().min(1).optional(),
  city: z.string().min(1).optional(),
  country: z.string().min(1).optional(),
  phone: z.string().min(1).optional(),
  email: z.string().email().optional(),
  timezone: z.string().min(1).refine(isValidTimeZone, 'Invalid IANA timezone').optional(),
  currency: z.string().min(3).max(10).optional(),
  taxInclusivePricing: z.boolean().optional(),
  requireFiscalReceiptBeforeCheckout: z.boolean().optional(),
  cancellationFreeHours: z.number().int().min(0).max(720).optional(),
  cancellationFeeType: z.enum(['FIRST_NIGHT', 'PERCENT']).optional(),
  cancellationFeeValue: z.number().min(0).max(1000).optional(),
  cancellationFeeTaxable: z.boolean().optional(),
  noShowFeeType: z.enum(['FIRST_NIGHT', 'PERCENT']).optional(),
  noShowFeeValue: z.number().min(0).max(1000).optional(),
  noShowFeeTaxable: z.boolean().optional(),
  checkInTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:mm').optional(),
  checkOutTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:mm').optional(),
  pendingHoldHours: z.number().int().min(1).max(720).optional(),
  goLiveDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
    .nullable()
    .optional(),
});

export type UpdateHotelInput = z.infer<typeof updateHotelSchema>;
