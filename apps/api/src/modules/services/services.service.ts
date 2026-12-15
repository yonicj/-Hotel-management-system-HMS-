import { ErrorCode } from '@ehms/types';
import { Decimal, roundMoney } from '@ehms/utils';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { AUDIT_ACTIONS, recordAuditLog } from '../../shared/utils/audit';
import { CreateServiceInput, ListServicesQuery, UpdateServiceInput } from './services.schema';

export async function listServices(hotelId: string, query: ListServicesQuery = {}) {
  return prisma.service.findMany({
    where: {
      hotelId,
      ...(query.category ? { category: { equals: query.category, mode: 'insensitive' } } : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(query.search ? { name: { contains: query.search, mode: 'insensitive' } } : {}),
    },
    orderBy: [{ category: 'asc' }, { name: 'asc' }],
  });
}

export async function getServiceById(id: string, hotelId: string) {
  const service = await prisma.service.findFirst({
    where: { id, hotelId },
  });
  if (!service) {
    throw new AppError('Service not found', 404, ErrorCode.NOT_FOUND);
  }
  return service;
}

export async function createService(
  hotelId: string,
  input: CreateServiceInput,
  userId: string
) {
  const unitPrice = roundMoney(new Decimal(input.unitPrice));

  return prisma.$transaction(async (tx) => {
    const service = await tx.service.create({
      data: {
        hotelId,
        name: input.name.trim(),
        category: input.category.trim(),
        unitPrice,
        isTaxable: input.isTaxable ?? true,
        isActive: input.isActive ?? true,
      },
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.SERVICE_CREATED,
      entityType: 'Service',
      entityId: service.id,
      changes: {
        name: service.name,
        category: service.category,
        unitPrice: unitPrice.toString(),
        isTaxable: service.isTaxable,
        isActive: service.isActive,
      },
      tx,
    });

    return service;
  });
}

export async function updateService(
  id: string,
  hotelId: string,
  input: UpdateServiceInput,
  userId: string
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.service.findFirst({ where: { id, hotelId } });
    if (!existing) {
      throw new AppError('Service not found', 404, ErrorCode.NOT_FOUND);
    }

    const nextUnitPrice =
      input.unitPrice !== undefined ? roundMoney(new Decimal(input.unitPrice)) : undefined;

    const updated = await tx.service.update({
      where: { id: existing.id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.category !== undefined ? { category: input.category.trim() } : {}),
        ...(nextUnitPrice !== undefined ? { unitPrice: nextUnitPrice } : {}),
        ...(input.isTaxable !== undefined ? { isTaxable: input.isTaxable } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.SERVICE_UPDATED,
      entityType: 'Service',
      entityId: updated.id,
      changes: {
        before: {
          name: existing.name,
          category: existing.category,
          unitPrice: existing.unitPrice.toString(),
          isTaxable: existing.isTaxable,
          isActive: existing.isActive,
        },
        after: {
          name: updated.name,
          category: updated.category,
          unitPrice: updated.unitPrice.toString(),
          isTaxable: updated.isTaxable,
          isActive: updated.isActive,
        },
      },
      tx,
    });

    return updated;
  });
}

export async function deactivateService(id: string, hotelId: string, userId: string) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.service.findFirst({ where: { id, hotelId } });
    if (!existing) {
      throw new AppError('Service not found', 404, ErrorCode.NOT_FOUND);
    }

    const updated = await tx.service.update({
      where: { id: existing.id },
      data: { isActive: false },
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.SERVICE_DEACTIVATED,
      entityType: 'Service',
      entityId: updated.id,
      changes: {
        before: { isActive: existing.isActive },
        after: { isActive: false },
      },
      tx,
    });

    return updated;
  });
}
