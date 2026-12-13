import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { ErrorCode } from '@ehms/types';
import {
  Decimal,
  eachNightDate,
  formatDateOnly,
  generateConfirmationNumber,
  roundMoney,
} from '@ehms/utils';
import { recordAuditLog, AUDIT_ACTIONS } from '../../shared/utils/audit';
import { computeRate } from '../rate-plans/rate-plans.service';
import {
  assertAndLogBalanceOverride,
  calculateFolioBalance,
  postRoomNight,
} from '../billing/billing.service';
import { emitReservationCheckedIn, emitReservationCheckedOut } from '../../shared/events/reservation.events';
import { createPostCommitEventDispatcher } from '../../shared/events/room-status.events';
import {
  activeReservationFilter,
  expireOverlappingHoldsForRoom,
  hasOpenMaintenanceReport,
} from '../../shared/utils/availability';
import {
  attachEffectiveStatus,
  computeEffectiveStatus,
} from '../../shared/utils/effective-status';
import { getHotelToday } from '../../shared/utils/hotel-date';
import {
  CheckInInput,
  CompanionGuestInput,
  WalkInCheckInInput,
  CheckOutInput,
} from './front-desk.schema';
import { ROLES } from '@ehms/config';

function handleDbError(err: any): never {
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

function assertOccupancyWithinLimit(
  adults: number,
  children: number,
  roomType: { name: string; maxOccupancy: number }
): void {
  const totalGuests = adults + children;
  if (totalGuests > roomType.maxOccupancy) {
    throw new AppError(
      `Guest count (${totalGuests}) exceeds ${roomType.name} maximum occupancy of ${roomType.maxOccupancy}`,
      409,
      ErrorCode.VALIDATION_ERROR,
      { adults, children, totalGuests, maxOccupancy: roomType.maxOccupancy }
    );
  }
}

function assertPrimaryGuestVisitorFields(guest: {
  idType?: string | null;
  idNumber?: string | null;
  nationality?: string | null;
}): void {
  const missingFields: string[] = [];
  if (!guest.idType) missingFields.push('idType');
  if (!guest.idNumber || !guest.idNumber.trim()) missingFields.push('idNumber');
  if (!guest.nationality || !guest.nationality.trim()) missingFields.push('nationality');

  if (missingFields.length > 0) {
    throw new AppError(
      `Primary guest is missing required registration fields: ${missingFields.join(', ')}`,
      422,
      ErrorCode.VALIDATION_ERROR,
      { missingFields }
    );
  }
}

async function assertAndLogEarlyCheckInOverride(
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    userRole?: string;
    overrideReason?: string;
    reservationId: string;
    hotelId: string;
    arrivalDate: string;
    hotelToday: string;
  }
): Promise<void> {
  const callerUser = await tx.user.findUnique({
    where: { id: params.userId },
    include: { role: true },
  });
  const effectiveRole = callerUser?.role?.name || params.userRole;
  const allowedRoles = [ROLES.HOTEL_MANAGER, ROLES.SUPER_ADMIN, 'SUPER_ADMIN'];

  if (!effectiveRole || !allowedRoles.includes(effectiveRole)) {
    throw new AppError(
      'Only a Hotel Manager or Super Admin can approve check-in before the scheduled arrival date',
      403,
      ErrorCode.FORBIDDEN
    );
  }

  if (!params.overrideReason || !params.overrideReason.trim()) {
    throw new AppError(
      'A non-empty override reason is required for check-in before the arrival date',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  await recordAuditLog({
    hotelId: params.hotelId,
    userId: params.userId,
    action: AUDIT_ACTIONS.EARLY_CHECK_IN_OVERRIDE,
    entityType: 'Reservation',
    entityId: params.reservationId,
    changes: {
      arrivalDate: params.arrivalDate,
      hotelToday: params.hotelToday,
      overrideReason: params.overrideReason.trim(),
      approvedByRole: effectiveRole,
    },
    tx,
  });
}

async function resolveOrCreateGuest(
  tx: Prisma.TransactionClient,
  guestInput: {
    firstName?: string;
    lastName?: string;
    phone?: string;
    email?: string | null;
    nationality?: string;
    idType?: 'PASSPORT' | 'NATIONAL_ID' | 'DRIVING_LICENSE';
    idNumber?: string;
    address?: string;
    vipLevel?: 'STANDARD' | 'SILVER' | 'GOLD' | 'PLATINUM';
  },
  requireVisitorFields: boolean
) {
  const rawEmail = guestInput.email?.trim() || null;
  if (rawEmail) {
    const existing = await tx.guest.findUnique({ where: { email: rawEmail } });
    if (existing) {
      if (requireVisitorFields) {
        assertPrimaryGuestVisitorFields({
          idType: guestInput.idType ?? existing.idType,
          idNumber: guestInput.idNumber?.trim() || existing.idNumber,
          nationality: guestInput.nationality?.trim() || existing.nationality,
        });
      }
      return existing;
    }
  }

  if (!guestInput.firstName?.trim() || !guestInput.lastName?.trim() || !guestInput.phone?.trim()) {
    throw new AppError(
      'Guest firstName, lastName, and phone are required',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  if (requireVisitorFields) {
    assertPrimaryGuestVisitorFields({
      idType: guestInput.idType ?? null,
      idNumber: guestInput.idNumber ?? null,
      nationality: guestInput.nationality ?? null,
    });
  }

  return tx.guest.create({
    data: {
      firstName: guestInput.firstName.trim(),
      lastName: guestInput.lastName.trim(),
      phone: guestInput.phone.trim(),
      email: rawEmail,
      nationality: guestInput.nationality?.trim() || null,
      idType: guestInput.idType ?? null,
      idNumber: guestInput.idNumber?.trim() || null,
      address: guestInput.address?.trim() || null,
      vipLevel: guestInput.vipLevel || 'STANDARD',
    },
  });
}

async function attachCompanionGuests(
  tx: Prisma.TransactionClient,
  reservationId: string,
  primaryGuestId: string,
  companions?: CompanionGuestInput[],
  companionGuestIds?: string[]
): Promise<void> {
  const entries: CompanionGuestInput[] = [
    ...(companions ?? []),
    ...(companionGuestIds ?? []).map((guestId) => ({ guestId })),
  ];
  if (entries.length === 0) return;

  const existingLinks = await tx.reservationGuest.findMany({
    where: { reservationId },
    select: { guestId: true },
  });
  const linkedGuestIds = new Set<string>([
    primaryGuestId,
    ...existingLinks.map((row) => row.guestId),
  ]);

  for (const entry of entries) {
    let companionGuestId: string;
    if (entry.guestId) {
      const existing = await tx.guest.findUnique({ where: { id: entry.guestId } });
      if (!existing) {
        throw new AppError('Companion guest not found', 404, ErrorCode.NOT_FOUND);
      }
      companionGuestId = existing.id;
    } else {
      const created = await resolveOrCreateGuest(
        tx,
        {
          firstName: entry.firstName!,
          lastName: entry.lastName!,
          phone: entry.phone!,
          email: entry.email,
          nationality: entry.nationality,
          idType: entry.idType,
          idNumber: entry.idNumber,
          address: entry.address,
          vipLevel: entry.vipLevel,
        },
        false
      );
      companionGuestId = created.id;
    }

    if (!linkedGuestIds.has(companionGuestId)) {
      linkedGuestIds.add(companionGuestId);
      await tx.reservationGuest.create({
        data: {
          reservationId,
          guestId: companionGuestId,
          isPrimary: false,
        },
      });
    }
  }
}

export async function checkIn(
  reservationId: string,
  userId: string,
  roomId?: string,
  hotelId?: string,
  userRole?: string,
  input?: CheckInInput
) {
  const events = createPostCommitEventDispatcher();
  try {
    const updatedReservation = await prisma.$transaction(async (tx) => {
      const reservation = await tx.reservation.findUnique({
        where: { id: reservationId },
        include: {
          room: true,
          folios: { where: { status: 'OPEN' } },
          reservationGuests: { include: { guest: true }, where: { isPrimary: true } },
        },
      });

      if (!reservation) {
        throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);
      }

      if (hotelId && reservation.hotelId !== hotelId) {
        throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);
      }

      if (reservation.status !== 'CONFIRMED' && reservation.status !== 'PENDING') {
        throw new AppError(
          `Reservation is in ${reservation.status} status and cannot be checked in`,
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      const { todayDateStr } = await getHotelToday(reservation.hotelId, tx);
      const arrivalStr = formatDateOnly(reservation.checkInDate);
      const departureStr = formatDateOnly(reservation.checkOutDate);

      if (arrivalStr >= departureStr) {
        throw new AppError(
          'Arrival date must be before departure date',
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      if (todayDateStr < arrivalStr) {
        if (!input?.overrideEarlyCheckIn) {
          throw new AppError(
            'Check-in before the arrival date requires a Hotel Manager override with a reason',
            400,
            ErrorCode.VALIDATION_ERROR,
            { arrivalDate: arrivalStr, hotelToday: todayDateStr }
          );
        }

        await assertAndLogEarlyCheckInOverride(tx, {
          userId,
          userRole,
          overrideReason: input.overrideReason,
          reservationId,
          hotelId: reservation.hotelId,
          arrivalDate: arrivalStr,
          hotelToday: todayDateStr,
        });
      }

      const primaryGuest = reservation.reservationGuests?.[0]?.guest;
      if (!primaryGuest) {
        assertPrimaryGuestVisitorFields({});
      } else {
        assertPrimaryGuestVisitorFields(primaryGuest);
      }

      const targetRoomId = roomId || input?.roomId || reservation.roomId;
      if (!targetRoomId) {
        throw new AppError(
          'No room assigned to this reservation. Please select a room before check-in.',
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      const room = await tx.room.findFirst({
        where: { id: targetRoomId, hotelId: reservation.hotelId },
        include: { roomType: true },
      });

      if (!room) {
        throw new AppError('Target room not found', 404, ErrorCode.NOT_FOUND);
      }

      if (room.roomTypeId !== reservation.roomTypeId) {
        throw new AppError(
          `Room ${room.roomNumber} does not match the reservation room type`,
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      assertOccupancyWithinLimit(reservation.adults, reservation.children, room.roomType);

      // SRS Room Status Guard: read stored status strictly (AVAILABLE only; RESERVED is derived).
      if (room.status !== 'AVAILABLE') {
        throw new AppError(
          `Room ${room.roomNumber} is currently in ${room.status} status and cannot be checked in`,
          409,
          ErrorCode.ROOM_UNAVAILABLE,
          { roomNumber: room.roomNumber, status: room.status }
        );
      }

      const previousRoomStatus = room.status;

      // Attach companion guests if provided
      if (primaryGuest) {
        await attachCompanionGuests(
          tx,
          reservationId,
          primaryGuest.id,
          input?.companions,
          input?.companionGuestIds
        );
      }

      // Update room to OCCUPIED
      await tx.room.update({
        where: { id: targetRoomId },
        data: { status: 'OCCUPIED' },
      });

      // Update reservation
      const res = await tx.reservation.update({
        where: { id: reservationId },
        data: {
          status: 'CHECKED_IN',
          roomId: targetRoomId,
          actualCheckIn: new Date(),
        },
        include: {
          room: true,
          roomType: true,
          reservationGuests: { include: { guest: true } },
          folios: true,
        },
      });

      events.defer(() =>
        emitReservationCheckedIn(res.hotelId, {
          reservationId,
          confirmationNumber: res.confirmationNumber,
          roomId: room.id,
          roomNumber: room.roomNumber,
          guestName: primaryGuest
            ? `${primaryGuest.firstName} ${primaryGuest.lastName}`
            : 'Guest',
        })
      );
      events.queueRoomStatusTransition({
        hotelId: res.hotelId,
        roomId: room.id,
        roomNumber: room.roomNumber,
        previousStatus: previousRoomStatus,
        newStatus: 'OCCUPIED',
        effectiveStatus: computeEffectiveStatus('OCCUPIED', 0),
        updatedBy: userId,
        reservationId,
      });

      // Ensure an OPEN folio exists and post Night 1 room charge immediately
      let primaryFolio = reservation.folios?.[0];
      if (!primaryFolio) {
        primaryFolio = await tx.folio.create({
          data: {
            reservationId: reservation.id,
            folioNumber: `FOL-${reservation.confirmationNumber}`,
            status: 'OPEN',
          },
        });
      }

      await postRoomNight(
        tx,
        reservation,
        primaryFolio,
        arrivalStr,
        userId
      );

      await recordAuditLog({
        userId,
        action: AUDIT_ACTIONS.CHECK_IN,
        entityType: 'Reservation',
        entityId: reservationId,
        changes: {
          before: { status: reservation.status, roomId: reservation.roomId, actualCheckIn: null },
          after: { status: 'CHECKED_IN', roomId: targetRoomId, actualCheckIn: res.actualCheckIn },
        },
        tx,
      });

      await recordAuditLog({
        userId,
        action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
        entityType: 'Room',
        entityId: targetRoomId,
        changes: {
          before: { status: previousRoomStatus },
          after: { status: 'OCCUPIED' },
          reason: 'Guest check-in',
        },
        tx,
      });

      return res;
    });

    // Emit live events strictly after the transaction commits
    events.flush();

    return updatedReservation;
  } catch (err: any) {
    handleDbError(err);
  }
}

export async function walkInCheckIn(
  input: WalkInCheckInInput,
  userId: string,
  hotelId: string
) {
  const events = createPostCommitEventDispatcher();
  try {
    const fullReservation = await prisma.$transaction(async (tx) => {
      // 1. Resolve or create primary guest & validate visitor register fields
      let resolvedGuest: {
        id: string;
        firstName: string;
        lastName: string;
      } | null = null;

      if (input.guestId) {
        const existing = await tx.guest.findUnique({ where: { id: input.guestId } });
        if (!existing) {
          throw new AppError('Guest not found', 404, ErrorCode.NOT_FOUND);
        }
        assertPrimaryGuestVisitorFields(existing);
        resolvedGuest = existing;
      } else if (input.guest) {
        resolvedGuest = await resolveOrCreateGuest(tx, input.guest, true);
      }

      if (!resolvedGuest) {
        throw new AppError(
          'Guest information is required for walk-in check-in',
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      // 2. Validate dates using hotel-local timezone (arrival today < departureDate)
      const { timezone, todayDateStr, todayUtcDate } = await getHotelToday(hotelId, tx);
      const checkIn = todayUtcDate;
      const checkOut = new Date(input.checkOutDate);

      if (isNaN(checkOut.getTime())) {
        throw new AppError('Invalid check-out date format', 400, ErrorCode.VALIDATION_ERROR);
      }

      if (checkOut <= checkIn) {
        throw new AppError('Check-out date must be after check-in date', 400, ErrorCode.VALIDATION_ERROR);
      }

      // 3. Verify Room, Occupancy Limit & Status Guards
      const room = await tx.room.findFirst({
        where: { id: input.roomId, hotelId },
        include: { roomType: true },
      });

      if (!room) {
        throw new AppError('Room not found', 404, ErrorCode.NOT_FOUND);
      }

      if (room.roomTypeId !== input.roomTypeId) {
        throw new AppError(
          'The selected room does not match the requested room type',
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      const adults = input.adults ?? 1;
      const children = input.children ?? 0;
      assertOccupancyWithinLimit(adults, children, room.roomType);

      // Walk-in check-in requires stored room status AVAILABLE only
      if (room.status !== 'AVAILABLE') {
        throw new AppError(
          `Room ${room.roomNumber} is currently in ${room.status} status and cannot be checked in for walk-in`,
          409,
          ErrorCode.ROOM_UNAVAILABLE,
          { roomNumber: room.roomNumber, status: room.status }
        );
      }

      const now = new Date();
      const previousRoomStatus = room.status;

      if (await hasOpenMaintenanceReport(tx, input.roomId)) {
        throw new AppError(
          `Room ${room.roomNumber} has an open maintenance report and cannot be checked in for walk-in`,
          409,
          ErrorCode.ROOM_UNAVAILABLE,
          { roomNumber: room.roomNumber, status: room.status }
        );
      }

      // Check overlapping active reservations (ignoring expired PENDING holds)
      const overlapping = await tx.reservation.findFirst({
        where: {
          roomId: input.roomId,
          ...activeReservationFilter(now),
          checkInDate: { lt: checkOut },
          checkOutDate: { gt: checkIn },
        },
      });

      if (overlapping) {
        throw new AppError(
          'Room is already reserved or occupied for the selected dates',
          409,
          ErrorCode.ROOM_UNAVAILABLE
        );
      }

      await expireOverlappingHoldsForRoom(
        tx,
        hotelId,
        input.roomId,
        checkIn,
        checkOut,
        userId,
        now
      );

      // 4. Rate calculation
      const checkInStr = todayDateStr;
      const checkOutStr = input.checkOutDate;
      const { nights, totalAmount, ratePlan } = await computeRate(
        input.roomTypeId,
        checkInStr,
        checkOutStr,
        tx
      );
      const totalAmountDecimal = roundMoney(new Decimal(totalAmount));

      // 5. Create reservation
      const confirmationNumber = generateConfirmationNumber(timezone);
      const reservation = await tx.reservation.create({
        data: {
          confirmationNumber,
          hotelId,
          roomTypeId: input.roomTypeId,
          roomId: input.roomId,
          ratePlanId: input.ratePlanId || ratePlan?.id || null,
          checkInDate: checkIn,
          checkOutDate: checkOut,
          actualCheckIn: new Date(),
          adults,
          children,
          source: 'WALK_IN',
          specialRequests: input.specialRequests?.trim() || null,
          totalAmount: totalAmountDecimal,
          createdBy: userId,
          status: 'CHECKED_IN',
        },
      });

      // 6. Link primary guest & optional companions
      await tx.reservationGuest.create({
        data: {
          reservationId: reservation.id,
          guestId: resolvedGuest.id,
          isPrimary: true,
        },
      });

      await attachCompanionGuests(
        tx,
        reservation.id,
        resolvedGuest.id,
        input.companions,
        input.companionGuestIds
      );

      // 7. Open initial folio and post Night 1 room charge immediately
      const folio = await tx.folio.create({
        data: {
          reservationId: reservation.id,
          folioNumber: `FOL-${confirmationNumber}`,
          status: 'OPEN',
        },
      });

      await postRoomNight(tx, reservation, folio, todayDateStr, userId);

      // 8. Mark room OCCUPIED and queue post-commit notifications
      await tx.room.update({
        where: { id: input.roomId },
        data: { status: 'OCCUPIED' },
      });

      events.defer(() =>
        emitReservationCheckedIn(hotelId, {
          reservationId: reservation.id,
          confirmationNumber,
          roomId: room.id,
          roomNumber: room.roomNumber,
          guestName: `${resolvedGuest!.firstName} ${resolvedGuest!.lastName}`,
        })
      );
      events.queueRoomStatusTransition({
        hotelId,
        roomId: room.id,
        roomNumber: room.roomNumber,
        previousStatus: previousRoomStatus,
        newStatus: 'OCCUPIED',
        effectiveStatus: computeEffectiveStatus('OCCUPIED', 0),
        updatedBy: userId,
        reservationId: reservation.id,
      });

      // 9. Record Audit Logs
      await recordAuditLog({
        userId,
        action: AUDIT_ACTIONS.WALK_IN_CHECK_IN || 'WALK_IN_CHECK_IN',
        entityType: 'Reservation',
        entityId: reservation.id,
        changes: {
          source: 'WALK_IN',
          status: 'CHECKED_IN',
          confirmationNumber,
          roomId: input.roomId,
          guestId: resolvedGuest.id,
          folioId: folio.id,
          totalAmount: totalAmountDecimal,
          nights,
        },
        tx,
      });

      await recordAuditLog({
        userId,
        action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
        entityType: 'Room',
        entityId: input.roomId,
        changes: {
          before: { status: previousRoomStatus },
          after: { status: 'OCCUPIED' },
          reason: 'Walk-in check-in',
        },
        tx,
      });

      const full = await tx.reservation.findUnique({
        where: { id: reservation.id },
        include: {
          room: true,
          roomType: true,
          reservationGuests: { include: { guest: true } },
          folios: true,
        },
      });

      return full!;
    });

    // Emit live events strictly after the transaction commits
    events.flush();

    return fullReservation;
  } catch (err: any) {
    handleDbError(err);
  }
}

export async function checkOut(
  reservationId: string,
  userId: string,
  hotelId?: string,
  userRole?: string,
  input?: CheckOutInput
) {
  try {
    // Phase A: Validate check-out eligibility and commit idempotent catch-up room nights
    // so stayed nights remain posted on the folio if balance validation returns 409 BALANCE_DUE.
    await prisma.$transaction(async (tx) => {
      const reservation = await tx.reservation.findUnique({
        where: { id: reservationId },
        include: {
          folios: { where: { status: 'OPEN' } },
        },
      });

      if (!reservation) {
        throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);
      }

      if (hotelId && reservation.hotelId !== hotelId) {
        throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);
      }

      if (reservation.status !== 'CHECKED_IN') {
        throw new AppError(
          `Reservation status is ${reservation.status}; only CHECKED_IN reservations can be checked out`,
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      if (!reservation.roomId) {
        throw new AppError('Reservation has no room assigned', 400, ErrorCode.VALIDATION_ERROR);
      }

      const { todayDateStr } = await getHotelToday(reservation.hotelId, tx);
      const checkInStr = formatDateOnly(reservation.checkInDate);
      const scheduledCheckOutStr = formatDateOnly(reservation.checkOutDate);
      const effectiveDepartureStr =
        todayDateStr < scheduledCheckOutStr ? todayDateStr : scheduledCheckOutStr;

      const nightsToEnsure = eachNightDate(checkInStr, effectiveDepartureStr);
      if (nightsToEnsure.length > 0) {
        let targetFolio = reservation.folios[0];
        if (!targetFolio) {
          targetFolio = await tx.folio.create({
            data: {
              reservationId: reservation.id,
              folioNumber: `FOL-${reservation.confirmationNumber}`,
              status: 'OPEN',
            },
          });
        }

        for (const nightDate of nightsToEnsure) {
          await postRoomNight(tx, reservation, targetFolio, nightDate, userId);
        }
      }
    });

    // Phase B: Validate zero balance across ALL open folios and finalize check-out atomically
    const events = createPostCommitEventDispatcher();
    const updatedReservation = await prisma.$transaction(async (tx) => {
      const reservation = await tx.reservation.findUnique({
        where: { id: reservationId },
        include: {
          room: true,
        },
      });

      if (!reservation || (hotelId && reservation.hotelId !== hotelId)) {
        throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);
      }

      if (reservation.status !== 'CHECKED_IN') {
        throw new AppError(
          `Reservation status is ${reservation.status}; only CHECKED_IN reservations can be checked out`,
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      if (!reservation.roomId) {
        throw new AppError('Reservation has no room assigned', 400, ErrorCode.VALIDATION_ERROR);
      }

      const { todayDateStr, todayUtcDate: scheduledDate } = await getHotelToday(
        reservation.hotelId,
        tx
      );

      // Re-load ALL open folios and calculate balance using Decimal arithmetic:
      // balance = sum(charges) - sum(COMPLETED payments) + sum(refunds)
      const openFolios = await tx.folio.findMany({
        where: { reservationId, status: 'OPEN' },
        include: {
          charges: true,
          payments: true,
          refunds: true,
        },
      });

      let totalBalance = new Decimal(0);
      for (const folio of openFolios) {
        const { balance } = calculateFolioBalance(folio);
        totalBalance = totalBalance.plus(balance);
      }

      // Block on non-zero balance (positive unpaid due OR negative refundable credit) + Audited Manager Override
      if (!totalBalance.isZero()) {
        if (!input?.overrideBalance) {
          const message = totalBalance.greaterThan(0)
            ? `Outstanding balance of ${totalBalance.toFixed(2)} ETB across open folios. Settle balance or obtain manager override.`
            : `Negative balance (credit/overpayment) of ${totalBalance.toFixed(2)} ETB across open folios. Record a refund or obtain manager override.`;
          throw new AppError(message, 409, ErrorCode.BALANCE_DUE, {
            balance: roundMoney(totalBalance),
          });
        }

        await assertAndLogBalanceOverride(tx, {
          userId,
          userRole,
          overrideReason: input.overrideReason,
          entityType: 'Reservation',
          entityId: reservationId,
          balance: totalBalance,
          hotelId: reservation.hotelId,
          action: AUDIT_ACTIONS.CHECKOUT_BALANCE_OVERRIDE,
        });
      }

      const addisDateStr = todayDateStr;

      // 4. Finalize check-out: Close ALL open folios
      if (openFolios.length > 0) {
        await tx.folio.updateMany({
          where: { id: { in: openFolios.map((f) => f.id) } },
          data: { status: 'CLOSED' },
        });

        for (const folio of openFolios) {
          await recordAuditLog({
            userId,
            action: AUDIT_ACTIONS.FOLIO_CLOSED,
            entityType: 'Folio',
            entityId: folio.id,
            changes: {
              before: { status: folio.status },
              after: { status: 'CLOSED' },
              reason: 'Check-out folio closure',
            },
            tx,
          });
        }
      }

      // Update reservation to COMPLETED
      const res = await tx.reservation.update({
        where: { id: reservationId },
        data: {
          status: 'COMPLETED',
          actualCheckOut: new Date(),
        },
        include: {
          room: true,
          roomType: true,
          reservationGuests: { include: { guest: true } },
          folios: true,
        },
      });

      // Update room to DIRTY
      await tx.room.update({
        where: { id: reservation.roomId },
        data: { status: 'DIRTY' },
      });

      const previousRoomStatus = reservation.room?.status ?? 'OCCUPIED';
      const roomNumber = reservation.room?.roomNumber ?? '';
      const targetRoomId = reservation.roomId;

      events.defer(() =>
        emitReservationCheckedOut(res.hotelId, {
          reservationId,
          confirmationNumber: res.confirmationNumber,
          roomId: targetRoomId,
          roomNumber,
        })
      );
      events.queueRoomStatusTransition({
        hotelId: res.hotelId,
        roomId: targetRoomId,
        roomNumber,
        previousStatus: previousRoomStatus,
        newStatus: 'DIRTY',
        effectiveStatus: computeEffectiveStatus('DIRTY', 0),
        updatedBy: userId,
        reservationId,
      });

      // 5. Automatically create HousekeepingTask (reusing scheduledDate & addisDateStr from hotel-local today)
      const housekeeper = await tx.user.findFirst({
        where: {
          hotelId: reservation.hotelId,
          role: { name: ROLES.HOUSEKEEPER },
          isActive: true,
        },
        select: { id: true },
      });
      const assignedTo = housekeeper?.id ?? null;

      const housekeepingTask = await tx.housekeepingTask.create({
        data: {
          roomId: reservation.roomId,
          assignedTo,
          taskType: 'CHECKOUT_CLEAN',
          status: 'PENDING',
          priority: 'HIGH',
          scheduledDate,
          notes: `Auto-generated checkout clean for reservation ${reservation.confirmationNumber}`,
        },
      });

      await recordAuditLog({
        userId,
        action: AUDIT_ACTIONS.HOUSEKEEPING_TASK_CREATED,
        entityType: 'HousekeepingTask',
        entityId: housekeepingTask.id,
        changes: {
          roomId: reservation.roomId,
          taskType: 'CHECKOUT_CLEAN',
          priority: 'HIGH',
          scheduledDate: addisDateStr,
          autoGenerated: true,
        },
        tx,
      });

      // Check-out and Room Status audit logs
      await recordAuditLog({
        userId,
        action: AUDIT_ACTIONS.CHECK_OUT,
        entityType: 'Reservation',
        entityId: reservationId,
        changes: {
          before: { status: reservation.status, actualCheckOut: null },
          after: { status: 'COMPLETED', actualCheckOut: res.actualCheckOut },
          unpaidBalanceOverridden: input?.overrideBalance ? roundMoney(totalBalance) : undefined,
        },
        tx,
      });

      await recordAuditLog({
        userId,
        action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
        entityType: 'Room',
        entityId: reservation.roomId,
        changes: {
          before: { status: previousRoomStatus },
          after: { status: 'DIRTY' },
          reason: 'Guest check-out',
        },
        tx,
      });

      return res;
    });

    // 6. Emit live events strictly after transaction commit
    events.flush();

    return updatedReservation;
  } catch (err: any) {
    handleDbError(err);
  }
}

export async function getArrivals(hotelId: string, date?: string) {
  const targetDate = date || (await getHotelToday(hotelId)).todayDateStr;
  return prisma.reservation.findMany({
    where: { hotelId, checkInDate: new Date(targetDate), status: { in: ['CONFIRMED', 'PENDING'] } },
    include: {
      room: true,
      roomType: true,
      reservationGuests: { include: { guest: true }, where: { isPrimary: true } },
    },
    orderBy: { checkInDate: 'asc' },
  });
}

export async function getDepartures(hotelId: string, date?: string) {
  const targetDate = date || (await getHotelToday(hotelId)).todayDateStr;
  return prisma.reservation.findMany({
    where: { hotelId, checkOutDate: new Date(targetDate), status: 'CHECKED_IN' },
    include: {
      room: true,
      roomType: true,
      reservationGuests: { include: { guest: true }, where: { isPrimary: true } },
    },
    orderBy: { checkOutDate: 'asc' },
  });
}

export async function getInHouse(hotelId: string) {
  return prisma.reservation.findMany({
    where: { hotelId, status: 'CHECKED_IN' },
    include: {
      room: true,
      roomType: true,
      reservationGuests: { include: { guest: true }, where: { isPrimary: true } },
    },
  });
}

export async function getRoomRack(hotelId: string) {
  const rooms = await prisma.room.findMany({
    where: { hotelId },
    include: {
      roomType: true,
      floor: true,
      reservations: {
        where: { status: { in: ['CONFIRMED', 'CHECKED_IN', 'PENDING'] } },
        include: {
          reservationGuests: { include: { guest: true }, where: { isPrimary: true } },
        },
        take: 1,
      },
    },
    orderBy: [{ floor: { floorNumber: 'asc' } }, { roomNumber: 'asc' }],
  });
  return attachEffectiveStatus(rooms, hotelId);
}
