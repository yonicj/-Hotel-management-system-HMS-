import { formatDateOnly, todayInHotelTz } from '@ehms/utils';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { ErrorCode } from '@ehms/types';
import { createPostCommitEventDispatcher } from '../../shared/events/room-status.events';
import { recordAuditLog, AUDIT_ACTIONS } from '../../shared/utils/audit';
import {
  activeReservationFilter,
  getAffectedReservationsForRoom,
  sellableRoomFilter,
} from '../../shared/utils/availability';
import {
  attachEffectiveStatus,
  computeRoomEffectiveStatus,
} from '../../shared/utils/effective-status';
import { CreateRoomInput, OutOfServiceInput, UpdateRoomStatusInput } from './rooms.schema';

export async function getRooms(hotelId: string) {
  const rooms = await prisma.room.findMany({
    where: { hotelId },
    include: { roomType: true, floor: true },
    orderBy: [{ floor: { floorNumber: 'asc' } }, { roomNumber: 'asc' }],
  });
  return attachEffectiveStatus(rooms, hotelId);
}

export async function getRoomAvailability(
  hotelId: string,
  checkIn: string,
  checkOut: string,
  roomTypeId?: string
) {
  const checkInDate = new Date(checkIn);
  const checkOutDate = new Date(checkOut);

  if (isNaN(checkInDate.getTime()) || isNaN(checkOutDate.getTime())) {
    throw new AppError(
      'Invalid check-in or check-out date format',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  if (checkOutDate <= checkInDate) {
    throw new AppError(
      'Check-out date must be after check-in date',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  const now = new Date();
  const where: any = {
    hotelId,
    ...sellableRoomFilter(),
  };

  if (roomTypeId) {
    where.roomTypeId = roomTypeId;
  }

  where.reservations = {
    none: {
      ...activeReservationFilter(now),
      checkInDate: { lt: checkOutDate },
      checkOutDate: { gt: checkInDate },
    },
  };

  const rooms = await prisma.room.findMany({
    where,
    include: { roomType: true, floor: true },
    orderBy: [{ floor: { floorNumber: 'asc' } }, { roomNumber: 'asc' }],
  });
  return attachEffectiveStatus(rooms, hotelId);
}

export async function getRoomById(id: string, hotelId: string) {
  const room = await prisma.room.findFirst({
    where: { id, hotelId },
    include: { roomType: true, floor: true },
  });
  if (!room) throw new AppError('Room not found', 404, ErrorCode.NOT_FOUND);
  const effectiveStatus = await computeRoomEffectiveStatus(room.id, hotelId, room.status);
  return { ...room, effectiveStatus };
}

export async function createRoom(hotelId: string, input: CreateRoomInput, createdBy?: string) {
  const room = await prisma.$transaction(async (tx) => {
    const [roomType, floor, existing] = await Promise.all([
      tx.roomType.findFirst({ where: { id: input.roomTypeId, hotelId } }),
      tx.floor.findFirst({ where: { id: input.floorId, hotelId } }),
      tx.room.findFirst({ where: { hotelId, roomNumber: input.roomNumber } }),
    ]);

    if (!roomType) {
      throw new AppError('Room type not found', 404, ErrorCode.NOT_FOUND);
    }
    if (!floor) {
      throw new AppError('Floor not found', 404, ErrorCode.NOT_FOUND);
    }
    if (existing) {
      throw new AppError(
        `Room number ${input.roomNumber} already exists in this hotel`,
        409,
        ErrorCode.CONFLICT
      );
    }

    const created = await tx.room.create({
      data: {
        hotelId,
        roomTypeId: input.roomTypeId,
        floorId: input.floorId,
        roomNumber: input.roomNumber,
        isSmoking: input.isSmoking ?? false,
        notes: input.notes,
        status: 'AVAILABLE',
      },
      include: { roomType: true, floor: true },
    });

    if (createdBy) {
      await recordAuditLog({
        hotelId,
        userId: createdBy,
        action: AUDIT_ACTIONS.ROOM_CREATED,
        entityType: 'Room',
        entityId: created.id,
        changes: {
          roomNumber: created.roomNumber,
          roomTypeId: created.roomTypeId,
          floorId: created.floorId,
          status: created.status,
        },
        tx,
      });
    }

    return created;
  });

  const effectiveStatus = await computeRoomEffectiveStatus(room.id, hotelId, room.status);
  return { ...room, effectiveStatus };
}

export async function updateRoomStatus(
  id: string,
  input: UpdateRoomStatusInput,
  updatedBy: string,
  hotelId: string
) {
  if ((input.status as string) === 'RESERVED') {
    throw new AppError(
      'RESERVED is computed dynamically and cannot be written to room status',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  const room = await getRoomById(id, hotelId);
  const events = createPostCommitEventDispatcher();

  const { updated, effectiveStatus } = await prisma.$transaction(async (tx) => {
    const res = await tx.room.update({
      where: { id },
      data: {
        status: input.status as any,
        notes: input.notes,
        ...(room.status === 'OUT_OF_SERVICE' && input.status !== 'OUT_OF_SERVICE'
          ? { outOfServiceReason: null, expectedBackDate: null }
          : {}),
      },
    });

    const computedEffective = await computeRoomEffectiveStatus(id, hotelId, res.status, tx);
    events.queueRoomStatusTransition({
      hotelId,
      roomId: id,
      roomNumber: room.roomNumber,
      previousStatus: room.status,
      newStatus: res.status,
      effectiveStatus: computedEffective,
      updatedBy,
      reservationId: null,
    });

    await recordAuditLog({
      hotelId,
      userId: updatedBy,
      action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
      entityType: 'Room',
      entityId: id,
      changes: {
        before: { status: room.status, notes: room.notes },
        after: { status: input.status, notes: input.notes },
      },
      tx,
    });

    return { updated: res, effectiveStatus: computedEffective };
  });

  events.flush();

  return { ...updated, effectiveStatus };
}

export async function markOutOfService(
  id: string,
  input: OutOfServiceInput,
  updatedBy: string,
  hotelId: string
) {
  const parsedExpectedBack = new Date(`${input.expectedBackDate}T00:00:00.000Z`);
  if (
    isNaN(parsedExpectedBack.getTime()) ||
    formatDateOnly(parsedExpectedBack) !== input.expectedBackDate
  ) {
    throw new AppError(
      'expectedBackDate must be a valid YYYY-MM-DD calendar date',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  const events = createPostCommitEventDispatcher();

  const result = await prisma.$transaction(async (tx) => {
    const existingLookup = await tx.room.findFirst({
      where: { id, hotelId },
      select: { id: true },
    });
    if (!existingLookup) {
      throw new AppError('Room not found', 404, ErrorCode.NOT_FOUND);
    }

    await tx.$queryRawUnsafe(
      `SELECT id FROM rooms WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      id,
      hotelId
    );

    const [room, hotel] = await Promise.all([
      tx.room.findFirst({
        where: { id, hotelId },
        include: { roomType: true, floor: true },
      }),
      tx.hotel.findUnique({
        where: { id: hotelId },
        select: { timezone: true },
      }),
    ]);

    if (!room) {
      throw new AppError('Room not found', 404, ErrorCode.NOT_FOUND);
    }

    const todayStr = todayInHotelTz(hotel?.timezone || 'Africa/Addis_Ababa');
    if (input.expectedBackDate < todayStr) {
      throw new AppError(
        `expectedBackDate (${input.expectedBackDate}) cannot be before today (${todayStr})`,
        400,
        ErrorCode.VALIDATION_ERROR
      );
    }

    if (room.status === 'OCCUPIED') {
      throw new AppError(
        `Room ${room.roomNumber} is currently OCCUPIED. Move or check out the guest before marking it OUT_OF_SERVICE.`,
        409,
        ErrorCode.CONFLICT,
        { roomNumber: room.roomNumber, status: room.status }
      );
    }

    const previousStatus = room.status;
    const updated = await tx.room.update({
      where: { id },
      data: {
        status: 'OUT_OF_SERVICE',
        outOfServiceReason: input.reason,
        expectedBackDate: parsedExpectedBack,
      },
      include: { roomType: true, floor: true },
    });

    const effectiveStatus = await computeRoomEffectiveStatus(id, hotelId, updated.status, tx);

    if (previousStatus !== 'OUT_OF_SERVICE') {
      events.queueRoomStatusTransition({
        hotelId,
        roomId: id,
        roomNumber: room.roomNumber,
        previousStatus,
        newStatus: 'OUT_OF_SERVICE',
        effectiveStatus,
        updatedBy,
        reservationId: null,
      });
    }

    await recordAuditLog({
      hotelId,
      userId: updatedBy,
      action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
      entityType: 'Room',
      entityId: id,
      changes: {
        before: {
          status: previousStatus,
          outOfServiceReason: room.outOfServiceReason,
          expectedBackDate: room.expectedBackDate ? formatDateOnly(room.expectedBackDate) : null,
        },
        after: {
          status: 'OUT_OF_SERVICE',
          outOfServiceReason: input.reason,
          expectedBackDate: input.expectedBackDate,
        },
        reason: input.reason,
      },
      tx,
    });

    const affectedReservations = await getAffectedReservationsForRoom(tx, hotelId, id);

    return {
      ...updated,
      effectiveStatus,
      affectedReservations,
    };
  });

  events.flush();
  return result;
}
