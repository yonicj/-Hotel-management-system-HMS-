import { z } from 'zod';

const calendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
  .refine((val) => {
    const d = new Date(`${val}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === val;
  }, 'Invalid calendar date');

const formatSchema = z.enum(['json', 'csv']).optional();

export const dateRangeReportQuerySchema = z
  .object({
    from: calendarDateSchema.optional(),
    to: calendarDateSchema.optional(),
    format: formatSchema,
  })
  .refine((data) => !data.from || !data.to || data.from <= data.to, {
    message: '`from` date must be on or before `to` date',
    path: ['to'],
  });

export const taxReportQuerySchema = z
  .object({
    from: calendarDateSchema.optional(),
    to: calendarDateSchema.optional(),
    folioId: z.string().uuid('Invalid folioId').optional(),
    format: formatSchema,
  })
  .refine((data) => !data.from || !data.to || data.from <= data.to, {
    message: '`from` date must be on or before `to` date',
    path: ['to'],
  });

export const cashierShiftsReportQuerySchema = z
  .object({
    from: calendarDateSchema.optional(),
    to: calendarDateSchema.optional(),
    status: z.enum(['OPEN', 'CLOSED']).optional(),
    format: formatSchema,
  })
  .refine((data) => !data.from || !data.to || data.from <= data.to, {
    message: '`from` date must be on or before `to` date',
    path: ['to'],
  });

export const balancesReportQuerySchema = z.object({
  format: formatSchema,
});

export type DateRangeReportQuery = z.infer<typeof dateRangeReportQuerySchema>;
export type TaxReportQuery = z.infer<typeof taxReportQuerySchema>;
export type CashierShiftsReportQuery = z.infer<typeof cashierShiftsReportQuerySchema>;
export type BalancesReportQuery = z.infer<typeof balancesReportQuerySchema>;
