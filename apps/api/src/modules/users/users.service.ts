import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { ROLES } from '@ehms/config';
import { ErrorCode } from '@ehms/types';
import { parsePaginationParams, buildPaginationMeta, getSkip } from '@ehms/utils';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { recordAuditLog, AUDIT_ACTIONS } from '../../shared/utils/audit';
import { CreateUserInput, UpdateUserInput } from './users.schema';

const safeUserSelect = {
  id: true,
  hotelId: true,
  firstName: true,
  lastName: true,
  email: true,
  roleId: true,
  isActive: true,
  mustChangePassword: true,
  lastLogin: true,
  createdAt: true,
  role: { select: { id: true, name: true } },
} as const;

function isSuperAdminRoleName(roleName: string): boolean {
  return roleName === ROLES.SUPER_ADMIN || roleName === 'SUPER_ADMIN' || roleName === 'admin';
}

function assertCanManageTargetRole(targetRoleName: string, callerRole: string) {
  if (isSuperAdminRoleName(targetRoleName) && !isSuperAdminRoleName(callerRole)) {
    throw new AppError(
      'Forbidden: Hotel Manager cannot create or modify a Super Admin user',
      403,
      ErrorCode.FORBIDDEN
    );
  }
}

function generateTemporaryPassword(): string {
  const token = crypto.randomBytes(6).toString('base64url');
  return `Ehms!${token}9`;
}

export async function getUsers(hotelId: string, rawPage: unknown, rawLimit: unknown) {
  const { page, limit } = parsePaginationParams(rawPage, rawLimit);
  const skip = getSkip(page, limit);

  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where: { hotelId },
      select: safeUserSelect,
      skip,
      take: limit,
      orderBy: { createdAt: 'desc' },
    }),
    prisma.user.count({ where: { hotelId } }),
  ]);

  return { users, pagination: buildPaginationMeta(page, limit, total) };
}

export async function getUserById(id: string, hotelId: string) {
  const user = await prisma.user.findFirst({
    where: { id, hotelId },
    select: safeUserSelect,
  });
  if (!user) throw new AppError('User not found', 404, ErrorCode.NOT_FOUND);
  return user;
}

export async function createUser(
  input: CreateUserInput,
  callerHotelId: string,
  callerId: string,
  callerRole: string
) {
  if (input.hotelId && input.hotelId !== callerHotelId) {
    throw new AppError('Hotel not found', 404, ErrorCode.NOT_FOUND);
  }

  const targetRole = await prisma.role.findUnique({ where: { id: input.roleId } });
  if (!targetRole) {
    throw new AppError('Role not found', 404, ErrorCode.NOT_FOUND);
  }
  assertCanManageTargetRole(targetRole.name, callerRole);

  const exists = await prisma.user.findUnique({ where: { email: input.email } });
  if (exists) throw new AppError('Email already in use', 409, ErrorCode.CONFLICT);

  const passwordHash = await bcrypt.hash(input.password, 12);

  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        hotelId: callerHotelId,
        firstName: input.firstName,
        lastName: input.lastName,
        email: input.email,
        passwordHash,
        roleId: input.roleId,
        mustChangePassword: input.mustChangePassword ?? false,
      },
      select: safeUserSelect,
    });

    await recordAuditLog({
      hotelId: callerHotelId,
      userId: callerId,
      action: AUDIT_ACTIONS.USER_CREATED,
      entityType: 'User',
      entityId: user.id,
      changes: {
        email: user.email,
        roleId: user.roleId,
        roleName: targetRole.name,
      },
      tx,
    });

    return user;
  });
}

export async function updateUser(
  id: string,
  hotelId: string,
  input: UpdateUserInput,
  callerId: string,
  callerRole: string
) {
  const existing = await getUserById(id, hotelId);
  assertCanManageTargetRole(existing.role.name, callerRole);

  if (input.roleId && input.roleId !== existing.roleId) {
    const newRole = await prisma.role.findUnique({ where: { id: input.roleId } });
    if (!newRole) {
      throw new AppError('Role not found', 404, ErrorCode.NOT_FOUND);
    }
    assertCanManageTargetRole(newRole.name, callerRole);
  }

  if (input.email && input.email !== existing.email) {
    const duplicate = await prisma.user.findUnique({ where: { email: input.email } });
    if (duplicate) throw new AppError('Email already in use', 409, ErrorCode.CONFLICT);
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id },
      data: input,
      select: safeUserSelect,
    });

    await recordAuditLog({
      hotelId,
      userId: callerId,
      action: AUDIT_ACTIONS.USER_UPDATED,
      entityType: 'User',
      entityId: id,
      changes: {
        before: {
          firstName: existing.firstName,
          lastName: existing.lastName,
          email: existing.email,
          roleId: existing.roleId,
          isActive: existing.isActive,
        },
        after: input,
      },
      tx,
    });

    return updated;
  });
}

export async function deactivateUser(
  id: string,
  hotelId: string,
  callerId: string,
  callerRole: string
) {
  const existing = await getUserById(id, hotelId);
  assertCanManageTargetRole(existing.role.name, callerRole);

  return prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id },
      data: { isActive: false },
      select: safeUserSelect,
    });

    await recordAuditLog({
      hotelId,
      userId: callerId,
      action: AUDIT_ACTIONS.USER_DEACTIVATED,
      entityType: 'User',
      entityId: id,
      changes: {
        before: { isActive: existing.isActive },
        after: { isActive: false },
      },
      tx,
    });

    return updated;
  });
}

export async function assignRole(
  id: string,
  hotelId: string,
  roleId: string,
  callerId: string,
  callerRole: string
) {
  const existing = await getUserById(id, hotelId);
  assertCanManageTargetRole(existing.role.name, callerRole);

  const newRole = await prisma.role.findUnique({ where: { id: roleId } });
  if (!newRole) {
    throw new AppError('Role not found', 404, ErrorCode.NOT_FOUND);
  }
  assertCanManageTargetRole(newRole.name, callerRole);

  return prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id },
      data: { roleId },
      select: safeUserSelect,
    });

    await recordAuditLog({
      hotelId,
      userId: callerId,
      action: AUDIT_ACTIONS.USER_ROLE_ASSIGNED,
      entityType: 'User',
      entityId: id,
      changes: {
        before: { roleId: existing.roleId, roleName: existing.role.name },
        after: { roleId, roleName: newRole.name },
      },
      tx,
    });

    return updated;
  });
}

export async function resetPassword(
  id: string,
  hotelId: string,
  callerId: string,
  callerRole: string
) {
  const existing = await getUserById(id, hotelId);
  assertCanManageTargetRole(existing.role.name, callerRole);

  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await bcrypt.hash(temporaryPassword, 12);

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id },
      data: {
        passwordHash,
        mustChangePassword: true,
        failedLoginCount: 0,
        lockedUntil: null,
      },
    });

    await recordAuditLog({
      hotelId,
      userId: callerId,
      action: AUDIT_ACTIONS.USER_PASSWORD_RESET,
      entityType: 'User',
      entityId: id,
      changes: {
        targetEmail: existing.email,
        mustChangePassword: true,
      },
      tx,
    });
  });

  return {
    userId: existing.id,
    email: existing.email,
    mustChangePassword: true,
    temporaryPassword,
  };
}
