import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { ErrorCode, RoomStatus } from '@ehms/types';
import {
  addCalendarDays,
  buildPaginationMeta,
  Decimal,
  eachNightDate,
  formatDateOnly,
  generateConfirmationNumber,
  getSkip,
  nightsBetween,
  parsePaginationParams,
  roundMoney,
} from '@ehms/utils';
import { recordAuditLog, AUDIT_ACTIONS } from '../../shared/utils/audit';
import { computeRate, getNightlyRateForDate } from '../rate-plans/rate-plans.service';
import {
  assertAndLogBalanceOverride,
  calculateFolioBalance,
  postRoomNight,
  reverseChargeInTx,
} from '../billing/billing.service';
import { emitReservationCheckedIn, emitReservationCheckedOut } from '../../shared/events/reservation.events';
import { createPostCommitEventDispatcher } from '../../shared/events/room-status.events';
import {
  activeArrivingHoldFilter,
  activeReservationFilter,
  expireOverlappingHoldsForRoom,
  hasOpenMaintenanceReport,
  OPEN_MAINTENANCE_STATUSES,
} from '../../shared/utils/availability';
import {
  attachEffectiveStatus,
  computeEffectiveStatus,
  computeRoomEffectiveStatus,
} from '../../shared/utils/effective-status';
import { getHotelToday } from '../../shared/utils/hotel-date';
import {
  CheckInInput,
  CompanionGuestInput,
  WalkInCheckInInput,
  CheckOutInput,
  ExtendStayInput,
  ShortenStayInput,
  MoveRoomInput,
  UndoCheckInInput,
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

      if (await hasOpenMaintenanceReport(tx, targetRoomId)) {
        throw new AppError(
          `Room ${room.roomNumber} has an open maintenance report and cannot be checked in`,
          409,
          ErrorCode.ROOM_UNAVAILABLE,
          { roomNumber: room.roomNumber, status: room.status, openMaintenanceReport: true }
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
          hotel: { select: { requireFiscalReceiptBeforeCheckout: true } },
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

      if (reservation.hotel?.requireFiscalReceiptBeforeCheckout) {
        const fiscalizedInvoice = await tx.invoice.findFirst({
          where: {
            reservationId,
            type: 'INVOICE',
            fiscalReceiptNumber: { not: null },
          },
          select: { id: true },
        });
        if (!fiscalizedInvoice) {
          throw new AppError(
            'A fiscal receipt number is required on an issued invoice before check-out',
            409,
            ErrorCode.CONFLICT
          );
        }
      }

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

      // 5. Automatically create unassigned HIGH-priority HousekeepingTask (reusing scheduledDate & addisDateStr from hotel-local today)
      const housekeepingTask = await tx.housekeepingTask.create({
        data: {
          roomId: reservation.roomId,
          assignedTo: null,
          taskType: 'CHECKOUT_CLEAN',
          status: 'PENDING',
          priority: 'HIGH',
          scheduledDate,
          notes: `Auto-generated checkout clean for reservation ${reservation.confirmationNumber}`,
        },
      });

      await recordAuditLog({
        hotelId: reservation.hotelId,
        userId,
        action: AUDIT_ACTIONS.HOUSEKEEPING_TASK_CREATED,
        entityType: 'HousekeepingTask',
        entityId: housekeepingTask.id,
        changes: {
          roomId: reservation.roomId,
          assignedTo: null,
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

function summarizeOpenFolios(
  openFolios: Array<{
    charges: Array<{ amount: any }>;
    payments: Array<{ amount: any; status: string }>;
    refunds?: Array<{ amount: any; status?: string }>;
  }>
) {
  let totalCharges = new Decimal(0);
  let totalPayments = new Decimal(0);
  let totalRefunds = new Decimal(0);
  let balance = new Decimal(0);

  for (const folio of openFolios) {
    const res = calculateFolioBalance(folio);
    totalCharges = totalCharges.plus(res.totalCharges);
    totalPayments = totalPayments.plus(res.totalPayments);
    totalRefunds = totalRefunds.plus(res.totalRefunds);
    balance = balance.plus(res.balance);
  }

  return {
    totalCharges: roundMoney(totalCharges),
    depositPaid: roundMoney(totalPayments.minus(totalRefunds)),
    balance: roundMoney(balance),
    openFoliosCount: openFolios.length,
  };
}

const frontDeskReservationSelect = {
  id: true,
  confirmationNumber: true,
  status: true,
  checkInDate: true,
  checkOutDate: true,
  actualCheckIn: true,
  adults: true,
  children: true,
  source: true,
  specialRequests: true,
  totalAmount: true,
  room: {
    select: {
      id: true,
      roomNumber: true,
      status: true,
    },
  },
  roomType: {
    select: {
      id: true,
      name: true,
      baseRate: true,
    },
  },
  reservationGuests: {
    where: { isPrimary: true },
    take: 1,
    select: {
      guest: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          phone: true,
          email: true,
          idType: true,
          idNumber: true,
          nationality: true,
          vipLevel: true,
        },
      },
    },
  },
  folios: {
    where: { status: 'OPEN' as const },
    select: {
      id: true,
      folioNumber: true,
      status: true,
      charges: { select: { amount: true } },
      payments: { select: { amount: true, status: true } },
      refunds: { select: { amount: true, status: true } },
    },
  },
} as const;

export async function getArrivals(
  hotelId: string,
  date?: string,
  rawPage?: unknown,
  rawLimit?: unknown
) {
  const targetDate = date || (await getHotelToday(hotelId)).todayDateStr;
  const { page, limit } = parsePaginationParams(rawPage, rawLimit, 100);
  const skip = getSkip(page, limit);
  const now = new Date();

  const where: Prisma.ReservationWhereInput = {
    hotelId,
    checkInDate: new Date(targetDate),
    ...activeArrivingHoldFilter(now),
  };

  const [rows, total] = await Promise.all([
    prisma.reservation.findMany({
      where,
      select: frontDeskReservationSelect,
      orderBy: [{ checkInDate: 'asc' }, { createdAt: 'asc' }],
      skip,
      take: limit,
    }),
    prisma.reservation.count({ where }),
  ]);

  const assignedRooms = rows
    .map((r) => r.room)
    .filter((r): r is NonNullable<typeof r> => Boolean(r));
  const roomsWithEff = await attachEffectiveStatus(assignedRooms, hotelId);
  const effByRoomId = new Map(roomsWithEff.map((r) => [r.id, r.effectiveStatus]));

  const items = rows.map((r) => {
    const primaryGuest = r.reservationGuests[0]?.guest ?? null;
    const guestName = primaryGuest ? `${primaryGuest.firstName} ${primaryGuest.lastName}` : null;
    const financial = summarizeOpenFolios(r.folios);

    return {
      id: r.id,
      confirmationNumber: r.confirmationNumber,
      status: r.status,
      checkInDate: formatDateOnly(r.checkInDate),
      checkOutDate: formatDateOnly(r.checkOutDate),
      nights: nightsBetween(r.checkInDate, r.checkOutDate),
      guest: primaryGuest
        ? {
            id: primaryGuest.id,
            firstName: primaryGuest.firstName,
            lastName: primaryGuest.lastName,
            fullName: guestName!,
            phone: primaryGuest.phone,
            email: primaryGuest.email,
            idType: primaryGuest.idType,
            idNumber: primaryGuest.idNumber,
            nationality: primaryGuest.nationality,
            vipLevel: primaryGuest.vipLevel,
          }
        : null,
      guestName,
      guestPhone: primaryGuest?.phone ?? null,
      room: r.room
        ? {
            id: r.room.id,
            roomNumber: r.room.roomNumber,
            status: r.room.status,
            effectiveStatus: effByRoomId.get(r.room.id) ?? r.room.status,
          }
        : null,
      roomType: r.roomType
        ? {
            id: r.roomType.id,
            name: r.roomType.name,
            baseRate: roundMoney(new Decimal(r.roomType.baseRate.toString())),
          }
        : null,
      depositPaid: financial.depositPaid,
      balance: financial.balance,
      totalAmount: roundMoney(new Decimal(r.totalAmount.toString())),
    };
  });

  return { items, pagination: buildPaginationMeta(page, limit, total) };
}

export async function getDepartures(
  hotelId: string,
  date?: string,
  rawPage?: unknown,
  rawLimit?: unknown
) {
  const targetDate = date || (await getHotelToday(hotelId)).todayDateStr;
  const { page, limit } = parsePaginationParams(rawPage, rawLimit, 100);
  const skip = getSkip(page, limit);

  const where: Prisma.ReservationWhereInput = {
    hotelId,
    checkOutDate: new Date(targetDate),
    status: 'CHECKED_IN',
  };

  const [rows, total] = await Promise.all([
    prisma.reservation.findMany({
      where,
      select: frontDeskReservationSelect,
      orderBy: [{ checkOutDate: 'asc' }, { actualCheckIn: 'asc' }],
      skip,
      take: limit,
    }),
    prisma.reservation.count({ where }),
  ]);

  const items = rows.map((r) => {
    const primaryGuest = r.reservationGuests[0]?.guest ?? null;
    const guestName = primaryGuest ? `${primaryGuest.firstName} ${primaryGuest.lastName}` : null;
    const financial = summarizeOpenFolios(r.folios);

    return {
      id: r.id,
      confirmationNumber: r.confirmationNumber,
      status: r.status,
      checkInDate: formatDateOnly(r.checkInDate),
      checkOutDate: formatDateOnly(r.checkOutDate),
      departureDate: formatDateOnly(r.checkOutDate),
      nights: nightsBetween(r.checkInDate, r.checkOutDate),
      guest: primaryGuest
        ? {
            id: primaryGuest.id,
            firstName: primaryGuest.firstName,
            lastName: primaryGuest.lastName,
            fullName: guestName!,
            phone: primaryGuest.phone,
            email: primaryGuest.email,
            idType: primaryGuest.idType,
            idNumber: primaryGuest.idNumber,
            nationality: primaryGuest.nationality,
            vipLevel: primaryGuest.vipLevel,
          }
        : null,
      guestName,
      guestPhone: primaryGuest?.phone ?? null,
      room: r.room
        ? {
            id: r.room.id,
            roomNumber: r.room.roomNumber,
            status: r.room.status,
          }
        : null,
      roomType: r.roomType
        ? {
            id: r.roomType.id,
            name: r.roomType.name,
            baseRate: roundMoney(new Decimal(r.roomType.baseRate.toString())),
          }
        : null,
      totalCharges: financial.totalCharges,
      depositPaid: financial.depositPaid,
      balance: financial.balance,
      openFoliosCount: financial.openFoliosCount,
    };
  });

  return { items, pagination: buildPaginationMeta(page, limit, total) };
}

export async function getInHouse(
  hotelId: string,
  rawPage?: unknown,
  rawLimit?: unknown
) {
  const { page, limit } = parsePaginationParams(rawPage, rawLimit, 100);
  const skip = getSkip(page, limit);

  const where: Prisma.ReservationWhereInput = {
    hotelId,
    status: 'CHECKED_IN',
  };

  const [rows, total, openMaintRooms] = await Promise.all([
    prisma.reservation.findMany({
      where,
      select: frontDeskReservationSelect,
      orderBy: [{ checkOutDate: 'asc' }, { actualCheckIn: 'desc' }],
      skip,
      take: limit,
    }),
    prisma.reservation.count({ where }),
    prisma.maintenanceReport.findMany({
      where: {
        room: { hotelId },
        status: { in: OPEN_MAINTENANCE_STATUSES },
      },
      select: { roomId: true },
      distinct: ['roomId'],
    }),
  ]);

  const openMaintRoomIds = new Set(openMaintRooms.map((m) => m.roomId));

  const items = rows.map((r) => {
    const primaryGuest = r.reservationGuests[0]?.guest ?? null;
    const guestName = primaryGuest ? `${primaryGuest.firstName} ${primaryGuest.lastName}` : null;
    const financial = summarizeOpenFolios(r.folios);

    return {
      id: r.id,
      confirmationNumber: r.confirmationNumber,
      status: r.status,
      checkInDate: formatDateOnly(r.checkInDate),
      checkOutDate: formatDateOnly(r.checkOutDate),
      departureDate: formatDateOnly(r.checkOutDate),
      actualCheckIn: r.actualCheckIn,
      nights: nightsBetween(r.checkInDate, r.checkOutDate),
      guest: primaryGuest
        ? {
            id: primaryGuest.id,
            firstName: primaryGuest.firstName,
            lastName: primaryGuest.lastName,
            fullName: guestName!,
            phone: primaryGuest.phone,
            email: primaryGuest.email,
            idType: primaryGuest.idType,
            idNumber: primaryGuest.idNumber,
            nationality: primaryGuest.nationality,
            vipLevel: primaryGuest.vipLevel,
          }
        : null,
      guestName,
      guestPhone: primaryGuest?.phone ?? null,
      room: r.room
        ? {
            id: r.room.id,
            roomNumber: r.room.roomNumber,
            status: r.room.status,
          }
        : null,
      roomType: r.roomType
        ? {
            id: r.roomType.id,
            name: r.roomType.name,
            baseRate: roundMoney(new Decimal(r.roomType.baseRate.toString())),
          }
        : null,
      totalCharges: financial.totalCharges,
      depositPaid: financial.depositPaid,
      balance: financial.balance,
      openFoliosCount: financial.openFoliosCount,
      hasOpenMaintenance: Boolean(r.room && openMaintRoomIds.has(r.room.id)),
    };
  });

  return { items, pagination: buildPaginationMeta(page, limit, total) };
}

export async function getRoomRack(hotelId: string) {
  const { todayUtcDate, todayDateStr } = await getHotelToday(hotelId);
  const now = new Date();

  const [rooms, activeReservations, openMaintRooms, openHkTasks] = await Promise.all([
    prisma.room.findMany({
      where: { hotelId },
      select: {
        id: true,
        roomNumber: true,
        status: true,
        isSmoking: true,
        floorId: true,
        roomTypeId: true,
        floor: { select: { id: true, floorNumber: true, name: true } },
        roomType: { select: { id: true, name: true, baseRate: true, maxOccupancy: true } },
      },
      orderBy: [{ floor: { floorNumber: 'asc' } }, { roomNumber: 'asc' }],
    }),
    prisma.reservation.findMany({
      where: {
        hotelId,
        roomId: { not: null },
        OR: [
          { status: 'CHECKED_IN' },
          {
            ...activeArrivingHoldFilter(now),
            checkInDate: { gte: todayUtcDate },
          },
        ],
      },
      select: {
        id: true,
        roomId: true,
        confirmationNumber: true,
        status: true,
        checkInDate: true,
        checkOutDate: true,
        reservationGuests: {
          where: { isPrimary: true },
          take: 1,
          select: {
            guest: {
              select: { id: true, firstName: true, lastName: true, phone: true },
            },
          },
        },
      },
      orderBy: [{ checkInDate: 'asc' }],
    }),
    prisma.maintenanceReport.findMany({
      where: {
        room: { hotelId },
        status: { in: OPEN_MAINTENANCE_STATUSES },
      },
      select: { roomId: true },
      distinct: ['roomId'],
    }),
    prisma.housekeepingTask.findMany({
      where: {
        room: { hotelId },
        status: { in: ['PENDING', 'IN_PROGRESS'] },
      },
      select: {
        id: true,
        roomId: true,
        status: true,
        taskType: true,
        priority: true,
        scheduledDate: true,
      },
      orderBy: [{ scheduledDate: 'asc' }, { createdAt: 'desc' }],
    }),
  ]);

  const openMaintSet = new Set(openMaintRooms.map((m) => m.roomId));

  const checkedInByRoom = new Map<string, (typeof activeReservations)[number]>();
  const nextArrivalByRoom = new Map<string, (typeof activeReservations)[number]>();
  const arrivingTodayCountByRoom = new Map<string, number>();

  for (const res of activeReservations) {
    const rId = res.roomId;
    if (!rId) continue;

    if (res.status === 'CHECKED_IN') {
      if (!checkedInByRoom.has(rId)) checkedInByRoom.set(rId, res);
    } else {
      if (!nextArrivalByRoom.has(rId)) nextArrivalByRoom.set(rId, res);
      if (formatDateOnly(res.checkInDate) === todayDateStr) {
        arrivingTodayCountByRoom.set(rId, (arrivingTodayCountByRoom.get(rId) ?? 0) + 1);
      }
    }
  }

  const openTaskByRoom = new Map<string, (typeof openHkTasks)[number]>();
  for (const task of openHkTasks) {
    if (!openTaskByRoom.has(task.roomId)) {
      openTaskByRoom.set(task.roomId, task);
    }
  }

  const floorGroupsMap = new Map<
    string,
    {
      floorId: string;
      floorNumber: number;
      floorName: string | null;
      rooms: any[];
    }
  >();

  for (const room of rooms) {
    const floorId = room.floor.id;
    let group = floorGroupsMap.get(floorId);
    if (!group) {
      group = {
        floorId,
        floorNumber: room.floor.floorNumber,
        floorName: room.floor.name,
        rooms: [],
      };
      floorGroupsMap.set(floorId, group);
    }

    const effectiveStatus = computeEffectiveStatus(
      room.status,
      arrivingTodayCountByRoom.get(room.id) ?? 0
    );
    const currentStay = checkedInByRoom.get(room.id) ?? null;
    const currentGuestRow = currentStay?.reservationGuests[0]?.guest ?? null;
    const nextRes = nextArrivalByRoom.get(room.id) ?? null;
    const nextGuestRow = nextRes?.reservationGuests[0]?.guest ?? null;
    const openTask = openTaskByRoom.get(room.id) ?? null;

    group.rooms.push({
      id: room.id,
      roomNumber: room.roomNumber,
      floorId: room.floorId,
      roomTypeId: room.roomTypeId,
      isSmoking: room.isSmoking,
      roomType: {
        id: room.roomType.id,
        name: room.roomType.name,
        baseRate: roundMoney(new Decimal(room.roomType.baseRate.toString())),
        maxOccupancy: room.roomType.maxOccupancy,
      },
      status: room.status,
      effectiveStatus,
      currentGuest: currentGuestRow
        ? {
            id: currentGuestRow.id,
            firstName: currentGuestRow.firstName,
            lastName: currentGuestRow.lastName,
            fullName: `${currentGuestRow.firstName} ${currentGuestRow.lastName}`,
            phone: currentGuestRow.phone,
          }
        : null,
      currentReservationId: currentStay?.id ?? null,
      currentStay: currentStay
        ? {
            reservationId: currentStay.id,
            confirmationNumber: currentStay.confirmationNumber,
            checkInDate: formatDateOnly(currentStay.checkInDate),
            checkOutDate: formatDateOnly(currentStay.checkOutDate),
          }
        : null,
      departureDate: currentStay ? formatDateOnly(currentStay.checkOutDate) : null,
      nextArrival: nextRes
        ? {
            reservationId: nextRes.id,
            confirmationNumber: nextRes.confirmationNumber,
            arrivalDate: formatDateOnly(nextRes.checkInDate),
            status: nextRes.status,
            guestName: nextGuestRow ? `${nextGuestRow.firstName} ${nextGuestRow.lastName}` : null,
          }
        : null,
      hasOpenMaintenance: openMaintSet.has(room.id),
      openHousekeepingTaskStatus: openTask?.status ?? null,
    });
  }

  return Array.from(floorGroupsMap.values());
}

export async function getSummary(hotelId: string) {
  const { todayDateStr, todayUtcDate } = await getHotelToday(hotelId);
  const now = new Date();

  const [
    hotelRecord,
    arrivals,
    departures,
    inHouse,
    rooms,
    arrivingTodayRooms,
    auditLogs,
    oldestPastCheckedIn,
    openMaintReports,
  ] = await Promise.all([
    prisma.hotel.findUnique({
      where: { id: hotelId },
      select: { goLiveDate: true },
    }),
    prisma.reservation.count({
      where: {
        hotelId,
        checkInDate: todayUtcDate,
        ...activeArrivingHoldFilter(now),
      },
    }),
    prisma.reservation.count({
      where: {
        hotelId,
        checkOutDate: todayUtcDate,
        status: 'CHECKED_IN',
      },
    }),
    prisma.reservation.count({
      where: { hotelId, status: 'CHECKED_IN' },
    }),
    prisma.room.findMany({
      where: { hotelId },
      select: { id: true, status: true },
    }),
    prisma.reservation.findMany({
      where: {
        hotelId,
        roomId: { not: null },
        checkInDate: todayUtcDate,
        ...activeArrivingHoldFilter(now),
      },
      select: { roomId: true },
    }),
    prisma.nightAuditLog.findMany({
      where: { hotelId },
      orderBy: { auditDate: 'asc' },
      select: { auditDate: true, status: true },
    }),
    prisma.reservation.findFirst({
      where: {
        hotelId,
        status: 'CHECKED_IN',
        checkInDate: { lt: todayUtcDate },
      },
      orderBy: { checkInDate: 'asc' },
      select: { checkInDate: true },
    }),
    prisma.maintenanceReport.findMany({
      where: {
        room: { hotelId },
        status: { in: OPEN_MAINTENANCE_STATUSES },
      },
      select: {
        id: true,
        roomId: true,
        issueType: true,
        description: true,
        priority: true,
        status: true,
        blocksRoom: true,
        previousRoomStatus: true,
        reportedAt: true,
        room: {
          select: {
            id: true,
            roomNumber: true,
            status: true,
          },
        },
      },
      orderBy: { reportedAt: 'desc' },
    }),
  ]);

  const arrivingRoomSet = new Set(
    arrivingTodayRooms.map((r) => r.roomId).filter((id): id is string => Boolean(id))
  );

  const roomsByEffectiveStatus: Record<RoomStatus, number> = {
    AVAILABLE: 0,
    RESERVED: 0,
    OCCUPIED: 0,
    CLEANING: 0,
    DIRTY: 0,
    MAINTENANCE: 0,
    OUT_OF_SERVICE: 0,
  };

  let roomsToClean = 0;
  for (const room of rooms) {
    const eff = computeEffectiveStatus(room.status, arrivingRoomSet.has(room.id) ? 1 : 0);
    roomsByEffectiveStatus[eff] = (roomsByEffectiveStatus[eff] ?? 0) + 1;
    if (room.status === 'DIRTY' || room.status === 'CLEANING') {
      roomsToClean += 1;
    }
  }

  // Compute oldest unaudited night (< todayDateStr)
  const auditedDates = new Set<string>();
  const incompleteDates: string[] = [];
  let maxAuditedDate: string | null = null;

  for (const log of auditLogs) {
    const dateStr = formatDateOnly(log.auditDate);
    if (log.status === 'COMPLETED') {
      auditedDates.add(dateStr);
      if (!maxAuditedDate || dateStr > maxAuditedDate) {
        maxAuditedDate = dateStr;
      }
    } else if (dateStr < todayDateStr) {
      incompleteDates.push(dateStr);
    }
  }

  const yesterdayStr = addCalendarDays(todayDateStr, -1);
  const candidates: string[] = [];
  if (incompleteDates.length > 0) candidates.push(incompleteDates[0]);
  if (oldestPastCheckedIn) candidates.push(formatDateOnly(oldestPastCheckedIn.checkInDate));
  if (hotelRecord?.goLiveDate) {
    candidates.push(formatDateOnly(hotelRecord.goLiveDate));
  }
  if (maxAuditedDate && maxAuditedDate < yesterdayStr) {
    candidates.push(addCalendarDays(maxAuditedDate, 1));
  }

  let oldestUnauditedNightDate: string | null = null;
  if (candidates.length > 0) {
    candidates.sort();
    let cursor = candidates[0];
    let guard = 0;
    while (cursor <= yesterdayStr && guard < 3660) {
      if (!auditedDates.has(cursor)) {
        oldestUnauditedNightDate = cursor;
        break;
      }
      cursor = addCalendarDays(cursor, 1);
      guard += 1;
    }
  }

  const occupiedMaintRoomIds = Array.from(
    new Set(
      openMaintReports
        .filter((r) => r.room.status === 'OCCUPIED' || !r.blocksRoom)
        .map((r) => r.roomId)
    )
  );

  const inHouseByRoomId = new Map<
    string,
    { reservationId: string; confirmationNumber: string; guestName: string | null }
  >();
  if (occupiedMaintRoomIds.length > 0) {
    const activeInHouseStays = await prisma.reservation.findMany({
      where: {
        hotelId,
        status: 'CHECKED_IN',
        roomId: { in: occupiedMaintRoomIds },
      },
      select: {
        id: true,
        roomId: true,
        confirmationNumber: true,
        reservationGuests: {
          where: { isPrimary: true },
          take: 1,
          select: {
            guest: {
              select: { firstName: true, lastName: true },
            },
          },
        },
      },
    });
    for (const stay of activeInHouseStays) {
      if (!stay.roomId) continue;
      const g = stay.reservationGuests[0]?.guest;
      inHouseByRoomId.set(stay.roomId, {
        reservationId: stay.id,
        confirmationNumber: stay.confirmationNumber,
        guestName: g ? `${g.firstName} ${g.lastName}` : null,
      });
    }
  }

  const openMaintenanceReports = openMaintReports.map((r) => {
    const stay = inHouseByRoomId.get(r.roomId);
    return {
      reportId: r.id,
      roomId: r.roomId,
      roomNumber: r.room.roomNumber,
      roomStatus: r.room.status,
      issueType: r.issueType,
      description: r.description,
      priority: r.priority,
      status: r.status,
      blocksRoom: r.blocksRoom,
      previousRoomStatus: r.previousRoomStatus,
      reportedAt: r.reportedAt,
      reservationId: stay?.reservationId ?? null,
      confirmationNumber: stay?.confirmationNumber ?? null,
      guestName: stay?.guestName ?? null,
    };
  });

  const occupiedMaintenanceAlerts = openMaintenanceReports.filter(
    (r) => r.roomStatus === 'OCCUPIED' || !r.blocksRoom
  );

  return {
    date: todayDateStr,
    arrivals,
    departures,
    inHouse,
    roomsByEffectiveStatus,
    roomsToClean,
    oldestUnauditedNightDate,
    openMaintenanceCount: openMaintenanceReports.length,
    openMaintenanceReports,
    occupiedMaintenanceAlerts,
  };
}

// ─── In-House Stay Modifications & Undo Check-In ─────────────────────────────

const VALID_STORED_ROOM_STATUSES = new Set<RoomStatus>([
  'AVAILABLE',
  'RESERVED',
  'OCCUPIED',
  'CLEANING',
  'DIRTY',
  'MAINTENANCE',
  'OUT_OF_SERVICE',
]);

async function isManagerOrAdminRole(
  tx: Prisma.TransactionClient,
  userId: string,
  userRole?: string
): Promise<{ allowed: boolean; effectiveRole?: string }> {
  const callerUser = await tx.user.findUnique({
    where: { id: userId },
    include: { role: true },
  });
  const effectiveRole = callerUser?.role?.name || userRole;
  const allowedRoles = [ROLES.HOTEL_MANAGER, ROLES.SUPER_ADMIN, 'SUPER_ADMIN'];
  return {
    allowed: Boolean(effectiveRole && allowedRoles.includes(effectiveRole)),
    effectiveRole,
  };
}

function resolveChargeNightDateStr(charge: {
  businessDate: Date | null;
  postingKey: string | null;
}): string | null {
  if (charge.businessDate) {
    return formatDateOnly(charge.businessDate);
  }
  if (charge.postingKey) {
    const match = charge.postingKey.match(/^room:[^:]+:(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
  }
  return null;
}

function mapPostedRoomNights(
  folios: Array<{
    charges: Array<{
      id: string;
      folioId: string;
      chargeType: string;
      description: string;
      quantity: number;
      unitPrice: any;
      amount: any;
      businessDate: Date | null;
      postingKey: string | null;
      reversesChargeId: string | null;
      reversedBy?: { id: string } | null;
    }>;
  }>
) {
  const byNight = new Map<string, { id: string; folioId: string; amount: Decimal }>();
  for (const folio of folios) {
    for (const charge of folio.charges) {
      if (charge.chargeType !== 'ROOM_RATE') continue;
      if (charge.reversesChargeId || charge.reversedBy) continue;
      const nightStr = resolveChargeNightDateStr(charge);
      if (nightStr) {
        byNight.set(nightStr, {
          id: charge.id,
          folioId: charge.folioId,
          amount: new Decimal(charge.amount.toString()),
        });
      }
    }
  }
  return byNight;
}

async function computeProjectedStayTotalDecimal(
  tx: Prisma.TransactionClient,
  params: {
    hotelId: string;
    roomTypeId: string;
    ratePlanId: string | null;
    checkInStr: string;
    checkOutStr: string;
    postedByNight: Map<string, { amount: Decimal }>;
  }
) {
  const nights = eachNightDate(params.checkInStr, params.checkOutStr);
  const cachedRoomType = await tx.roomType.findFirst({
    where: { id: params.roomTypeId, hotelId: params.hotelId },
  });
  let total = new Decimal(0);

  for (const night of nights) {
    const posted = params.postedByNight.get(night);
    if (posted) {
      total = total.plus(posted.amount);
    } else {
      const { rateDecimal } = await getNightlyRateForDate(
        tx,
        {
          hotelId: params.hotelId,
          roomTypeId: params.roomTypeId,
          ratePlanId: params.ratePlanId,
        },
        night,
        cachedRoomType
      );
      total = total.plus(rateDecimal);
    }
  }

  return roundMoney(total);
}

const fullFrontDeskReservationInclude = {
  room: {
    include: { roomType: true },
  },
  roomType: true,
  reservationGuests: { include: { guest: true } },
  folios: true,
} as const;

export async function extendStay(
  reservationId: string,
  input: ExtendStayInput,
  userId: string,
  hotelId: string
) {
  const events = createPostCommitEventDispatcher();
  try {
    const updatedReservation = await prisma.$transaction(async (tx) => {
      const reservation = await tx.reservation.findFirst({
        where: { id: reservationId, hotelId },
        include: { room: true },
      });

      if (!reservation) {
        throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);
      }
      if (reservation.status !== 'CHECKED_IN' || !reservation.roomId || !reservation.room) {
        throw new AppError(
          `Only CHECKED_IN reservations with an assigned room can extend stay (current status: ${reservation.status})`,
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      const currentCheckOutStr = formatDateOnly(reservation.checkOutDate);
      const newCheckOutStr = formatDateOnly(input.newCheckOutDate);
      const newCheckOutUtc = new Date(`${newCheckOutStr}T00:00:00.000Z`);

      if (isNaN(newCheckOutUtc.getTime())) {
        throw new AppError('Invalid new check-out date format', 400, ErrorCode.VALIDATION_ERROR);
      }

      if (newCheckOutStr <= currentCheckOutStr) {
        throw new AppError(
          `New check-out date (${newCheckOutStr}) must be later than the current check-out date (${currentCheckOutStr})`,
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      const now = new Date();
      await expireOverlappingHoldsForRoom(
        tx,
        hotelId,
        reservation.roomId,
        reservation.checkOutDate,
        newCheckOutUtc,
        userId,
        now
      );

      const conflict = await tx.reservation.findFirst({
        where: {
          id: { not: reservation.id },
          roomId: reservation.roomId,
          ...activeReservationFilter(now),
          checkInDate: { lt: newCheckOutUtc },
          checkOutDate: { gt: reservation.checkOutDate },
        },
        orderBy: { checkInDate: 'asc' },
        select: {
          id: true,
          confirmationNumber: true,
          checkInDate: true,
        },
      });

      if (conflict) {
        const conflictingArrivalDate = formatDateOnly(conflict.checkInDate);
        throw new AppError(
          `Room ${reservation.room.roomNumber} is not available for the added nights; next arrival is ${conflictingArrivalDate}`,
          409,
          ErrorCode.ROOM_UNAVAILABLE,
          {
            conflictingArrivalDate,
            conflictingReservationId: conflict.id,
          }
        );
      }

      const addedNights = eachNightDate(currentCheckOutStr, newCheckOutStr);
      const cachedRoomType = await tx.roomType.findFirst({
        where: { id: reservation.roomTypeId, hotelId },
      });
      let addedAmount = new Decimal(0);
      for (const night of addedNights) {
        const { rateDecimal } = await getNightlyRateForDate(
          tx,
          {
            hotelId,
            roomTypeId: reservation.roomTypeId,
            ratePlanId: reservation.ratePlanId,
          },
          night,
          cachedRoomType
        );
        addedAmount = addedAmount.plus(rateDecimal);
      }

      const previousTotalAmount = new Decimal(reservation.totalAmount.toString());
      const newTotalAmount = roundMoney(previousTotalAmount.plus(addedAmount));

      const updated = await tx.reservation.update({
        where: { id: reservation.id },
        data: {
          checkOutDate: newCheckOutUtc,
          totalAmount: newTotalAmount,
        },
        include: fullFrontDeskReservationInclude,
      });

      await recordAuditLog({
        hotelId,
        userId,
        action: AUDIT_ACTIONS.STAY_EXTENDED,
        entityType: 'Reservation',
        entityId: reservation.id,
        changes: {
          before: {
            checkOutDate: currentCheckOutStr,
            totalAmount: roundMoney(previousTotalAmount),
          },
          after: {
            checkOutDate: newCheckOutStr,
            totalAmount: newTotalAmount,
          },
          addedNights: addedNights.length,
        },
        tx,
      });

      events.queueRoomStatusTransition({
        hotelId,
        roomId: reservation.room.id,
        roomNumber: reservation.room.roomNumber,
        previousStatus: reservation.room.status,
        newStatus: reservation.room.status,
        effectiveStatus: computeEffectiveStatus(reservation.room.status, 0),
        updatedBy: userId,
        reservationId: reservation.id,
      });

      return updated;
    });

    events.flush();
    return updatedReservation;
  } catch (err: any) {
    handleDbError(err);
  }
}

export async function shortenStay(
  reservationId: string,
  input: ShortenStayInput,
  userId: string,
  hotelId: string
) {
  const events = createPostCommitEventDispatcher();
  try {
    const updatedReservation = await prisma.$transaction(async (tx) => {
      const reservation = await tx.reservation.findFirst({
        where: { id: reservationId, hotelId },
        include: {
          room: true,
          folios: {
            include: {
              charges: {
                include: { reversedBy: { select: { id: true } } },
              },
            },
          },
        },
      });

      if (!reservation) {
        throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);
      }
      if (reservation.status !== 'CHECKED_IN' || !reservation.roomId || !reservation.room) {
        throw new AppError(
          `Only CHECKED_IN reservations can shorten stay (current status: ${reservation.status})`,
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      const { todayDateStr } = await getHotelToday(hotelId, tx);
      const checkInStr = formatDateOnly(reservation.checkInDate);
      const currentCheckOutStr = formatDateOnly(reservation.checkOutDate);
      const newCheckOutStr = formatDateOnly(input.newCheckOutDate);
      const newCheckOutUtc = new Date(`${newCheckOutStr}T00:00:00.000Z`);

      if (isNaN(newCheckOutUtc.getTime())) {
        throw new AppError('Invalid new check-out date format', 400, ErrorCode.VALIDATION_ERROR);
      }

      if (newCheckOutStr < todayDateStr) {
        throw new AppError(
          `New check-out date (${newCheckOutStr}) cannot be before today (${todayDateStr})`,
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      if (newCheckOutStr <= checkInStr) {
        throw new AppError(
          'New check-out date must be after the check-in date',
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      if (newCheckOutStr >= currentCheckOutStr) {
        throw new AppError(
          `New check-out date (${newCheckOutStr}) must be earlier than the current check-out date (${currentCheckOutStr})`,
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      const postedByNight = mapPostedRoomNights(reservation.folios);
      const postedBeyondNewDate = Array.from(postedByNight.keys())
        .filter((nightStr) => nightStr >= newCheckOutStr)
        .sort();

      if (postedBeyondNewDate.length > 0) {
        throw new AppError(
          'Cannot shorten stay: room charges for nights on or after the new check-out date are already posted, and Phase 6.1 charge reversal rules are not yet implemented.',
          409,
          ErrorCode.CONFLICT,
          { postedNights: postedBeyondNewDate }
        );
      }

      const previousTotalAmount = roundMoney(new Decimal(reservation.totalAmount.toString()));
      const newTotalAmount = await computeProjectedStayTotalDecimal(tx, {
        hotelId,
        roomTypeId: reservation.roomTypeId,
        ratePlanId: reservation.ratePlanId,
        checkInStr,
        checkOutStr: newCheckOutStr,
        postedByNight,
      });

      const updated = await tx.reservation.update({
        where: { id: reservation.id },
        data: {
          checkOutDate: newCheckOutUtc,
          totalAmount: newTotalAmount,
        },
        include: fullFrontDeskReservationInclude,
      });

      await recordAuditLog({
        hotelId,
        userId,
        action: AUDIT_ACTIONS.STAY_SHORTENED,
        entityType: 'Reservation',
        entityId: reservation.id,
        changes: {
          before: {
            checkOutDate: currentCheckOutStr,
            totalAmount: previousTotalAmount,
          },
          after: {
            checkOutDate: newCheckOutStr,
            totalAmount: newTotalAmount,
          },
          reason: input.reason?.trim() || null,
        },
        tx,
      });

      events.queueRoomStatusTransition({
        hotelId,
        roomId: reservation.room.id,
        roomNumber: reservation.room.roomNumber,
        previousStatus: reservation.room.status,
        newStatus: reservation.room.status,
        effectiveStatus: computeEffectiveStatus(reservation.room.status, 0),
        updatedBy: userId,
        reservationId: reservation.id,
      });

      return updated;
    });

    events.flush();
    return updatedReservation;
  } catch (err: any) {
    handleDbError(err);
  }
}

export async function moveRoom(
  reservationId: string,
  input: MoveRoomInput,
  userId: string,
  hotelId: string,
  userRole?: string
) {
  const events = createPostCommitEventDispatcher();
  try {
    const updatedReservation = await prisma.$transaction(async (tx) => {
      const reservation = await tx.reservation.findFirst({
        where: { id: reservationId, hotelId },
        include: {
          room: true,
          roomType: true,
          folios: {
            include: {
              charges: {
                include: { reversedBy: { select: { id: true } } },
              },
            },
          },
        },
      });

      if (!reservation) {
        throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);
      }
      if (reservation.status !== 'CHECKED_IN' || !reservation.roomId || !reservation.room) {
        throw new AppError(
          `Only CHECKED_IN reservations with an assigned room can move rooms (current status: ${reservation.status})`,
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      const fromRoom = reservation.room;
      const moveReason = input.reason?.trim();
      if (!moveReason) {
        throw new AppError('Reason for room move is required', 400, ErrorCode.VALIDATION_ERROR);
      }

      if (input.toRoomId === fromRoom.id) {
        throw new AppError(
          'Target room must be different from the current room',
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      const keepOldRate = Boolean(input.keepOldRate);
      const keepOldRateReason =
        input.keepOldRateReason?.trim() || input.overrideReason?.trim() || '';

      if (keepOldRate) {
        const { allowed } = await isManagerOrAdminRole(tx, userId, userRole);
        if (!allowed) {
          throw new AppError(
            'Only a Hotel Manager or Super Admin can keep the old rate during a room move',
            403,
            ErrorCode.FORBIDDEN
          );
        }
        if (!keepOldRateReason) {
          throw new AppError(
            'A non-empty reason is required when keeping the old rate during a room move',
            400,
            ErrorCode.VALIDATION_ERROR
          );
        }
      }

      const toRoom = await tx.room.findFirst({
        where: { id: input.toRoomId, hotelId },
        include: { roomType: true },
      });
      if (!toRoom) {
        throw new AppError('Target room not found', 404, ErrorCode.NOT_FOUND);
      }

      assertOccupancyWithinLimit(reservation.adults, reservation.children, toRoom.roomType);

      if (toRoom.status !== 'AVAILABLE') {
        throw new AppError(
          `Target room ${toRoom.roomNumber} is currently in ${toRoom.status} status and is not AVAILABLE`,
          409,
          ErrorCode.ROOM_UNAVAILABLE,
          { roomNumber: toRoom.roomNumber, status: toRoom.status }
        );
      }

      if (await hasOpenMaintenanceReport(tx, toRoom.id)) {
        throw new AppError(
          `Target room ${toRoom.roomNumber} has an open maintenance report and is unavailable`,
          409,
          ErrorCode.ROOM_UNAVAILABLE,
          { roomNumber: toRoom.roomNumber, status: toRoom.status }
        );
      }

      const { todayDateStr, todayUtcDate } = await getHotelToday(hotelId, tx);
      const checkInStr = formatDateOnly(reservation.checkInDate);
      const checkOutStr = formatDateOnly(reservation.checkOutDate);
      const remainingStartStr = todayDateStr > checkInStr ? todayDateStr : checkInStr;
      const remainingStartUtc = new Date(`${remainingStartStr}T00:00:00.000Z`);
      const now = new Date();

      await expireOverlappingHoldsForRoom(
        tx,
        hotelId,
        toRoom.id,
        reservation.checkInDate,
        reservation.checkOutDate,
        userId,
        now
      );

      const conflict = await tx.reservation.findFirst({
        where: {
          id: { not: reservation.id },
          roomId: toRoom.id,
          ...activeReservationFilter(now),
          checkInDate: { lt: reservation.checkOutDate },
          checkOutDate: { gt: remainingStartUtc },
        },
        orderBy: { checkInDate: 'asc' },
        select: { id: true, checkInDate: true },
      });

      if (conflict) {
        const conflictingArrivalDate = formatDateOnly(conflict.checkInDate);
        throw new AppError(
          `Target room ${toRoom.roomNumber} is not free for the remaining nights (conflict arriving ${conflictingArrivalDate})`,
          409,
          ErrorCode.ROOM_UNAVAILABLE,
          {
            conflictingArrivalDate,
            conflictingReservationId: conflict.id,
          }
        );
      }

      // 1. Mark old room DIRTY and create CHECKOUT_CLEAN task
      const previousFromStatus = fromRoom.status;
      await tx.room.update({
        where: { id: fromRoom.id },
        data: { status: 'DIRTY' },
      });

      const housekeepingTask = await tx.housekeepingTask.create({
        data: {
          roomId: fromRoom.id,
          assignedTo: null,
          taskType: 'CHECKOUT_CLEAN',
          status: 'PENDING',
          priority: 'HIGH',
          scheduledDate: todayUtcDate,
          notes: `Room move clean (${fromRoom.roomNumber} -> ${toRoom.roomNumber}): ${moveReason}`,
        },
      });

      // 2. Mark new room OCCUPIED
      const previousToStatus = toRoom.status;
      await tx.room.update({
        where: { id: toRoom.id },
        data: { status: 'OCCUPIED' },
      });

      // 3. Recompute reservation rate & update reservation room assignment
      const effectiveRoomTypeId = keepOldRate ? reservation.roomTypeId : toRoom.roomTypeId;
      const effectiveRatePlanId =
        !keepOldRate && toRoom.roomTypeId !== reservation.roomTypeId
          ? null
          : reservation.ratePlanId;

      const postedByNight = mapPostedRoomNights(reservation.folios);
      const previousTotalAmount = roundMoney(new Decimal(reservation.totalAmount.toString()));
      const newTotalAmount = await computeProjectedStayTotalDecimal(tx, {
        hotelId,
        roomTypeId: effectiveRoomTypeId,
        ratePlanId: effectiveRatePlanId,
        checkInStr,
        checkOutStr,
        postedByNight,
      });

      const updated = await tx.reservation.update({
        where: { id: reservation.id },
        data: {
          roomId: toRoom.id,
          roomTypeId: effectiveRoomTypeId,
          ratePlanId: effectiveRatePlanId,
          totalAmount: newTotalAmount,
        },
        include: fullFrontDeskReservationInclude,
      });

      // 4. Audit logs
      await recordAuditLog({
        hotelId,
        userId,
        action: AUDIT_ACTIONS.HOUSEKEEPING_TASK_CREATED,
        entityType: 'HousekeepingTask',
        entityId: housekeepingTask.id,
        changes: {
          roomId: fromRoom.id,
          taskType: 'CHECKOUT_CLEAN',
          priority: 'HIGH',
          scheduledDate: todayDateStr,
          reason: `Room move from ${fromRoom.roomNumber} to ${toRoom.roomNumber}`,
        },
        tx,
      });

      await recordAuditLog({
        hotelId,
        userId,
        action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
        entityType: 'Room',
        entityId: fromRoom.id,
        changes: {
          before: { status: previousFromStatus },
          after: { status: 'DIRTY' },
          reason: `Room move: ${moveReason}`,
        },
        tx,
      });

      await recordAuditLog({
        hotelId,
        userId,
        action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
        entityType: 'Room',
        entityId: toRoom.id,
        changes: {
          before: { status: previousToStatus },
          after: { status: 'OCCUPIED' },
          reason: `Room move: ${moveReason}`,
        },
        tx,
      });

      await recordAuditLog({
        hotelId,
        userId,
        action: AUDIT_ACTIONS.ROOM_MOVED,
        entityType: 'Reservation',
        entityId: reservation.id,
        changes: {
          before: {
            roomId: fromRoom.id,
            roomNumber: fromRoom.roomNumber,
            roomTypeId: reservation.roomTypeId,
            totalAmount: previousTotalAmount,
          },
          after: {
            roomId: toRoom.id,
            roomNumber: toRoom.roomNumber,
            roomTypeId: effectiveRoomTypeId,
            totalAmount: newTotalAmount,
          },
          reason: moveReason,
          keepOldRate,
          ...(keepOldRate ? { keepOldRateReason } : {}),
        },
        tx,
      });

      if (keepOldRate) {
        await recordAuditLog({
          hotelId,
          userId,
          action: AUDIT_ACTIONS.ROOM_MOVE_RATE_OVERRIDE,
          entityType: 'Reservation',
          entityId: reservation.id,
          changes: {
            keptRoomTypeId: reservation.roomTypeId,
            targetRoomTypeId: toRoom.roomTypeId,
            overrideReason: keepOldRateReason,
          },
          tx,
        });
      }

      // 5. Queue room events after commit
      events.queueRoomStatusTransition({
        hotelId,
        roomId: fromRoom.id,
        roomNumber: fromRoom.roomNumber,
        previousStatus: previousFromStatus,
        newStatus: 'DIRTY',
        effectiveStatus: computeEffectiveStatus('DIRTY', 0),
        updatedBy: userId,
        reservationId: null,
      });

      events.queueRoomStatusTransition({
        hotelId,
        roomId: toRoom.id,
        roomNumber: toRoom.roomNumber,
        previousStatus: previousToStatus,
        newStatus: 'OCCUPIED',
        effectiveStatus: computeEffectiveStatus('OCCUPIED', 0),
        updatedBy: userId,
        reservationId: reservation.id,
      });

      return updated;
    });

    events.flush();
    return updatedReservation;
  } catch (err: any) {
    handleDbError(err);
  }
}

export async function undoCheckIn(
  reservationId: string,
  input: UndoCheckInInput,
  userId: string,
  hotelId: string,
  userRole?: string
) {
  const events = createPostCommitEventDispatcher();
  try {
    const updatedReservation = await prisma.$transaction(async (tx) => {
      const { allowed } = await isManagerOrAdminRole(tx, userId, userRole);
      if (!allowed) {
        throw new AppError(
          'Only a Hotel Manager can undo a check-in',
          403,
          ErrorCode.FORBIDDEN
        );
      }

      const reservation = await tx.reservation.findFirst({
        where: { id: reservationId, hotelId },
        include: {
          room: true,
          folios: {
            include: {
              charges: {
                include: { reversedBy: { select: { id: true } } },
              },
              payments: true,
              refunds: true,
              serviceOrders: true,
            },
          },
        },
      });

      if (!reservation) {
        throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);
      }

      if (reservation.status !== 'CHECKED_IN' || !reservation.roomId || !reservation.room) {
        throw new AppError(
          `Only CHECKED_IN reservations can undo check-in (current status: ${reservation.status})`,
          400,
          ErrorCode.VALIDATION_ERROR
        );
      }

      const hasPaymentsOrOrders = reservation.folios.some(
        (f) => f.payments.length > 0 || f.refunds.length > 0 || f.serviceOrders.length > 0
      );
      if (hasPaymentsOrOrders) {
        throw new AppError(
          'Cannot undo check-in: payments or service orders already exist on the reservation folio',
          409,
          ErrorCode.CONFLICT
        );
      }

      const checkInStr = formatDateOnly(reservation.checkInDate);
      const activeCharges = reservation.folios.flatMap((f) =>
        f.charges.filter((c) => !c.reversesChargeId && !c.reversedBy)
      );

      let firstNightCharge: (typeof activeCharges)[number] | null = null;
      for (const charge of activeCharges) {
        if (charge.chargeType === 'ROOM_RATE') {
          const chargeNight = resolveChargeNightDateStr(charge);
          if (chargeNight !== checkInStr) {
            throw new AppError(
              'Cannot undo check-in: charges other than the first room night already exist on the folio',
              409,
              ErrorCode.CONFLICT
            );
          }
          if (firstNightCharge) {
            throw new AppError(
              'Cannot undo check-in: multiple charges exist on the folio',
              409,
              ErrorCode.CONFLICT
            );
          }
          firstNightCharge = charge;
        }
      }

      for (const charge of activeCharges) {
        if (charge === firstNightCharge) continue;
        const isFirstNightTax =
          firstNightCharge !== null &&
          charge.chargeType === 'TAX' &&
          charge.parentChargeId === firstNightCharge.id;
        if (!isFirstNightTax) {
          throw new AppError(
            'Cannot undo check-in: charges other than the first room night already exist on the folio',
            409,
            ErrorCode.CONFLICT
          );
        }
      }

      let reversalChargeId: string | null = null;
      if (firstNightCharge) {
        const reversal = await reverseChargeInTx(
          tx,
          firstNightCharge.folioId,
          firstNightCharge.id,
          'Undo check-in',
          userId,
          hotelId
        );
        reversalChargeId = reversal.id;
      }

      // Restore previous room status from audit history (defaulting to AVAILABLE)
      const roomLogs = await tx.auditLog.findMany({
        where: {
          entityType: 'Room',
          entityId: reservation.roomId,
          action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
      });

      let previousRoomStatus: RoomStatus = 'AVAILABLE';
      for (const log of roomLogs) {
        const changes = log.changes as Record<string, any> | null;
        if (changes?.after?.status === 'OCCUPIED' && changes?.before?.status) {
          const candidate = changes.before.status as RoomStatus;
          if (VALID_STORED_ROOM_STATUSES.has(candidate)) {
            previousRoomStatus = candidate;
            break;
          }
        }
      }

      const currentRoomStatus = reservation.room.status;

      await tx.room.update({
        where: { id: reservation.roomId },
        data: { status: previousRoomStatus },
      });

      const updated = await tx.reservation.update({
        where: { id: reservation.id },
        data: {
          status: 'CONFIRMED',
          actualCheckIn: null,
        },
        include: fullFrontDeskReservationInclude,
      });

      const effectiveStatus = await computeRoomEffectiveStatus(
        reservation.room.id,
        hotelId,
        previousRoomStatus,
        tx
      );

      await recordAuditLog({
        hotelId,
        userId,
        action: AUDIT_ACTIONS.CHECK_IN_UNDONE,
        entityType: 'Reservation',
        entityId: reservation.id,
        changes: {
          before: {
            status: reservation.status,
            actualCheckIn: reservation.actualCheckIn,
            roomId: reservation.roomId,
          },
          after: {
            status: 'CONFIRMED',
            actualCheckIn: null,
            roomId: reservation.roomId,
          },
          restoredRoomStatus: previousRoomStatus,
          reversedChargeId: reversalChargeId,
          reason: input?.reason?.trim() || 'Wrong guest check-in undone',
        },
        tx,
      });

      await recordAuditLog({
        hotelId,
        userId,
        action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
        entityType: 'Room',
        entityId: reservation.roomId,
        changes: {
          before: { status: currentRoomStatus },
          after: { status: previousRoomStatus },
          reason: 'Undo check-in',
        },
        tx,
      });

      events.queueRoomStatusTransition({
        hotelId,
        roomId: reservation.room.id,
        roomNumber: reservation.room.roomNumber,
        previousStatus: currentRoomStatus,
        newStatus: previousRoomStatus,
        effectiveStatus,
        updatedBy: userId,
        reservationId: reservation.id,
      });

      return updated;
    });

    events.flush();
    return updatedReservation;
  } catch (err: any) {
    handleDbError(err);
  }
}
