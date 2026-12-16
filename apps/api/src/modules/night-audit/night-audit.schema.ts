import { z } from 'zod';

export const runNightAuditSchema = z
  .object({
    auditDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'auditDate must be in YYYY-MM-DD format')
      .optional(),
  })
  .optional()
  .default({});

export type RunNightAuditInput = z.infer<typeof runNightAuditSchema>;
