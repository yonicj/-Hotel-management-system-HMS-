import { z } from 'zod';

export const createMaintenanceReportSchema = z.object({
  roomId: z.string().uuid(),
  issueType: z.string().min(1),
  description: z.string().min(1),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).optional(),
});

export const updateMaintenanceStatusSchema = z.object({
  status: z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']),
});
