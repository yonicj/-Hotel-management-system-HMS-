import { prisma } from '../../config/database';
import { Decimal, roundMoney } from '@ehms/utils';
import { getHotelToday } from '../../shared/utils/hotel-date';

export async function getOccupancyReport(hotelId: string, from?: string, to?: string) {
  const totalRooms = await prisma.room.count({ where: { hotelId } });
  const startDate = from ? new Date(from) : new Date('2026-01-01');
  const endDate = to ? new Date(to) : new Date('2026-12-31');
  const audits = await prisma.nightAuditLog.findMany({
    where: { hotelId, auditDate: { gte: startDate, lte: endDate }, status: 'COMPLETED' },
    orderBy: { auditDate: 'asc' },
  });

  return audits.map((a) => ({
    date: a.auditDate,
    roomsOccupied: a.totalRoomsOccupied,
    totalRooms,
    occupancyRate: totalRooms > 0 ? Math.round((a.totalRoomsOccupied / totalRooms) * 100) : 0,
  }));
}

export async function getRevenueReport(hotelId: string, from?: string, to?: string) {
  const startDate = from ? new Date(from) : new Date('2026-01-01');
  const endDate = to ? new Date(to) : new Date('2026-12-31');
  const audits = await prisma.nightAuditLog.findMany({
    where: { hotelId, auditDate: { gte: startDate, lte: endDate }, status: 'COMPLETED' },
    orderBy: { auditDate: 'asc' },
  });

  const totalRevenue = audits.reduce(
    (sum, a) => sum.plus(new Decimal(a.totalRevenue.toString())),
    new Decimal(0)
  );
  return {
    totalRevenue: roundMoney(totalRevenue),
    breakdown: audits.map((a) => ({
      date: a.auditDate,
      revenue: roundMoney(new Decimal(a.totalRevenue.toString())),
    })),
  };
}

export async function getArrivalsDeparturesReport(hotelId: string, date?: string) {
  const targetDate = date || (await getHotelToday(hotelId)).todayDateStr;
  const [arrivals, departures] = await Promise.all([
    prisma.reservation.count({
      where: { hotelId, checkInDate: new Date(targetDate), status: { in: ['CONFIRMED', 'CHECKED_IN'] } },
    }),
    prisma.reservation.count({
      where: { hotelId, checkOutDate: new Date(targetDate), status: { in: ['CHECKED_IN', 'COMPLETED'] } },
    }),
  ]);
  return { date: targetDate, arrivals, departures };
}

export async function getHousekeepingSummary(hotelId: string, date?: string) {
  const targetDate = date || (await getHotelToday(hotelId)).todayDateStr;
  const tasks = await prisma.housekeepingTask.groupBy({
    by: ['status'],
    where: { room: { hotelId }, scheduledDate: new Date(targetDate) },
    _count: { status: true },
  });
  return tasks.map((t) => ({ status: t.status, count: t._count.status }));
}

export async function getGuestLedger(hotelId: string) {
  return prisma.folio.findMany({
    where: { reservation: { hotelId }, status: 'OPEN' },
    include: {
      reservation: {
        include: {
          reservationGuests: { include: { guest: true }, where: { isPrimary: true } },
          room: true,
        },
      },
      charges: true,
      payments: true,
    },
  });
}

export async function getTaxReport(
  hotelId: string,
  from?: string,
  to?: string,
  folioId?: string
) {
  const charges = await prisma.folioCharge.findMany({
    where: {
      folio: {
        reservation: { hotelId },
        ...(folioId ? { id: folioId } : {}),
      },
      ...(from || to
        ? {
            businessDate: {
              ...(from ? { gte: new Date(`${from}T00:00:00.000Z`) } : {}),
              ...(to ? { lte: new Date(`${to}T00:00:00.000Z`) } : {}),
            },
          }
        : {}),
    },
    select: {
      chargeType: true,
      taxCode: true,
      description: true,
      amount: true,
      taxable: true,
    },
  });

  let netAmount = new Decimal(0);
  let lodgingTaxAmount = new Decimal(0);
  let vatAmount = new Decimal(0);
  let otherTaxAmount = new Decimal(0);

  for (const ch of charges) {
    const amt = new Decimal(ch.amount.toString());
    if (ch.chargeType !== 'TAX') {
      netAmount = netAmount.plus(amt);
      continue;
    }

    const code = ch.taxCode || '';
    const desc = (ch.description || '').toLowerCase();
    if (code === 'LODGING_TAX' || desc.includes('lodging')) {
      lodgingTaxAmount = lodgingTaxAmount.plus(amt);
    } else if (code === 'VAT' || desc.includes('vat')) {
      vatAmount = vatAmount.plus(amt);
    } else {
      otherTaxAmount = otherTaxAmount.plus(amt);
    }
  }

  const totalTax = lodgingTaxAmount.plus(vatAmount).plus(otherTaxAmount);
  const totalAmount = netAmount.plus(totalTax);

  return {
    from: from ?? null,
    to: to ?? null,
    folioId: folioId ?? null,
    netAmount: roundMoney(netAmount),
    lodgingTaxAmount: roundMoney(lodgingTaxAmount),
    vatAmount: roundMoney(vatAmount),
    otherTaxAmount: roundMoney(otherTaxAmount),
    totalTax: roundMoney(totalTax),
    totalAmount: roundMoney(totalAmount),
    byTaxCode: {
      LODGING_TAX: roundMoney(lodgingTaxAmount),
      VAT: roundMoney(vatAmount),
      OTHER: roundMoney(otherTaxAmount),
    },
  };
}
