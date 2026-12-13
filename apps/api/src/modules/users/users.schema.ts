import { z } from 'zod';

export const createUserSchema = z.object({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  email: z.string().email(),
  password: z.string().min(10, 'Password must be at least 10 characters'),
  roleId: z.string().uuid(),
  hotelId: z.string().uuid().optional(),
  mustChangePassword: z.boolean().optional(),
});

export const updateUserSchema = z.object({
  firstName: z.string().min(1).optional(),
  lastName: z.string().min(1).optional(),
  email: z.string().email().optional(),
  roleId: z.string().uuid().optional(),
  isActive: z.boolean().optional(),
});

export const assignRoleSchema = z.object({
  roleId: z.string().uuid(),
});

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type AssignRoleInput = z.infer<typeof assignRoleSchema>;
