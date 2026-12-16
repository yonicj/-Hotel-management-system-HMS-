import { z } from 'zod';

export const createMaintenanceReportSchema = z.object({
  roomId: z.string().uuid(),
  issueType: z.string().trim().min(1, 'Issue type is required'),
  description: z.string().trim().min(1, 'Description is required'),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).optional(),
});

export const resolveMaintenanceSchema = z.object({
  notes: z.string().trim().min(1, 'Resolution notes are required'),
  roomStatus: z.enum(['DIRTY', 'AVAILABLE']).optional(),
});

export const updateMaintenanceStatusSchema = z.object({
  status: z.enum(['REPORTED', 'IN_PROGRESS', 'RESOLVED', 'CANCELLED']),
  notes: z.string().trim().optional(),
  roomStatus: z.enum(['DIRTY', 'AVAILABLE']).optional(),
});

export type CreateMaintenanceReportInput = z.infer<typeof createMaintenanceReportSchema>;
export type ResolveMaintenanceInput = z.infer<typeof resolveMaintenanceSchema>;
export type UpdateMaintenanceStatusInput = z.infer<typeof updateMaintenanceStatusSchema>;
