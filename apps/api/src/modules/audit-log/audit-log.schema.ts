import { z } from 'zod';

const calendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
  .refine((val) => {
    const d = new Date(`${val}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === val;
  }, 'Invalid calendar date');

export const listAuditLogsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    userId: z.string().uuid('Invalid userId').optional(),
    entityType: z.string().trim().min(1).optional(),
    entityId: z.string().trim().min(1).optional(),
    action: z.string().trim().min(1).optional(),
    from: calendarDateSchema.optional(),
    to: calendarDateSchema.optional(),
    format: z.enum(['json', 'csv']).optional(),
  })
  .refine((d) => !d.from || !d.to || d.from <= d.to, {
    message: '`from` date must be on or before `to` date',
    path: ['to'],
  });

export type ListAuditLogsQuery = z.infer<typeof listAuditLogsQuerySchema>;
