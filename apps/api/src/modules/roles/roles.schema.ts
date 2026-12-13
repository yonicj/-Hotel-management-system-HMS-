import { z } from 'zod';

export const createRoleSchema = z.object({
  name: z.string().min(2).max(60),
  description: z.string().max(255).optional(),
});

export const updateRolePermissionsSchema = z
  .object({
    permissionIds: z.array(z.string().uuid()).optional(),
    permissions: z.array(z.string().min(3)).optional(),
  })
  .refine(
    (d) => d.permissionIds !== undefined || d.permissions !== undefined,
    'Either permissionIds or permissions array is required'
  );

export type CreateRoleInput = z.infer<typeof createRoleSchema>;
export type UpdateRolePermissionsInput = z.infer<typeof updateRolePermissionsSchema>;
