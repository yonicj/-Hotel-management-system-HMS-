import { z } from 'zod';

export const openShiftSchema = z.object({
  openingFloat: z.number().min(0, 'Opening float cannot be negative'),
  notes: z.string().trim().optional(),
});

export const closeShiftSchema = z.object({
  actualCash: z.number().min(0, 'Actual cash cannot be negative'),
  notes: z.string().trim().optional(),
});

export const listShiftsQuerySchema = z.object({
  status: z.enum(['OPEN', 'CLOSED']).optional(),
  userId: z.string().uuid().optional(),
});

export type OpenShiftInput = z.infer<typeof openShiftSchema>;
export type CloseShiftInput = z.infer<typeof closeShiftSchema>;
export type ListShiftsQuery = z.infer<typeof listShiftsQuerySchema>;
