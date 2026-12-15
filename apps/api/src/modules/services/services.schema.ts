import { z } from 'zod';

export const createServiceSchema = z.object({
  name: z.string().trim().min(1, 'Service name is required'),
  category: z.string().trim().min(1, 'Service category is required'),
  unitPrice: z.number().positive('Unit price must be greater than zero'),
  isTaxable: z.boolean().optional().default(true),
  isActive: z.boolean().optional().default(true),
});

export const updateServiceSchema = z.object({
  name: z.string().trim().min(1, 'Service name cannot be empty').optional(),
  category: z.string().trim().min(1, 'Service category cannot be empty').optional(),
  unitPrice: z.number().positive('Unit price must be greater than zero').optional(),
  isTaxable: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

export const listServicesQuerySchema = z.object({
  category: z.string().trim().min(1).optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  search: z.string().trim().min(1).optional(),
});

export type CreateServiceInput = z.infer<typeof createServiceSchema>;
export type UpdateServiceInput = z.infer<typeof updateServiceSchema>;
export type ListServicesQuery = z.infer<typeof listServicesQuerySchema>;
