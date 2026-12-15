import { z } from 'zod';

export const createServiceOrderSchema = z.object({
  reservationId: z.string().uuid('Valid reservationId is required'),
  serviceId: z.string().uuid('Valid serviceId is required'),
  quantity: z.number().int().min(1, 'Quantity must be at least 1').default(1),
  notes: z.string().trim().optional(),
});

export const cancelServiceOrderSchema = z.object({
  reason: z.string().trim().min(1, 'Cancellation reason is required'),
});

export const listServiceOrdersQuerySchema = z.object({
  reservation: z.string().uuid().optional(),
  reservationId: z.string().uuid().optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD')
    .optional(),
  status: z.enum(['PENDING', 'IN_PROGRESS', 'POSTED', 'COMPLETED', 'CANCELLED']).optional(),
});

export type CreateServiceOrderInput = z.infer<typeof createServiceOrderSchema>;
export type CancelServiceOrderInput = z.infer<typeof cancelServiceOrderSchema>;
export type ListServiceOrdersQuery = z.infer<typeof listServiceOrdersQuerySchema>;
