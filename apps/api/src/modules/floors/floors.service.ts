import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { ErrorCode } from '@ehms/types';
import { recordAuditLog, AUDIT_ACTIONS } from '../../shared/utils/audit';
import { CreateFloorInput, UpdateFloorInput } from './floors.schema';

export async function getFloors(hotelId: string) {
  return prisma.floor.findMany({
    where: { hotelId },
    include: { rooms: true },
    orderBy: { floorNumber: 'asc' },
  });
}

export async function getFloorById(id: string, hotelId: string) {
  const floor = await prisma.floor.findFirst({
    where: { id, hotelId },
    include: { rooms: true },
  });
  if (!floor) {
    throw new AppError('Floor not found', 404, ErrorCode.NOT_FOUND);
  }
  return floor;
}

export async function createFloor(
  hotelId: string,
  input: CreateFloorInput,
  userId: string
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.floor.findUnique({
      where: { hotelId_floorNumber: { hotelId, floorNumber: input.floorNumber } },
    });
    if (existing) {
      throw new AppError(
        `Floor number ${input.floorNumber} already exists in this hotel`,
        409,
        ErrorCode.CONFLICT
      );
    }

    const floor = await tx.floor.create({
      data: {
        hotelId,
        floorNumber: input.floorNumber,
        name: input.name,
        description: input.description,
      },
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.FLOOR_CREATED,
      entityType: 'Floor',
      entityId: floor.id,
      changes: {
        floorNumber: floor.floorNumber,
        name: floor.name,
        description: floor.description,
      },
      tx,
    });

    return floor;
  });
}

export async function updateFloor(
  id: string,
  hotelId: string,
  input: UpdateFloorInput,
  userId: string
) {
  const existing = await getFloorById(id, hotelId);

  return prisma.$transaction(async (tx) => {
    if (input.floorNumber !== undefined && input.floorNumber !== existing.floorNumber) {
      const duplicate = await tx.floor.findUnique({
        where: { hotelId_floorNumber: { hotelId, floorNumber: input.floorNumber } },
      });
      if (duplicate) {
        throw new AppError(
          `Floor number ${input.floorNumber} already exists in this hotel`,
          409,
          ErrorCode.CONFLICT
        );
      }
    }

    const updated = await tx.floor.update({
      where: { id },
      data: input,
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.FLOOR_UPDATED,
      entityType: 'Floor',
      entityId: id,
      changes: {
        before: {
          floorNumber: existing.floorNumber,
          name: existing.name,
          description: existing.description,
        },
        after: input,
      },
      tx,
    });

    return updated;
  });
}

export async function deleteFloor(id: string, hotelId: string, userId: string) {
  const existing = await getFloorById(id, hotelId);

  return prisma.$transaction(async (tx) => {
    const roomCount = await tx.room.count({
      where: { floorId: id, hotelId },
    });
    if (roomCount > 0) {
      throw new AppError(
        `Cannot delete floor ${existing.floorNumber}: ${roomCount} room(s) are still assigned to it`,
        409,
        ErrorCode.CONFLICT
      );
    }

    const deleted = await tx.floor.delete({
      where: { id },
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.FLOOR_DELETED,
      entityType: 'Floor',
      entityId: id,
      changes: {
        before: {
          floorNumber: existing.floorNumber,
          name: existing.name,
        },
        after: null,
      },
      tx,
    });

    return deleted;
  });
}
