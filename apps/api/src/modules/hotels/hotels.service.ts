import { formatDateOnly } from '@ehms/utils';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { ErrorCode } from '@ehms/types';
import { recordAuditLog, AUDIT_ACTIONS } from '../../shared/utils/audit';
import { UpdateHotelInput } from './hotels.schema';

function serializeHotel<T extends { goLiveDate: Date | null }>(hotel: T) {
  return {
    ...hotel,
    goLiveDate: hotel.goLiveDate ? formatDateOnly(hotel.goLiveDate) : null,
  };
}

export async function getHotels(hotelId: string) {
  const hotels = await prisma.hotel.findMany({
    where: { id: hotelId },
    orderBy: { createdAt: 'desc' },
  });
  return hotels.map(serializeHotel);
}

export async function getHotelById(id: string, requesterHotelId?: string) {
  if (requesterHotelId && id !== requesterHotelId) {
    throw new AppError('Hotel not found', 404, ErrorCode.NOT_FOUND);
  }
  const hotel = await prisma.hotel.findUnique({
    where: { id },
  });
  if (!hotel) {
    throw new AppError('Hotel not found', 404, ErrorCode.NOT_FOUND);
  }
  return serializeHotel(hotel);
}

export async function updateHotel(
  id: string,
  data: UpdateHotelInput,
  userId: string,
  requesterHotelId?: string
) {
  const existing = await getHotelById(id, requesterHotelId);

  const { goLiveDate, ...rest } = data;
  const prismaData: Record<string, any> = { ...rest };
  if (goLiveDate !== undefined) {
    prismaData.goLiveDate = goLiveDate === null ? null : new Date(`${goLiveDate}T00:00:00.000Z`);
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.hotel.update({
      where: { id },
      data: prismaData,
    });

    await recordAuditLog({
      hotelId: id,
      userId,
      action: AUDIT_ACTIONS.HOTEL_UPDATED,
      entityType: 'Hotel',
      entityId: id,
      changes: {
        before: {
          name: existing.name,
          address: existing.address,
          phone: existing.phone,
          email: existing.email,
          timezone: existing.timezone,
          currency: existing.currency,
          taxInclusivePricing: existing.taxInclusivePricing,
          requireFiscalReceiptBeforeCheckout: existing.requireFiscalReceiptBeforeCheckout,
          cancellationFreeHours: existing.cancellationFreeHours,
          cancellationFeeType: existing.cancellationFeeType,
          cancellationFeeValue: existing.cancellationFeeValue.toString(),
          cancellationFeeTaxable: existing.cancellationFeeTaxable,
          noShowFeeType: existing.noShowFeeType,
          noShowFeeValue: existing.noShowFeeValue.toString(),
          noShowFeeTaxable: existing.noShowFeeTaxable,
          checkInTime: existing.checkInTime,
          checkOutTime: existing.checkOutTime,
          pendingHoldHours: existing.pendingHoldHours,
          goLiveDate: existing.goLiveDate,
        },
        after: data,
      },
      tx,
    });

    return serializeHotel(updated);
  });
}
