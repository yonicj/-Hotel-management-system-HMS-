import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { ErrorCode } from '@ehms/types';
import { recordAuditLog, AUDIT_ACTIONS } from '../../shared/utils/audit';
import { UpdateHotelInput } from './hotels.schema';

export async function getHotels(hotelId: string) {
  return prisma.hotel.findMany({
    where: { id: hotelId },
    orderBy: { createdAt: 'desc' },
  });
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
  return hotel;
}

export async function updateHotel(
  id: string,
  data: UpdateHotelInput,
  userId: string,
  requesterHotelId?: string
) {
  const existing = await getHotelById(id, requesterHotelId);

  return prisma.$transaction(async (tx) => {
    const updated = await tx.hotel.update({
      where: { id },
      data,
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
        },
        after: data,
      },
      tx,
    });

    return updated;
  });
}
