import { Prisma } from '@prisma/client';
import { ROLES } from '@ehms/config';
import { ErrorCode } from '@ehms/types';
import { Decimal, roundMoney } from '@ehms/utils';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { AUDIT_ACTIONS, recordAuditLog } from '../../shared/utils/audit';
import { CloseShiftInput, ListShiftsQuery, OpenShiftInput } from './cashier-shifts.schema';

async function computeShiftCashSummary(
  tx: Prisma.TransactionClient | typeof prisma,
  shift: { id: string; openingFloat: Decimal.Value }
) {
  const [cashPayments, cashRefunds] = await Promise.all([
    tx.payment.findMany({
      where: { cashierShiftId: shift.id, method: 'CASH', status: 'COMPLETED' },
      select: { amount: true },
    }),
    tx.refund.findMany({
      where: { cashierShiftId: shift.id, method: 'CASH', status: { not: 'FAILED' } },
      select: { amount: true },
    }),
  ]);

  const cashPaymentsTotal = cashPayments.reduce(
    (sum, p) => sum.plus(new Decimal(p.amount.toString())),
    new Decimal(0)
  );
  const cashRefundsTotal = cashRefunds.reduce(
    (sum, r) => sum.plus(new Decimal(r.amount.toString())),
    new Decimal(0)
  );
  const openingFloat = new Decimal(shift.openingFloat.toString());
  const expectedCash = openingFloat.plus(cashPaymentsTotal).minus(cashRefundsTotal);

  return {
    openingFloat,
    cashPaymentsTotal,
    cashRefundsTotal,
    expectedCash,
  };
}

export async function getOpenShiftInTx(
  tx: Prisma.TransactionClient,
  hotelId: string,
  userId: string
) {
  return tx.cashierShift.findFirst({
    where: { hotelId, userId, status: 'OPEN' },
  });
}

export async function openShift(hotelId: string, userId: string, input: OpenShiftInput) {
  const openingFloat = roundMoney(new Decimal(input.openingFloat));

  return prisma.$transaction(async (tx) => {
    const existingOpen = await tx.cashierShift.findFirst({
      where: { hotelId, userId, status: 'OPEN' },
      select: { id: true },
    });
    if (existingOpen) {
      throw new AppError(
        'You already have an open cashier shift. Close the current shift before opening a new one.',
        409,
        ErrorCode.CONFLICT
      );
    }

    const shift = await tx.cashierShift.create({
      data: {
        hotelId,
        userId,
        openingFloat,
        status: 'OPEN',
        notes: input.notes?.trim() || null,
      },
      include: {
        user: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.CASHIER_SHIFT_OPENED,
      entityType: 'CashierShift',
      entityId: shift.id,
      changes: {
        openingFloat: openingFloat.toString(),
        status: 'OPEN',
      },
      tx,
    });

    return shift;
  });
}

export async function getCurrentShift(hotelId: string, userId: string) {
  const shift = await prisma.cashierShift.findFirst({
    where: { hotelId, userId, status: 'OPEN' },
    include: {
      user: { select: { id: true, firstName: true, lastName: true, email: true } },
    },
  });
  if (!shift) return null;

  const summary = await computeShiftCashSummary(prisma, shift);
  return {
    ...shift,
    cashPaymentsTotal: roundMoney(summary.cashPaymentsTotal),
    cashRefundsTotal: roundMoney(summary.cashRefundsTotal),
    expectedCash: roundMoney(summary.expectedCash),
  };
}

export async function closeShift(
  shiftId: string,
  hotelId: string,
  userId: string,
  userRole: string,
  input: CloseShiftInput
) {
  return prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRawUnsafe<Array<{
      id: string;
      hotel_id: string;
      user_id: string;
      opening_float: string;
      status: string;
      notes: string | null;
    }>>(
      `SELECT "id", "hotel_id", "user_id", "opening_float"::text, "status"::text, "notes"
       FROM "cashier_shifts"
       WHERE "id" = $1 AND "hotel_id" = $2
       FOR UPDATE`,
      shiftId,
      hotelId
    );

    if (!lockedRows.length) {
      throw new AppError('Cashier shift not found', 404, ErrorCode.NOT_FOUND);
    }

    const row = lockedRows[0];
    const isManager =
      userRole === ROLES.HOTEL_MANAGER ||
      userRole === ROLES.SUPER_ADMIN ||
      userRole === 'SUPER_ADMIN';

    if (row.user_id !== userId && !isManager) {
      throw new AppError(
        'Only the shift cashier or a Hotel Manager can close this shift',
        403,
        ErrorCode.FORBIDDEN
      );
    }

    if (row.status === 'CLOSED') {
      throw new AppError(
        'Cashier shift is already closed and is immutable',
        409,
        ErrorCode.CONFLICT
      );
    }

    const summary = await computeShiftCashSummary(tx, {
      id: row.id,
      openingFloat: row.opening_float,
    });

    const actualDecimal = new Decimal(input.actualCash).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const varianceDecimal = actualDecimal.minus(summary.expectedCash);

    const expectedCash = roundMoney(summary.expectedCash);
    const actualCash = roundMoney(actualDecimal);
    const variance = roundMoney(varianceDecimal);

    const updated = await tx.cashierShift.update({
      where: { id: row.id },
      data: {
        status: 'CLOSED',
        closedAt: new Date(),
        expectedCash,
        actualCash,
        variance,
        ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
      },
      include: {
        user: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.CASHIER_SHIFT_CLOSED,
      entityType: 'CashierShift',
      entityId: updated.id,
      changes: {
        openingFloat: roundMoney(summary.openingFloat),
        cashPaymentsTotal: roundMoney(summary.cashPaymentsTotal),
        cashRefundsTotal: roundMoney(summary.cashRefundsTotal),
        expectedCash,
        actualCash,
        variance,
        status: 'CLOSED',
      },
      tx,
    });

    return updated;
  });
}

export async function listShifts(
  hotelId: string,
  userId: string,
  userRole: string,
  query: ListShiftsQuery = {}
) {
  const canViewAll = [
    ROLES.HOTEL_MANAGER,
    ROLES.SUPER_ADMIN,
    ROLES.ACCOUNTANT,
    'SUPER_ADMIN',
  ].includes(userRole);

  if (!canViewAll && query.userId && query.userId !== userId) {
    throw new AppError(
      'Only managers can view other staff cashier shifts',
      403,
      ErrorCode.FORBIDDEN
    );
  }

  return prisma.cashierShift.findMany({
    where: {
      hotelId,
      ...(canViewAll
        ? query.userId
          ? { userId: query.userId }
          : {}
        : { userId }),
      ...(query.status ? { status: query.status } : {}),
    },
    include: {
      user: { select: { id: true, firstName: true, lastName: true, email: true } },
      _count: { select: { payments: true, refunds: true } },
    },
    orderBy: { openedAt: 'desc' },
  });
}
