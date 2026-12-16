import { z } from 'zod';

export const createTaskSchema = z.object({
  roomId: z.string().uuid(),
  assignedTo: z.string().uuid().nullable().optional(),
  taskType: z.enum(['CHECKOUT_CLEAN', 'STAYOVER_CLEAN', 'TURNDOWN', 'INSPECTION', 'MAINTENANCE']),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).optional(),
  notes: z.string().optional(),
  scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export const updateTaskStatusSchema = z.object({
  status: z.enum(['PENDING', 'IN_PROGRESS', 'COMPLETED', 'VERIFIED']),
  notes: z.string().optional(),
});

export const assignTaskSchema = z.object({
  assignedTo: z.string().uuid('Valid staff userId is required').nullable(),
});

export const taskActionNotesSchema = z
  .object({
    notes: z.string().optional(),
  })
  .optional()
  .default({});

export const autoAssignTasksSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })
  .optional()
  .default({});

export const listTasksQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(['PENDING', 'IN_PROGRESS', 'COMPLETED', 'VERIFIED']).optional(),
  taskType: z
    .enum(['CHECKOUT_CLEAN', 'STAYOVER_CLEAN', 'TURNDOWN', 'INSPECTION', 'MAINTENANCE'])
    .optional(),
  assignedTo: z.string().uuid().optional(),
  floorId: z.string().uuid().optional(),
});

export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type UpdateTaskStatusInput = z.infer<typeof updateTaskStatusSchema>;
export type AssignTaskInput = z.infer<typeof assignTaskSchema>;
export type AutoAssignTasksInput = z.infer<typeof autoAssignTasksSchema>;
export type ListTasksQuery = z.infer<typeof listTasksQuerySchema>;
