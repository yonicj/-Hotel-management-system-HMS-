import { Prisma, PrismaClient } from '@prisma/client';
import { RoomStatus } from '@ehms/types';
import { prisma } from '../../config/database';
import { getHotelToday } from './hotel-date';
import { activeArrivingHoldFilter } from './availability';

type DbClient = PrismaClient | Prisma.TransactionClient;

/**
 * Pure effectiveStatus rule:
 * Returns 'RESERVED' when stored status is 'AVAILABLE' and at least one
 * PENDING or CONFIRMED reservation arrives today (hotel-local timezone);
 * otherwise returns the stored status unchanged.
 */
export function computeEffectiveStatus(
  status: RoomStatus,
  arrivingTodayCount: number
): RoomStatus {
  if (status === 'AVAILABLE' && arrivingTodayCount > 0) {
    return 'RESERVED';
  }
  return status;
}

/**
 * Compute effectiveStatus for a single room by ID and hotelId.
 */
export async function computeRoomEffectiveStatus(
  roomId: string,
  hotelId: string,
  status: RoomStatus,
  db: DbClient = prisma
): Promise<RoomStatus> {
  if (status !== 'AVAILABLE') {
    return status;
  }

  const { todayUtcDate } = await getHotelToday(hotelId, db);
  const count = await db.reservation.count({
    where: {
      hotelId,
      roomId,
      checkInDate: todayUtcDate,
      ...activeArrivingHoldFilter(),
    },
  });

  return computeEffectiveStatus(status, count);
}

/**
 * Batch-attach effectiveStatus to a list of rooms belonging to hotelId.
 * Single shared implementation for GET /api/rooms, availability, room-rack, and sockets.
 */
export async function attachEffectiveStatus<T extends { id: string; status: RoomStatus }>(
  rooms: T[],
  hotelId: string,
  db: DbClient = prisma
): Promise<Array<T & { effectiveStatus: RoomStatus }>> {
  if (rooms.length === 0) {
    return [];
  }

  const availableIds = rooms.filter((r) => r.status === 'AVAILABLE').map((r) => r.id);
  const arrivingSet = new Set<string>();

  if (availableIds.length > 0) {
    const { todayUtcDate } = await getHotelToday(hotelId, db);
    const arrivals = await db.reservation.findMany({
      where: {
        hotelId,
        roomId: { in: availableIds },
        checkInDate: todayUtcDate,
        ...activeArrivingHoldFilter(),
      },
      select: { roomId: true },
    });

    for (const a of arrivals) {
      if (a.roomId) arrivingSet.add(a.roomId);
    }
  }

  return rooms.map((room) => ({
    ...room,
    effectiveStatus: computeEffectiveStatus(room.status, arrivingSet.has(room.id) ? 1 : 0),
  }));
}
