import { z } from 'zod';

export const createFloorSchema = z.object({
  floorNumber: z.number().int(),
  name: z.string().min(1).optional(),
  description: z.string().optional(),
});

export const updateFloorSchema = z.object({
  floorNumber: z.number().int().optional(),
  name: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
});

export type CreateFloorInput = z.infer<typeof createFloorSchema>;
export type UpdateFloorInput = z.infer<typeof updateFloorSchema>;
