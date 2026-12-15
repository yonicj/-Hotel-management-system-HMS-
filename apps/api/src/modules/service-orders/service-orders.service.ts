import { ErrorCode } from '@ehms/types';
import { addCalendarDays, Decimal, roundMoney, todayInHotelTz } from '@ehms/utils';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { AUDIT_ACTIONS, recordAuditLog } from '../../shared/utils/audit';
import { reverseChargeInTx } from '../billing/billing.service';
import {
  CancelServiceOrderInput,
  CreateServiceOrderInput,
  ListServiceOrdersQuery,
} from './service-orders.schema';

type ServiceChargeType = 'FNB' | 'MINIBAR' | 'LAUNDRY' | 'MISC';

const CATEGORY_TO_CHARGE_TYPE: Record<string, ServiceChargeType> = {
  FNB: 'FNB',
  F_B: 'FNB',
  FOOD: 'FNB',
  FOOD_AND_BEVERAGE: 'FNB',
  ROOM_SERVICE: 'FNB',
  RESTAURANT: 'FNB',
  BEVERAGE: 'FNB',
  MINIBAR: 'MINIBAR',
  MINI_BAR: 'MINIBAR',
  LAUNDRY: 'LAUNDRY',
  DRY_CLEANING: 'LAUNDRY',
  PRESSING: 'LAUNDRY',
  MISC: 'MISC',
  TRANSPORT: 'MISC',
  AIRPORT_PICKUP: 'MISC',
  OTHER: 'MISC',
};

export function resolveChargeTypeFromCategory(category: string): ServiceChargeType {
  const normalized = category.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  return CATEGORY_TO_CHARGE_TYPE[normalized] ?? 'MISC';
}

export async function listServiceOrders(hotelId: string, query: ListServiceOrdersQuery = {}) {
  const targetReservationId = query.reservationId || query.reservation;

  return prisma.serviceOrder.findMany({
    where: {
      reservation: { hotelId },
      ...(targetReservationId ? { reservationId: targetReservationId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.date
        ? {
            OR: [
              {
                folioCharge: {
                  businessDate: new Date(`${query.date}T00:00:00.000Z`),
                },
              },
              {
                AND: [
                  { folioChargeId: null },
                  {
                    orderedAt: {
                      gte: new Date(`${query.date}T00:00:00.000Z`),
                      lt: new Date(`${addCalendarDays(query.date, 1)}T00:00:00.000Z`),
                    },
                  },
                ],
              },
            ],
          }
        : {}),
    },
    include: {
      service: true,
      folioCharge: {
        include: { reversedBy: true },
      },
      reservation: {
        select: {
          id: true,
          confirmationNumber: true,
          status: true,
          roomId: true,
          room: { select: { id: true, roomNumber: true } },
        },
      },
      orderedByUser: {
        select: { id: true, firstName: true, lastName: true, email: true },
      },
    },
    orderBy: { orderedAt: 'desc' },
  });
}

export async function getServiceOrderById(id: string, hotelId: string) {
  const order = await prisma.serviceOrder.findFirst({
    where: { id, reservation: { hotelId } },
    include: {
      service: true,
      folioCharge: {
        include: { reversedBy: true },
      },
      reservation: {
        select: {
          id: true,
          confirmationNumber: true,
          status: true,
          roomId: true,
          room: { select: { id: true, roomNumber: true } },
        },
      },
    },
  });
  if (!order) {
    throw new AppError('Service order not found', 404, ErrorCode.NOT_FOUND);
  }
  return order;
}

export async function createServiceOrder(
  hotelId: string,
  input: CreateServiceOrderInput,
  userId: string
) {
  const notes = input.notes?.trim() || null;

  return prisma.$transaction(async (tx) => {
    const reservation = await tx.reservation.findFirst({
      where: { id: input.reservationId, hotelId },
      include: {
        hotel: { select: { timezone: true } },
        folios: {
          where: { status: 'OPEN' },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!reservation) {
      throw new AppError('Reservation not found', 404, ErrorCode.NOT_FOUND);
    }
    if (reservation.status !== 'CHECKED_IN') {
      throw new AppError(
        `Service orders can only be created for CHECKED_IN reservations (current status: ${reservation.status})`,
        409,
        ErrorCode.CONFLICT
      );
    }

    const openFolio = reservation.folios[0];
    if (!openFolio) {
      throw new AppError(
        'Reservation does not have an open folio for posting service charges',
        409,
        ErrorCode.CONFLICT
      );
    }

    const service = await tx.service.findFirst({
      where: { id: input.serviceId, hotelId },
    });
    if (!service) {
      throw new AppError('Service not found', 404, ErrorCode.NOT_FOUND);
    }
    if (!service.isActive) {
      throw new AppError(
        `Service "${service.name}" is inactive and cannot be ordered`,
        409,
        ErrorCode.CONFLICT
      );
    }

    const unitPriceDecimal = new Decimal(service.unitPrice.toString());
    const unitPrice = roundMoney(unitPriceDecimal);
    const totalAmount = roundMoney(unitPriceDecimal.times(input.quantity));
    const chargeType = resolveChargeTypeFromCategory(service.category);

    const hotelTimezone = reservation.hotel?.timezone || 'Africa/Addis_Ababa';
    const hotelTodayStr = todayInHotelTz(hotelTimezone);
    const businessDate = new Date(`${hotelTodayStr}T00:00:00.000Z`);

    const description = notes ? `${service.name} (${notes})` : service.name;

    const folioCharge = await tx.folioCharge.create({
      data: {
        folioId: openFolio.id,
        chargeType,
        description,
        quantity: input.quantity,
        unitPrice,
        amount: totalAmount,
        businessDate,
        postedBy: userId,
      },
    });

    const serviceOrder = await tx.serviceOrder.create({
      data: {
        reservationId: reservation.id,
        folioId: openFolio.id,
        serviceId: service.id,
        folioChargeId: folioCharge.id,
        quantity: input.quantity,
        unitPrice,
        totalAmount,
        status: 'POSTED',
        notes,
        orderedBy: userId,
      },
      include: {
        service: true,
        folioCharge: true,
      },
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.FOLIO_CHARGE_POSTED,
      entityType: 'FolioCharge',
      entityId: folioCharge.id,
      changes: {
        folioId: openFolio.id,
        reservationId: reservation.id,
        serviceOrderId: serviceOrder.id,
        serviceId: service.id,
        chargeType,
        quantity: input.quantity,
        unitPrice: unitPrice.toString(),
        amount: totalAmount.toString(),
        businessDate: hotelTodayStr,
      },
      tx,
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.SERVICE_ORDER_CREATED,
      entityType: 'ServiceOrder',
      entityId: serviceOrder.id,
      changes: {
        reservationId: reservation.id,
        folioId: openFolio.id,
        folioChargeId: folioCharge.id,
        serviceId: service.id,
        serviceName: service.name,
        category: service.category,
        chargeType,
        quantity: input.quantity,
        unitPrice: unitPrice.toString(),
        totalAmount: totalAmount.toString(),
        status: 'POSTED',
        notes,
      },
      tx,
    });

    return serviceOrder;
  });
}

export async function cancelServiceOrder(
  id: string,
  hotelId: string,
  input: CancelServiceOrderInput,
  userId: string
) {
  const reason = input.reason?.trim();
  if (!reason) {
    throw new AppError('Cancellation reason is required', 400, ErrorCode.VALIDATION_ERROR);
  }

  return prisma.$transaction(async (tx) => {
    const order = await tx.serviceOrder.findFirst({
      where: { id, reservation: { hotelId } },
      include: {
        service: true,
        folioCharge: true,
      },
    });
    if (!order) {
      throw new AppError('Service order not found', 404, ErrorCode.NOT_FOUND);
    }
    if (order.status === 'CANCELLED') {
      throw new AppError('Service order is already cancelled', 409, ErrorCode.CONFLICT);
    }
    if (!order.folioChargeId) {
      throw new AppError(
        'Service order does not have a posted folio charge to reverse',
        409,
        ErrorCode.CONFLICT
      );
    }

    const reversal = await reverseChargeInTx(
      tx,
      order.folioId,
      order.folioChargeId,
      reason,
      userId,
      hotelId
    );

    const updatedOrder = await tx.serviceOrder.update({
      where: { id: order.id },
      data: {
        status: 'CANCELLED',
        cancelReason: reason,
        cancelledAt: new Date(),
      },
      include: {
        service: true,
        folioCharge: {
          include: { reversedBy: true },
        },
      },
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.SERVICE_ORDER_CANCELLED,
      entityType: 'ServiceOrder',
      entityId: order.id,
      changes: {
        before: { status: order.status },
        after: { status: 'CANCELLED' },
        reason,
        folioId: order.folioId,
        folioChargeId: order.folioChargeId,
        reversalChargeId: reversal.id,
      },
      tx,
    });

    return {
      ...updatedOrder,
      reversal,
    };
  });
}
