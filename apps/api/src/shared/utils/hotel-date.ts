import { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../../config/database';
import { todayInHotelTz } from '@ehms/utils';

type DbClient = PrismaClient | Prisma.TransactionClient;

/**
 * Fetch the hotel's configured IANA timezone (defaulting to Africa/Addis_Ababa)
 * and compute today's hotel-local calendar date as both YYYY-MM-DD and UTC Date (@db.Date).
 */
export async function getHotelToday(
  hotelId: string,
  db: DbClient = prisma
): Promise<{ timezone: string; todayDateStr: string; todayUtcDate: Date }> {
  const hotel = await db.hotel.findUnique({
    where: { id: hotelId },
    select: { timezone: true },
  });
  const timezone = hotel?.timezone || 'Africa/Addis_Ababa';
  const todayDateStr = todayInHotelTz(timezone);
  const todayUtcDate = new Date(`${todayDateStr}T00:00:00.000Z`);
  return { timezone, todayDateStr, todayUtcDate };
}
