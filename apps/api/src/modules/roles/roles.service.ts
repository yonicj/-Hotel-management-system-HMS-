import { ROLES, splitPermission } from '@ehms/config';
import { ErrorCode } from '@ehms/types';
import { prisma } from '../../config/database';
import { deleteCache } from '../../config/redis';
import { AppError } from '../../shared/utils/app-error';
import { recordAuditLog, AUDIT_ACTIONS } from '../../shared/utils/audit';
import { CreateRoleInput, UpdateRolePermissionsInput } from './roles.schema';

export const READ_ONLY_SEEDED_ROLES = new Set<string>([
  ROLES.SUPER_ADMIN,
  'SUPER_ADMIN',
  ROLES.HOTEL_MANAGER,
  ROLES.RECEPTIONIST,
  ROLES.HOUSEKEEPER,
  ROLES.ACCOUNTANT,
]);

function formatRole<T extends { name: string }>(role: T) {
  return {
    ...role,
    isEditable: !READ_ONLY_SEEDED_ROLES.has(role.name),
  };
}

export async function getRoles() {
  const roles = await prisma.role.findMany({
    include: {
      rolePermissions: {
        include: { permission: true },
      },
    },
    orderBy: { name: 'asc' },
  });
  return roles.map(formatRole);
}

export async function getRoleById(id: string) {
  const role = await prisma.role.findUnique({
    where: { id },
    include: {
      rolePermissions: {
        include: { permission: true },
      },
    },
  });
  if (!role) {
    throw new AppError('Role not found', 404, ErrorCode.NOT_FOUND);
  }
  return formatRole(role);
}

export async function getPermissions() {
  return prisma.permission.findMany({
    orderBy: [{ resource: 'asc' }, { action: 'asc' }],
  });
}

export async function createRole(input: CreateRoleInput, userId: string, hotelId?: string) {
  const existing = await prisma.role.findUnique({ where: { name: input.name } });
  if (existing) {
    throw new AppError(`Role "${input.name}" already exists`, 409, ErrorCode.CONFLICT);
  }

  return prisma.$transaction(async (tx) => {
    const role = await tx.role.create({
      data: {
        name: input.name,
        description: input.description ?? '',
      },
      include: {
        rolePermissions: {
          include: { permission: true },
        },
      },
    });

    await recordAuditLog({
      hotelId: hotelId ?? null,
      userId,
      action: AUDIT_ACTIONS.ROLE_PERMISSIONS_UPDATED,
      entityType: 'Role',
      entityId: role.id,
      changes: {
        before: null,
        after: { name: role.name, description: role.description },
      },
      tx,
    });

    return formatRole(role);
  });
}

export async function updateRolePermissions(
  roleId: string,
  input: UpdateRolePermissionsInput,
  userId: string,
  hotelId?: string
) {
  const role = await prisma.role.findUnique({
    where: { id: roleId },
    include: {
      rolePermissions: {
        include: { permission: true },
      },
    },
  });
  if (!role) {
    throw new AppError('Role not found', 404, ErrorCode.NOT_FOUND);
  }

  if (READ_ONLY_SEEDED_ROLES.has(role.name)) {
    throw new AppError(
      `Role "${role.name}" is a read-only system role and its permissions cannot be modified`,
      403,
      ErrorCode.FORBIDDEN
    );
  }

  let resolvedPermissionIds: string[] = [];

  if (input.permissionIds !== undefined) {
    const uniqueIds = [...new Set(input.permissionIds)];
    if (uniqueIds.length > 0) {
      const found = await prisma.permission.findMany({
        where: { id: { in: uniqueIds } },
        select: { id: true },
      });
      if (found.length !== uniqueIds.length) {
        throw new AppError('One or more permissionIds do not exist', 400, ErrorCode.VALIDATION_ERROR);
      }
    }
    resolvedPermissionIds = uniqueIds;
  } else if (input.permissions !== undefined) {
    const uniqueKeys = [...new Set(input.permissions)];
    if (uniqueKeys.length > 0) {
      const pairs = uniqueKeys.map((k) => splitPermission(k));
      const found = await prisma.permission.findMany({
        where: {
          OR: pairs.map((p) => ({ resource: p.resource, action: p.action })),
        },
        select: { id: true, resource: true, action: true },
      });
      if (found.length !== uniqueKeys.length) {
        throw new AppError('One or more permission names are invalid', 400, ErrorCode.VALIDATION_ERROR);
      }
      resolvedPermissionIds = found.map((f) => f.id);
    }
  }

  const beforePerms = role.rolePermissions.map(
    (rp) => `${rp.permission.resource}:${rp.permission.action}`
  );

  const updated = await prisma.$transaction(async (tx) => {
    await tx.rolePermission.deleteMany({
      where: { roleId },
    });

    if (resolvedPermissionIds.length > 0) {
      await tx.rolePermission.createMany({
        data: resolvedPermissionIds.map((permissionId) => ({
          roleId,
          permissionId,
        })),
      });
    }

    const refreshed = await tx.role.findUniqueOrThrow({
      where: { id: roleId },
      include: {
        rolePermissions: {
          include: { permission: true },
        },
      },
    });

    const afterPerms = refreshed.rolePermissions.map(
      (rp) => `${rp.permission.resource}:${rp.permission.action}`
    );

    await recordAuditLog({
      hotelId: hotelId ?? null,
      userId,
      action: AUDIT_ACTIONS.ROLE_PERMISSIONS_UPDATED,
      entityType: 'Role',
      entityId: roleId,
      changes: {
        roleName: role.name,
        before: beforePerms,
        after: afterPerms,
      },
      tx,
    });

    return formatRole(refreshed);
  });

  // Invalidate cached permissions for this role in Redis
  await deleteCache(`permissions:role:${role.name}`);

  return updated;
}
