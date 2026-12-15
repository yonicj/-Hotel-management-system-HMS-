import { z } from 'zod';

export const updateTaxRuleSchema = z.object({
  name: z.string().trim().min(1, 'Rule name cannot be empty').optional(),
  rate: z
    .number()
    .min(0, 'Tax rate cannot be negative')
    .max(1, 'Tax rate must be a decimal between 0 and 1 (e.g. 0.15 for 15%)')
    .optional(),
  appliesTo: z.enum(['ROOM_ONLY', 'ALL_CHARGES']).optional(),
  baseIncludesPriorTaxes: z.boolean().optional(),
  sortOrder: z.number().int().min(1).max(100).optional(),
  isActive: z.boolean().optional(),
  effectiveFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
    .nullable()
    .optional(),
  effectiveTo: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
    .nullable()
    .optional(),
});

export type UpdateTaxRuleInput = z.infer<typeof updateTaxRuleSchema>;
