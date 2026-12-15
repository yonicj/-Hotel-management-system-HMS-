import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { ErrorCode } from '@ehms/types';
import {
  generateConfirmationNumber,
  parsePaginationParams,
  buildPaginationMeta,
  getSkip,
  formatDateOnly,
  Decimal,
  roundMoney,
} from '@ehms/utils';
import { recordAuditLog, AUDIT_ACTIONS } from '../../shared/utils/audit';
import {
  activeReservationFilter,
  assertRoomTypeCapacityPerNight,
  expireOverlappingHoldsForRoom,
  hasOpenMaintenanceReport,
  sellableRoomFilter,
} from '../../shared/utils/availability';
import { computeRate } from '../rate-plans/rate-plans.service';
import {
  computeReservationDepositPaid,
  isLateCancellationAt,
  settleReservationFeeInTx,
} from '../billing/fee-settlement';
import { emitRoomStatusChanged, emitRoomStatusUpdated } from '../../shared/events/room-status.events';
import { computeRoomEffectiveStatus } from '../../shared/utils/effective-status';
import { CreateReservationInput, UpdateReservationInput } from './reservations.schema';

async function emitRoomEffectiveStatusUpdate(
  roomId: string | null | undefined,
  hotelId: string,
  userId: string,
  reservationId: string
) {
  if (!roomId) return;
  const room = await prisma.room.findFirst({
    where: { id: roomId, hotelId },
    select: { id: true, roomNumber: true, status: true },
  });
  if (!room) return;
  const effectiveStatus = await computeRoomEffectiveStatus(room.id, hotelId, room.status);
  emitRoomStatusUpdated(hotelId, {
    roomId: room.id,
    roomNumber: room.roomNumber,
    status: room.status,
    effectiveStatus,
    updatedBy: userId,
    updatedAt: new Date().toISOString(),
  });
  emitRoomStatusChanged({
    hotelId,
    roomId: room.id,
    roomNumber: room.roomNumber,
    previousStatus: room.status,
    newStatus: room.status,
    effectiveStatus,
    reservationId,
  });
}

function handleReservationDbError(err: any): never {
  const errMsg = String(err?.message || '');
  const pgCode = err?.meta?.code || err?.code || '';
  if (
    pgCode === '23P01' ||
    errMsg.includes('23P01') ||
    errMsg.includes('reservations_no_room_overlap') ||
    errMsg.includes('conflicting key value violates exclusion constraint')
  ) {
    throw new AppError(
      'Room is no longer available for the selected dates',
      409,
      ErrorCode.ROOM_UNAVAILABLE,
      err?.meta ?? null
    );
  }
  throw err;
}

async function assertSpecificRoomAvailable(
  tx: Prisma.TransactionClient,
  params: {
    hotelId: string;
    roomId: string;
    roomTypeId: string;
    checkInDate: Date;
    checkOutDate: Date;
    actorUserId: string;
    excludeReservationId?: string;
    now?: Date;
  }
) {
  const now = params.now ?? new Date();
  const room = await tx.room.findFirst({
    where: { id: params.roomId, hotelId: params.hotelId },
    include: { roomType: true },
  });

  if (!room) {
    throw new AppError('Room not found', 404, ErrorCode.NOT_FOUND);
  }

  if (['MAINTENANCE', 'OUT_OF_SERVICE'].includes(room.status)) {
    throw new AppError(
      'The selected room is unavailable due to maintenance or service outage',
      409,
      ErrorCode.ROOM_UNAVAILABLE
    );
  }

  if (await hasOpenMaintenanceReport(tx, room.id)) {
    throw new AppError(
      'The selected room has an open maintenance report',
      409,
      ErrorCode.ROOM_UNAVAILABLE
    );
  }

  if (room.roomTypeId !== params.roomTypeId) {
    throw new AppError(
      'The selected room does not match the requested room type',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  const overlapping = await tx.reservation.findFirst({
    where: {
      ...(params.excludeReservationId ? { id: { not: params.excludeReservationId } } : {}),
      roomId: params.roomId,
      ...activeReservationFilter(now),
      checkInDate: { lt: params.checkOutDate },
      checkOutDate: { gt: params.checkInDate },
    },
  });

  if (overlapping) {
    throw new AppError(
      'Room is no longer available for the selected dates',
      409,
      ErrorCode.ROOM_UNAVAILABLE
    );
  }

  // Reap any expired overlapping PENDING holds on this room before writing
  await expireOverlappingHoldsForRoom(
    tx,
    params.hotelId,
    params.roomId,
    params.checkInDate,
    params.checkOutDate,
    params.actorUserId,
    now
  );

  return room;
}

export async function getReservations(
  hotelId: string,
  filters: Record<string, string>,
  rawPage: unknown,
  rawLimit: unknown
) {
  const { page, limit } = parsePaginationParams(rawPage, rawLimit, 200);
  const skip = getSkip(page, limit);

  const where: any = { hotelId };
  if (filters.status) where.status = filters.status;
  if (filters.date) {
    where.checkInDate = { lte: new Date(filters.date) };
    where.checkOutDate = { gte: new Date(filters.date) };
  }
  if (filters.startDate && filters.endDate) {
    where.checkInDate = { lt: new Date(filters.endDate) };
    where.checkOutDate = { gt: new Date(filters.startDate) };
  }

  const [reservations, total] = await Promise.all([
    prisma.reservation.findMany({
      where,
      include: {
        room: true,
        roomType: true,
        reservationGuests: { include: { guest: true }, where: { isPrimary: true } },
        folios: {
          include: {
            payments: { select: { amount: true, status: true } },
            refunds: { select: { amount: true, status: true } },
          },
        },
      },
      skip,
      take: limit,
      orderBy: { createdAt: 'desc' },
    }),
    prisma.reservation.count({ where }),
  ]);

  return {
    reservations: reservations.map((r) => ({
      ...r,
      depositPaid: computeReservationDepositPaid(r.folios),
    })),
    pagination: buildPaginationMeta(page, limit, total),
  };
}

export async function getExpiredHolds(
  hotelId: string,
  rawPage?: unknown,
  rawLimit?: unknown
) {
  const { page, limit } = parsePaginationParams(rawPage, rawLimit, 200);
  const skip = getSkip(page, limit);
  const now = new Date();

  const where: Prisma.ReservationWhereInput = {
    hotelId,
    status: 'PENDING',
    holdExpiresAt: { not: null, lte: now },
  };

  const [reservations, total] = await Promise.all([
    prisma.reservation.findMany({
      where,
      include: {
        room: true,
        roomType: true,
        reservationGuests: { include: { guest: true }, where: { isPrimary: true } },
        folios: {
          include: {
            payments: { select: { amount: true, status: true } },
            refunds: { select: { amount: true, status: true } },
          },
        },
      },
      skip,
      take: limit,
      orderBy: { holdExpiresAt: 'asc' },
    }),
    prisma.reservation.count({ where }),
  ]);

  return {
    reservations: reservations.map((r) => ({
      ...r,
      depositPaid: computeReservationDepositPaid(r.folios),
    })),
    pagination: buildPaginationMeta(page, limit, total),
  };
}

export async function getReservationById(id: string, hotelId?: string) {
  const r = await prisma.reservation.findFirst({
    where: hotelId ? { id, hotelId } : { id },
    include: {
      room: true,
      roomType: true,
      ratePlan: true,
      reservationGuests: { include: { guest: true } },
      folios: {
        include: {
          payments: { select: { amount: true, status: true } },
          refunds: { select: { amount: true, status: true } },
        },
      },
    },
  });
  if (!r) throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);
  return {
    ...r,
    depositPaid: computeReservationDepositPaid(r.folios),
  };
}

export async function createReservation(
  hotelId: string,
  input: CreateReservationInput,
  createdBy: string
) {
  const checkIn = new Date(input.checkInDate);
  const checkOut = new Date(input.checkOutDate);

  if (isNaN(checkIn.getTime()) || isNaN(checkOut.getTime())) {
    throw new AppError(
      'Invalid check-in or check-out date format',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  if (checkOut <= checkIn) {
    throw new AppError(
      'Check-out date must be after check-in date',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  const reservation = await prisma.$transaction(async (tx) => {
    const hotel = await tx.hotel.findUnique({
      where: { id: hotelId },
      select: { timezone: true, pendingHoldHours: true },
    });
    if (!hotel) {
      throw new AppError('Hotel not found', 404, ErrorCode.NOT_FOUND);
    }

    const roomType = await tx.roomType.findFirst({
      where: { id: input.roomTypeId, hotelId },
      select: { id: true },
    });
    if (!roomType) {
      throw new AppError('Room type not found', 404, ErrorCode.NOT_FOUND);
    }

    if (input.ratePlanId) {
      const explicitPlan = await tx.ratePlan.findFirst({
        where: { id: input.ratePlanId, hotelId },
        select: { id: true },
      });
      if (!explicitPlan) {
        throw new AppError('Rate plan not found', 404, ErrorCode.NOT_FOUND);
      }
    }

    // 1. Compute rate within transaction
    const { nights, totalAmount, ratePlan } = await computeRate(
      input.roomTypeId,
      input.checkInDate,
      input.checkOutDate,
      tx
    );
    if (nights <= 0) {
      throw new AppError(
        'Check-out date must be after check-in date',
        400,
        ErrorCode.VALIDATION_ERROR
      );
    }
    const totalAmountDecimal = roundMoney(new Decimal(totalAmount));

    // 2. Validate guest exists
    const guest = await tx.guest.findUnique({ where: { id: input.guestId } });
    if (!guest) {
      throw new AppError('Guest not found', 404, ErrorCode.NOT_FOUND);
    }

    const now = new Date();
    let assignedRoomId: string | null = null;

    // 3. Room assignment and availability verification
    if (input.roomId) {
      await assertSpecificRoomAvailable(tx, {
        hotelId,
        roomId: input.roomId,
        roomTypeId: input.roomTypeId,
        checkInDate: checkIn,
        checkOutDate: checkOut,
        actorUserId: createdBy,
        now,
      });
      assignedRoomId = input.roomId;
    } else {
      // No specific roomId passed: advisory lock + per-night capacity check across each requested night
      await assertRoomTypeCapacityPerNight(tx, {
        hotelId,
        roomTypeId: input.roomTypeId,
        checkInDate: checkIn,
        checkOutDate: checkOut,
        now,
      });

      // Auto-assign an available free sellable room if a single unit is free across all nights
      const freeRoom = await tx.room.findFirst({
        where: {
          hotelId,
          roomTypeId: input.roomTypeId,
          ...sellableRoomFilter(),
          reservations: {
            none: {
              ...activeReservationFilter(now),
              checkInDate: { lt: checkOut },
              checkOutDate: { gt: checkIn },
            },
          },
        },
        select: { id: true },
      });

      if (freeRoom) {
        await expireOverlappingHoldsForRoom(
          tx,
          hotelId,
          freeRoom.id,
          checkIn,
          checkOut,
          createdBy,
          now
        );
      }

      assignedRoomId = freeRoom?.id ?? null;
    }

    const confirmationNumber = generateConfirmationNumber(hotel?.timezone || 'Africa/Addis_Ababa');
    const pendingHoldHours = hotel?.pendingHoldHours ?? 24;
    const holdExpiresAt = new Date(now.getTime() + pendingHoldHours * 60 * 60 * 1000);

    try {
      const res = await tx.reservation.create({
        data: {
          confirmationNumber,
          hotelId,
          roomTypeId: input.roomTypeId,
          roomId: assignedRoomId,
          ratePlanId: input.ratePlanId || ratePlan?.id || null,
          checkInDate: checkIn,
          checkOutDate: checkOut,
          adults: input.adults ?? 1,
          children: input.children ?? 0,
          source: (input.source as any) ?? 'WALK_IN',
          specialRequests: input.specialRequests,
          totalAmount: totalAmountDecimal,
          holdExpiresAt,
          createdBy,
          status: 'PENDING',
        },
      });

      await tx.reservationGuest.create({
        data: { reservationId: res.id, guestId: input.guestId, isPrimary: true },
      });

      await tx.folio.create({
        data: {
          reservationId: res.id,
          folioNumber: `FOL-${res.confirmationNumber}`,
          status: 'OPEN',
        },
      });

      await recordAuditLog({
        userId: createdBy,
        action: AUDIT_ACTIONS.RESERVATION_CREATED,
        entityType: 'Reservation',
        entityId: res.id,
        changes: {
          before: null,
          after: {
            confirmationNumber: res.confirmationNumber,
            status: 'PENDING',
            roomTypeId: input.roomTypeId,
            roomId: assignedRoomId,
            checkInDate: input.checkInDate,
            checkOutDate: input.checkOutDate,
            totalAmount: totalAmountDecimal.toString(),
          },
        },
        tx,
      });

      return res;
    } catch (err: any) {
      handleReservationDbError(err);
    }
  });

  await emitRoomEffectiveStatusUpdate(reservation.roomId, hotelId, createdBy, reservation.id);
  return getReservationById(reservation.id, hotelId);
}

export async function modifyReservation(
  id: string,
  input: UpdateReservationInput,
  userId: string,
  hotelId: string
) {
  const { updated, previousRoomId } = await prisma.$transaction(async (tx) => {
    const existing = await tx.reservation.findFirst({
      where: { id, hotelId },
      include: {
        room: true,
        roomType: true,
        reservationGuests: true,
      },
    });

    if (!existing) {
      throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);
    }

    // Enforce SRS state transitions
    if (['CANCELLED', 'COMPLETED'].includes(existing.status)) {
      throw new AppError(
        'Cannot modify a cancelled or completed reservation',
        400,
        ErrorCode.BAD_REQUEST
      );
    }

    if (input.status && input.status !== existing.status) {
      const ALLOWED_TRANSITIONS: Record<string, string[]> = {
        PENDING: ['CONFIRMED', 'CANCELLED', 'NO_SHOW'],
        CONFIRMED: ['CHECKED_IN', 'CANCELLED', 'NO_SHOW'],
        CHECKED_IN: ['COMPLETED'],
        COMPLETED: [],
        CANCELLED: [],
        NO_SHOW: [],
      };

      const allowed = ALLOWED_TRANSITIONS[existing.status] || [];
      if (!allowed.includes(input.status)) {
        throw new AppError(
          `Cannot transition reservation from ${existing.status} to ${input.status}`,
          400,
          ErrorCode.BAD_REQUEST
        );
      }
    }

    // Determine effective fields
    const effectiveCheckIn = input.checkInDate ? new Date(input.checkInDate) : existing.checkInDate;
    const effectiveCheckOut = input.checkOutDate ? new Date(input.checkOutDate) : existing.checkOutDate;
    const effectiveRoomTypeId = input.roomTypeId ?? existing.roomTypeId;
    const effectiveRoomId = input.roomId !== undefined ? input.roomId : existing.roomId;
    const effectiveStatus = input.status ?? existing.status;

    if (isNaN(effectiveCheckIn.getTime()) || isNaN(effectiveCheckOut.getTime())) {
      throw new AppError(
        'Invalid check-in or check-out date format',
        400,
        ErrorCode.VALIDATION_ERROR
      );
    }

    if (effectiveCheckOut <= effectiveCheckIn) {
      throw new AppError(
        'Check-out date must be after check-in date',
        400,
        ErrorCode.VALIDATION_ERROR
      );
    }

    const now = new Date();
    const trimmedCancelReason = (input.cancelReason ?? input.reason)?.trim() || null;

    if (effectiveStatus === 'CANCELLED' && existing.status !== 'CANCELLED') {
      if (!trimmedCancelReason) {
        throw new AppError(
          'Cancellation reason is required',
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }
    }

    // Verify room availability if reservation remains in active state
    if (['PENDING', 'CONFIRMED', 'CHECKED_IN'].includes(effectiveStatus)) {
      if (effectiveRoomId) {
        await assertSpecificRoomAvailable(tx, {
          hotelId: existing.hotelId,
          roomId: effectiveRoomId,
          roomTypeId: effectiveRoomTypeId,
          checkInDate: effectiveCheckIn,
          checkOutDate: effectiveCheckOut,
          actorUserId: userId || existing.createdBy,
          excludeReservationId: id,
          now,
        });
      } else {
        await assertRoomTypeCapacityPerNight(tx, {
          hotelId: existing.hotelId,
          roomTypeId: effectiveRoomTypeId,
          checkInDate: effectiveCheckIn,
          checkOutDate: effectiveCheckOut,
          excludeReservationId: id,
          now,
        });
      }
    }

    // Recalculate rate using Decimal arithmetic if dates or roomTypeId changed
    let newTotalAmount: any = existing.totalAmount;
    if (
      input.checkInDate ||
      input.checkOutDate ||
      input.roomTypeId ||
      input.ratePlanId !== undefined
    ) {
      const checkInStr = formatDateOnly(effectiveCheckIn);
      const checkOutStr = formatDateOnly(effectiveCheckOut);
      const { totalAmount } = await computeRate(
        effectiveRoomTypeId,
        checkInStr,
        checkOutStr,
        tx
      );
      newTotalAmount = new Decimal(totalAmount);
    }

    // Update guest if provided
    if (input.guestId) {
      const guest = await tx.guest.findUnique({ where: { id: input.guestId } });
      if (!guest) {
        throw new AppError('Guest not found', 404, ErrorCode.NOT_FOUND);
      }
      await tx.reservationGuest.deleteMany({ where: { reservationId: id } });
      await tx.reservationGuest.create({
        data: { reservationId: id, guestId: input.guestId, isPrimary: true },
      });
    }

    try {
      const updated = await tx.reservation.update({
        where: { id },
        data: {
          checkInDate: effectiveCheckIn,
          checkOutDate: effectiveCheckOut,
          roomTypeId: effectiveRoomTypeId,
          roomId: effectiveRoomId,
          ratePlanId: input.ratePlanId !== undefined ? input.ratePlanId : existing.ratePlanId,
          adults: input.adults !== undefined ? input.adults : existing.adults,
          children: input.children !== undefined ? input.children : existing.children,
          source: (input.source as any) !== undefined ? input.source : existing.source,
          specialRequests: input.specialRequests !== undefined ? input.specialRequests : existing.specialRequests,
          status: effectiveStatus as any,
          holdExpiresAt: effectiveStatus === 'CONFIRMED' ? null : existing.holdExpiresAt,
          cancelledAt:
            effectiveStatus === 'CANCELLED' && existing.status !== 'CANCELLED'
              ? now
              : existing.cancelledAt,
          cancelReason:
            effectiveStatus === 'CANCELLED' && existing.status !== 'CANCELLED'
              ? trimmedCancelReason
              : input.cancelReason !== undefined
              ? input.cancelReason
              : existing.cancelReason,
          totalAmount: newTotalAmount,
        },
      });

      const auditAction =
        input.status && input.status !== existing.status
          ? input.status === 'CONFIRMED'
            ? AUDIT_ACTIONS.RESERVATION_CONFIRMED
            : input.status === 'CANCELLED'
            ? AUDIT_ACTIONS.RESERVATION_CANCELLED
            : input.status === 'NO_SHOW'
            ? AUDIT_ACTIONS.RESERVATION_NO_SHOW
            : input.status === 'COMPLETED'
            ? AUDIT_ACTIONS.RESERVATION_COMPLETED
            : AUDIT_ACTIONS.RESERVATION_UPDATED
          : AUDIT_ACTIONS.RESERVATION_UPDATED;

      await recordAuditLog({
        userId,
        action: auditAction,
        entityType: 'Reservation',
        entityId: id,
        changes: {
          before: {
            checkInDate: existing.checkInDate,
            checkOutDate: existing.checkOutDate,
            roomTypeId: existing.roomTypeId,
            roomId: existing.roomId,
            status: existing.status,
            totalAmount: existing.totalAmount.toString(),
            specialRequests: existing.specialRequests,
          },
          after: {
            checkInDate: effectiveCheckIn,
            checkOutDate: effectiveCheckOut,
            roomTypeId: effectiveRoomTypeId,
            roomId: effectiveRoomId,
            status: effectiveStatus,
            totalAmount: newTotalAmount.toString(),
            specialRequests: input.specialRequests !== undefined ? input.specialRequests : existing.specialRequests,
          },
        },
        tx,
      });

      return { updated, previousRoomId: existing.roomId };
    } catch (err: any) {
      handleReservationDbError(err);
    }
  });

  if (previousRoomId && previousRoomId !== updated.roomId) {
    await emitRoomEffectiveStatusUpdate(previousRoomId, hotelId, userId, updated.id);
  }
  await emitRoomEffectiveStatusUpdate(updated.roomId, hotelId, userId, updated.id);

  return getReservationById(updated.id, hotelId);
}

export async function confirmReservation(id: string, userId: string, hotelId: string) {
  const updated = await prisma.$transaction(async (tx) => {
    const r = await tx.reservation.findFirst({
      where: { id, hotelId },
    });
    if (!r) throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);

    if (r.status !== 'PENDING') {
      throw new AppError('Only pending reservations can be confirmed', 400, ErrorCode.BAD_REQUEST);
    }

    const now = new Date();
    const resolvedUserId = userId || r.createdBy;

    try {
      // Verify room availability if roomId is assigned (and reap any overlapping expired holds)
      if (r.roomId) {
        await assertSpecificRoomAvailable(tx, {
          hotelId: r.hotelId,
          roomId: r.roomId,
          roomTypeId: r.roomTypeId,
          checkInDate: r.checkInDate,
          checkOutDate: r.checkOutDate,
          actorUserId: resolvedUserId,
          excludeReservationId: id,
          now,
        });
      }

      const updated = await tx.reservation.update({
        where: { id },
        data: { status: 'CONFIRMED', holdExpiresAt: null },
      });

      await recordAuditLog({
        userId: resolvedUserId,
        action: AUDIT_ACTIONS.RESERVATION_CONFIRMED,
        entityType: 'Reservation',
        entityId: id,
        changes: {
          before: { status: r.status },
          after: { status: 'CONFIRMED' },
        },
        tx,
      });

      return updated;
    } catch (err: any) {
      handleReservationDbError(err);
    }
  });

  await emitRoomEffectiveStatusUpdate(updated.roomId, hotelId, userId, id);
  return updated;
}

export async function cancelReservation(
  id: string,
  userId: string,
  hotelId: string,
  cancelReason?: string
) {
  const trimmedReason = cancelReason?.trim();
  if (!trimmedReason) {
    throw new AppError('Cancellation reason is required', 400, ErrorCode.VALIDATION_ERROR);
  }

  const { updated, settlement } = await prisma.$transaction(async (tx) => {
    const r = await tx.reservation.findFirst({
      where: { id, hotelId },
      include: {
        hotel: {
          select: {
            timezone: true,
            checkInTime: true,
            cancellationFreeHours: true,
            cancellationFeeType: true,
            cancellationFeeValue: true,
            cancellationFeeTaxable: true,
          },
        },
      },
    });
    if (!r) throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);

    if (['CHECKED_IN', 'COMPLETED'].includes(r.status)) {
      throw new AppError(
        'Cannot cancel an active or completed reservation',
        400,
        ErrorCode.BAD_REQUEST
      );
    }

    if (r.status === 'CANCELLED') {
      throw new AppError('Reservation is already cancelled', 400, ErrorCode.BAD_REQUEST);
    }

    const resolvedUserId = userId || r.createdBy;
    const cancelledAt = new Date();

    const updated = await tx.reservation.update({
      where: { id },
      data: {
        status: 'CANCELLED',
        cancelledAt,
        cancelReason: trimmedReason,
      },
    });

    const lateCancellation =
      trimmedReason !== 'HOLD_EXPIRED' &&
      isLateCancellationAt({
        cancelledAt,
        checkInDate: r.checkInDate,
        timezone: r.hotel?.timezone || 'Africa/Addis_Ababa',
        checkInTime: r.hotel?.checkInTime || '14:00',
        cancellationFreeHours: r.hotel?.cancellationFreeHours ?? 24,
      });

    const settlement = await settleReservationFeeInTx(tx, {
      reservation: r,
      chargeType: 'CANCELLATION_FEE',
      description: `Late cancellation fee - ${r.confirmationNumber}`,
      feeType: r.hotel?.cancellationFeeType || 'FIRST_NIGHT',
      feeValue: r.hotel?.cancellationFeeValue ?? 100,
      feeTaxable: r.hotel?.cancellationFeeTaxable ?? true,
      applyFee: lateCancellation,
      userId: resolvedUserId,
      timezone: r.hotel?.timezone || 'Africa/Addis_Ababa',
    });

    await recordAuditLog({
      hotelId,
      userId: resolvedUserId,
      action: AUDIT_ACTIONS.RESERVATION_CANCELLED,
      entityType: 'Reservation',
      entityId: id,
      changes: {
        before: { status: r.status },
        after: { status: 'CANCELLED', cancelledAt, cancelReason: trimmedReason },
        lateCancellation,
        cancellationFeeTotalWithTax: settlement.feeTotalWithTax,
        resultingFolioBalance: settlement.balance,
        resultingFolioStatus: settlement.folioStatus,
      },
      tx,
    });

    return { updated, settlement };
  });

  await emitRoomEffectiveStatusUpdate(updated.roomId, hotelId, userId, id);
  const full = await getReservationById(updated.id, hotelId);
  return {
    ...full,
    settlement,
  };
}

export async function assignRoom(
  reservationId: string,
  roomId: string,
  userId: string,
  hotelId: string
) {
  const { updated, previousRoomId } = await prisma.$transaction(async (tx) => {
    const r = await tx.reservation.findFirst({
      where: { id: reservationId, hotelId },
    });
    if (!r) throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);

    if (['CANCELLED', 'COMPLETED'].includes(r.status)) {
      throw new AppError(
        'Cannot assign a room to a cancelled or completed reservation',
        400,
        ErrorCode.BAD_REQUEST
      );
    }

    const resolvedUserId = userId || r.createdBy;
    const now = new Date();

    try {
      await assertSpecificRoomAvailable(tx, {
        hotelId: r.hotelId,
        roomId,
        roomTypeId: r.roomTypeId,
        checkInDate: r.checkInDate,
        checkOutDate: r.checkOutDate,
        actorUserId: resolvedUserId,
        excludeReservationId: reservationId,
        now,
      });

      const updated = await tx.reservation.update({
        where: { id: reservationId },
        data: { roomId },
      });

      await recordAuditLog({
        userId: resolvedUserId,
        action: AUDIT_ACTIONS.ROOM_ASSIGNED,
        entityType: 'Reservation',
        entityId: reservationId,
        changes: {
          before: { roomId: r.roomId },
          after: { roomId },
        },
        tx,
      });

      return { updated, previousRoomId: r.roomId };
    } catch (err: any) {
      handleReservationDbError(err);
    }
  });

  if (previousRoomId && previousRoomId !== updated.roomId) {
    await emitRoomEffectiveStatusUpdate(previousRoomId, hotelId, userId, reservationId);
  }
  await emitRoomEffectiveStatusUpdate(updated.roomId, hotelId, userId, reservationId);
  return updated;
}
