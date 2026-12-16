import { Prisma, PrismaClient } from '@prisma/client';
import { ErrorCode } from '@ehms/types';
import { addCalendarDays, eachNightDate, formatDateOnly, todayInHotelTz } from '@ehms/utils';
import { AppError } from './app-error';
import { AUDIT_ACTIONS, recordAuditLog } from './audit';

type DbClient = PrismaClient | Prisma.TransactionClient;

export const OPEN_MAINTENANCE_STATUSES: Array<'REPORTED' | 'IN_PROGRESS'> = [
  'REPORTED',
  'IN_PROGRESS',
];

/**
 * Filter matching reservations that currently hold room inventory:
 * - CONFIRMED or CHECKED_IN reservations
 * - PENDING reservations whose holdExpiresAt is either unset or strictly in the future
 */
export function activeReservationFilter(now: Date = new Date()): Prisma.ReservationWhereInput {
  return {
    OR: [
      { status: { in: ['CONFIRMED', 'CHECKED_IN'] } },
      {
        status: 'PENDING',
        OR: [{ holdExpiresAt: null }, { holdExpiresAt: { gt: now } }],
      },
    ],
  };
}

/**
 * Filter matching reservations that count toward effectiveStatus = RESERVED today
 * (non-expired PENDING holds or CONFIRMED arrivals).
 */
export function activeArrivingHoldFilter(now: Date = new Date()): Prisma.ReservationWhereInput {
  return {
    OR: [
      { status: 'CONFIRMED' },
      {
        status: 'PENDING',
        OR: [{ holdExpiresAt: null }, { holdExpiresAt: { gt: now } }],
      },
    ],
  };
}

/**
 * Sellable rooms: operational (not MAINTENANCE or OUT_OF_SERVICE)
 * and without an open maintenance report (REPORTED or IN_PROGRESS).
 */
export function sellableRoomFilter(): Prisma.RoomWhereInput {
  return {
    status: { notIn: ['MAINTENANCE', 'OUT_OF_SERVICE'] },
    maintenanceReports: {
      none: { status: { in: OPEN_MAINTENANCE_STATUSES } },
    },
  };
}

export async function hasOpenMaintenanceReport(
  db: DbClient,
  roomId: string
): Promise<boolean> {
  const openReport = await db.maintenanceReport.findFirst({
    where: {
      roomId,
      status: { in: OPEN_MAINTENANCE_STATUSES },
    },
    select: { id: true },
  });
  return Boolean(openReport);
}

export interface AffectedReservationSummary {
  id: string;
  confirmationNumber: string;
  status: string;
  checkInDate: string;
  checkOutDate: string;
  guest: {
    id: string;
    firstName: string;
    lastName: string;
    fullName: string;
    phone: string;
    email: string | null;
  } | null;
}

/**
 * Returns active reservations assigned to `roomId` that arrive within the next
 * 14 days (inclusive of today..today+14 in the hotel's timezone), so front-desk
 * staff can reassign guests to other rooms.
 */
export async function getAffectedReservationsForRoom(
  db: DbClient,
  hotelId: string,
  roomId: string,
  now: Date = new Date()
): Promise<AffectedReservationSummary[]> {
  const hotel = await db.hotel.findUnique({
    where: { id: hotelId },
    select: { timezone: true },
  });
  const timezone = hotel?.timezone || 'Africa/Addis_Ababa';
  const todayStr = todayInHotelTz(timezone, now);
  const windowEndStr = addCalendarDays(todayStr, 14);
  const startUtc = new Date(`${todayStr}T00:00:00.000Z`);
  const endUtc = new Date(`${windowEndStr}T00:00:00.000Z`);

  const rows = await db.reservation.findMany({
    where: {
      hotelId,
      roomId,
      ...activeArrivingHoldFilter(now),
      checkInDate: {
        gte: startUtc,
        lte: endUtc,
      },
    },
    orderBy: [{ checkInDate: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      confirmationNumber: true,
      status: true,
      checkInDate: true,
      checkOutDate: true,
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
            },
          },
        },
      },
    },
  });

  return rows.map((r) => {
    const primaryGuest = r.reservationGuests[0]?.guest ?? null;
    return {
      id: r.id,
      confirmationNumber: r.confirmationNumber,
      status: r.status,
      checkInDate: formatDateOnly(r.checkInDate),
      checkOutDate: formatDateOnly(r.checkOutDate),
      guest: primaryGuest
        ? {
            id: primaryGuest.id,
            firstName: primaryGuest.firstName,
            lastName: primaryGuest.lastName,
            fullName: `${primaryGuest.firstName} ${primaryGuest.lastName}`,
            phone: primaryGuest.phone,
            email: primaryGuest.email,
          }
        : null,
    };
  });
}

/**
 * Expires any overlapping PENDING holds on `roomId` whose holdExpiresAt <= now
 * before inserting/updating an overlapping reservation on that room, preventing
 * the PostgreSQL exclusion constraint (which ignores status only, not timestamp)
 * from rejecting bookings after a hold expires prior to the scheduled job run.
 */
export async function expireOverlappingHoldsForRoom(
  tx: Prisma.TransactionClient,
  hotelId: string,
  roomId: string,
  checkInDate: Date,
  checkOutDate: Date,
  actorUserId: string,
  now: Date = new Date()
): Promise<void> {
  const expired = await tx.reservation.findMany({
    where: {
      hotelId,
      roomId,
      status: 'PENDING',
      holdExpiresAt: { not: null, lte: now },
      checkInDate: { lt: checkOutDate },
      checkOutDate: { gt: checkInDate },
    },
    select: {
      id: true,
      hotelId: true,
      createdBy: true,
      holdExpiresAt: true,
    },
  });

  for (const hold of expired) {
    await tx.reservation.update({
      where: { id: hold.id },
      data: {
        status: 'CANCELLED',
        cancelledAt: now,
        cancelReason: 'HOLD_EXPIRED',
      },
    });

    await recordAuditLog({
      hotelId: hold.hotelId,
      userId: actorUserId || hold.createdBy,
      action: AUDIT_ACTIONS.RESERVATION_CANCELLED,
      entityType: 'Reservation',
      entityId: hold.id,
      changes: {
        before: { status: 'PENDING', holdExpiresAt: hold.holdExpiresAt },
        after: { status: 'CANCELLED', cancelledAt: now, cancelReason: 'HOLD_EXPIRED' },
        reason: 'HOLD_EXPIRED',
      },
      tx,
    });
  }
}

/**
 * Serialize room-type-level inventory checks inside a transaction using
 * pg_advisory_xact_lock(hashtext(hotelId || roomTypeId)), then verify
 * per-night active booking counts across [checkIn, checkOut) against
 * sellable room capacity.
 */
export async function assertRoomTypeCapacityPerNight(
  tx: Prisma.TransactionClient,
  params: {
    hotelId: string;
    roomTypeId: string;
    checkInDate: Date;
    checkOutDate: Date;
    now?: Date;
    excludeReservationId?: string;
  }
): Promise<{ sellableCount: number }> {
  const now = params.now ?? new Date();
  const checkInStr = formatDateOnly(params.checkInDate);
  const checkOutStr = formatDateOnly(params.checkOutDate);

  // Acquire transaction-scoped advisory lock per (hotelId, roomTypeId)
  await tx.$executeRawUnsafe(
    'SELECT pg_advisory_xact_lock(hashtext($1 || $2))',
    params.hotelId,
    params.roomTypeId
  );

  const sellableCount = await tx.room.count({
    where: {
      hotelId: params.hotelId,
      roomTypeId: params.roomTypeId,
      ...sellableRoomFilter(),
    },
  });

  if (sellableCount === 0) {
    throw new AppError(
      'No operational rooms available for this room type',
      409,
      ErrorCode.ROOM_UNAVAILABLE,
      {
        fullDate: checkInStr,
        date: checkInStr,
        roomTypeId: params.roomTypeId,
        sellableCount: 0,
        activeCount: 0,
      }
    );
  }

  const activeReservations = await tx.reservation.findMany({
    where: {
      ...(params.excludeReservationId ? { id: { not: params.excludeReservationId } } : {}),
      hotelId: params.hotelId,
      roomTypeId: params.roomTypeId,
      checkInDate: { lt: params.checkOutDate },
      checkOutDate: { gt: params.checkInDate },
      ...activeReservationFilter(now),
    },
    select: {
      checkInDate: true,
      checkOutDate: true,
    },
  });

  const normalized = activeReservations.map((r) => ({
    checkIn: formatDateOnly(r.checkInDate),
    checkOut: formatDateOnly(r.checkOutDate),
  }));

  const requestedNights = eachNightDate(checkInStr, checkOutStr);
  for (const nightDate of requestedNights) {
    let nightCount = 0;
    for (const r of normalized) {
      if (r.checkIn <= nightDate && r.checkOut > nightDate) {
        nightCount += 1;
      }
    }

    if (nightCount >= sellableCount) {
      throw new AppError(
        `No rooms available for the selected room type on ${nightDate}`,
        409,
        ErrorCode.ROOM_UNAVAILABLE,
        {
          fullDate: nightDate,
          date: nightDate,
          roomTypeId: params.roomTypeId,
          sellableCount,
          activeCount: nightCount,
        }
      );
    }
  }

  return { sellableCount };
}
