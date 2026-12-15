import { Prisma } from '@prisma/client';
import { ROLES } from '@ehms/config';
import { ErrorCode } from '@ehms/types';
import { Decimal, formatDateOnly, roundMoney, todayInHotelTz } from '@ehms/utils';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { AUDIT_ACTIONS, recordAuditLog } from '../../shared/utils/audit';
import { getNightlyRateForDate } from '../rate-plans/rate-plans.service';
import {
  AddChargeInput,
  AddPaymentInput,
  AddRefundInput,
  CloseFolioInput,
  ReverseChargeInput,
} from './billing.schema';

const REFERENCE_REQUIRED_METHODS = new Set(['TELEBIRR', 'CBE_BIRR', 'BANK_TRANSFER']);

export function calculateFolioBalance(folio: {
  charges: Array<{ amount: any }>;
  payments: Array<{ amount: any; status: string }>;
  refunds?: Array<{ amount: any; status?: string }>;
}): {
  totalCharges: Decimal;
  totalPayments: Decimal;
  totalRefunds: Decimal;
  balance: Decimal;
} {
  const totalCharges = folio.charges.reduce(
    (sum, c) => sum.plus(new Decimal(c.amount.toString())),
    new Decimal(0)
  );
  const totalPayments = folio.payments
    .filter((p) => p.status === 'COMPLETED')
    .reduce((sum, p) => sum.plus(new Decimal(p.amount.toString())), new Decimal(0));
  const totalRefunds = (folio.refunds ?? [])
    .filter((r) => r.status !== 'FAILED')
    .reduce((sum, r) => sum.plus(new Decimal(r.amount.toString())), new Decimal(0));

  const balance = totalCharges.minus(totalPayments).plus(totalRefunds);
  return { totalCharges, totalPayments, totalRefunds, balance };
}

export async function assertAndLogBalanceOverride(
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    userRole?: string;
    overrideReason?: string;
    entityType: string;
    entityId: string;
    balance: Decimal;
    hotelId?: string;
    action?: string;
  }
) {
  const callerUser = await tx.user.findUnique({
    where: { id: params.userId },
    include: { role: true },
  });
  const effectiveRole = callerUser?.role?.name || params.userRole;

  const allowedOverrideRoles = [ROLES.HOTEL_MANAGER, ROLES.SUPER_ADMIN, 'SUPER_ADMIN'];
  if (!effectiveRole || !allowedOverrideRoles.includes(effectiveRole)) {
    throw new AppError(
      'Only a Hotel Manager or Super Admin can override a non-zero balance',
      403,
      ErrorCode.FORBIDDEN
    );
  }

  if (!params.overrideReason || !params.overrideReason.trim()) {
    throw new AppError(
      'A non-empty override reason is required to override a non-zero balance',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  await recordAuditLog({
    hotelId: params.hotelId ?? null,
    userId: params.userId,
    action: params.action || AUDIT_ACTIONS.MANAGER_OVERRIDE,
    entityType: params.entityType,
    entityId: params.entityId,
    changes: {
      userId: params.userId,
      ...(params.entityType === 'Reservation' ? { reservationId: params.entityId } : {}),
      unpaidBalance: roundMoney(params.balance),
      overrideReason: params.overrideReason.trim(),
    },
    tx,
  });
}

/**
 * Post one ROOM_RATE charge for one night (businessDate) inside tx.
 * Uses date-specific rate lookup and postingKey = room:{reservationId}:{businessDate}.
 * Concurrency-safe and idempotent: if postingKey already exists, does nothing and returns null.
 */
export async function postRoomNight(
  tx: Prisma.TransactionClient,
  reservation: {
    id: string;
    hotelId: string;
    roomTypeId: string;
    ratePlanId?: string | null;
  },
  folio: { id: string },
  businessDate: string | Date,
  userId: string
) {
  const businessDateStr = formatDateOnly(businessDate);
  const postingKey = `room:${reservation.id}:${businessDateStr}`;
  const businessDateObj = new Date(`${businessDateStr}T00:00:00.000Z`);

  // Serialize concurrent postings for the same reservation + night inside PostgreSQL transaction
  await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, postingKey);

  const activeExisting = await tx.folioCharge.findFirst({
    where: {
      folio: { reservationId: reservation.id },
      chargeType: 'ROOM_RATE',
      businessDate: businessDateObj,
      reversesChargeId: null,
      reversedBy: null,
    },
    select: { id: true },
  });
  if (activeExisting) {
    return null;
  }

  const keyInUse = await tx.folioCharge.findUnique({
    where: { postingKey },
    include: { reversedBy: { select: { id: true } } },
  });
  if (keyInUse && !keyInUse.reversedBy) {
    return null;
  }
  const finalPostingKey = keyInUse
    ? `${postingKey}:repost:${Date.now()}`
    : postingKey;

  const { rateDecimal } = await getNightlyRateForDate(
    tx,
    {
      hotelId: reservation.hotelId,
      roomTypeId: reservation.roomTypeId,
      ratePlanId: reservation.ratePlanId,
    },
    businessDateStr
  );

  const nightlyRate = roundMoney(rateDecimal);

  const charge = await tx.folioCharge.create({
    data: {
      folioId: folio.id,
      chargeType: 'ROOM_RATE',
      description: `Room charge - ${businessDateStr}`,
      quantity: 1,
      unitPrice: nightlyRate,
      amount: nightlyRate,
      businessDate: businessDateObj,
      postingKey: finalPostingKey,
      postedBy: userId,
    },
  });

  await recordAuditLog({
    hotelId: reservation.hotelId,
    userId,
    action: AUDIT_ACTIONS.FOLIO_CHARGE_POSTED,
    entityType: 'FolioCharge',
    entityId: charge.id,
    changes: {
      folioId: folio.id,
      reservationId: reservation.id,
      chargeType: 'ROOM_RATE',
      businessDate: businessDateStr,
      postingKey: finalPostingKey,
      amount: nightlyRate.toString(),
    },
    tx,
  });

  return charge;
}

async function getFolioOrThrow(folioId: string, hotelId?: string) {
  const folio = await prisma.folio.findFirst({
    where: hotelId
      ? { id: folioId, reservation: { hotelId } }
      : { id: folioId },
    include: { charges: true, payments: true, refunds: true },
  });
  if (!folio) throw new AppError('Folio not found', 404, ErrorCode.NOT_FOUND);
  return folio;
}

export async function getFolio(folioId: string, hotelId?: string) {
  const folio = await getFolioOrThrow(folioId, hotelId);
  const { totalCharges, totalPayments, totalRefunds, balance } = calculateFolioBalance(folio);

  return {
    ...folio,
    totalCharges: roundMoney(totalCharges),
    totalPayments: roundMoney(totalPayments),
    totalRefunds: roundMoney(totalRefunds),
    balance: roundMoney(balance),
  };
}

export async function addCharge(
  folioId: string,
  input: AddChargeInput,
  postedBy: string,
  hotelId?: string
) {
  const quantity = new Decimal(input.quantity);
  const unitPrice = new Decimal(input.unitPrice);
  const amountDecimal = quantity.times(unitPrice);
  if (
    quantity.lessThanOrEqualTo(0) ||
    unitPrice.lessThanOrEqualTo(0) ||
    amountDecimal.lessThanOrEqualTo(0)
  ) {
    throw new AppError(
      'Charge amount, quantity, and unit price must be greater than zero',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  const amount = roundMoney(amountDecimal);

  return prisma.$transaction(async (tx) => {
    const folio = await tx.folio.findFirst({
      where: hotelId
        ? { id: folioId, reservation: { hotelId } }
        : { id: folioId },
      include: { reservation: { select: { hotelId: true } } },
    });
    if (!folio) throw new AppError('Folio not found', 404, ErrorCode.NOT_FOUND);
    if (folio.status !== 'OPEN') {
      throw new AppError('Cannot add charges to a closed folio', 400, ErrorCode.BAD_REQUEST);
    }

    const charge = await tx.folioCharge.create({
      data: {
        folioId,
        chargeType: input.chargeType as any,
        description: input.description,
        quantity: input.quantity,
        unitPrice: input.unitPrice,
        amount,
        ...(input.businessDate ? { businessDate: new Date(input.businessDate) } : {}),
        ...(input.reversesChargeId ? { reversesChargeId: input.reversesChargeId } : {}),
        ...(input.parentChargeId ? { parentChargeId: input.parentChargeId } : {}),
        ...(input.postingKey ? { postingKey: input.postingKey } : {}),
        postedBy,
      },
    });

    await recordAuditLog({
      hotelId: hotelId ?? folio.reservation.hotelId,
      userId: postedBy,
      action: AUDIT_ACTIONS.FOLIO_CHARGE_POSTED,
      entityType: 'FolioCharge',
      entityId: charge.id,
      changes: {
        folioId,
        chargeType: input.chargeType,
        description: input.description,
        quantity: input.quantity,
        unitPrice: input.unitPrice.toString(),
        amount: amount.toString(),
      },
      tx,
    });

    return charge;
  });
}

async function createChargeReversalRow(
  tx: Prisma.TransactionClient,
  original: {
    id: string;
    folioId: string;
    chargeType: any;
    description: string;
    quantity: number;
    unitPrice: any;
    amount: any;
  },
  parentChargeId: string | null,
  businessDate: Date,
  reversedBy: string
) {
  const reversalAmount = roundMoney(new Decimal(original.amount.toString()).negated());
  return tx.folioCharge.create({
    data: {
      folioId: original.folioId,
      chargeType: original.chargeType,
      description: `Reversal of ${original.description}`,
      quantity: -Math.abs(original.quantity),
      unitPrice: original.unitPrice,
      amount: reversalAmount,
      businessDate,
      reversesChargeId: original.id,
      parentChargeId,
      postingKey: null,
      postedBy: reversedBy,
    },
  });
}

/**
 * Reverse an open-folio charge (and any child tax lines) inside an existing Prisma transaction.
 * Never modifies or deletes existing ledger rows.
 */
export async function reverseChargeInTx(
  tx: Prisma.TransactionClient,
  folioId: string,
  chargeId: string,
  reasonInput: string,
  reversedBy: string,
  hotelId?: string
) {
  const reason = reasonInput?.trim();
  if (!reason) {
    throw new AppError('Reversal reason is required', 400, ErrorCode.VALIDATION_ERROR);
  }

  const folio = await tx.folio.findFirst({
    where: hotelId
      ? { id: folioId, reservation: { hotelId } }
      : { id: folioId },
    include: {
      reservation: {
        select: {
          id: true,
          hotelId: true,
          hotel: { select: { timezone: true } },
        },
      },
    },
  });
  if (!folio) {
    throw new AppError('Folio not found', 404, ErrorCode.NOT_FOUND);
  }
  if (folio.status !== 'OPEN') {
    throw new AppError(
      'Charges on a closed folio cannot be touched. Corrections after close must go through credit notes.',
      409,
      ErrorCode.CONFLICT
    );
  }

  // Serialize concurrent reversal attempts on the same charge
  await tx.$executeRawUnsafe(
    `SELECT pg_advisory_xact_lock(hashtext($1))`,
    `reverse-charge:${chargeId}`
  );

  const originalCharge = await tx.folioCharge.findFirst({
    where: { id: chargeId, folioId },
    include: {
      reversedBy: { select: { id: true } },
      childCharges: {
        include: {
          reversedBy: { select: { id: true } },
        },
        orderBy: { postedAt: 'asc' },
      },
    },
  });
  if (!originalCharge) {
    throw new AppError('Folio charge not found', 404, ErrorCode.NOT_FOUND);
  }

  if (originalCharge.reversesChargeId) {
    throw new AppError(
      'Cannot reverse a charge that is itself a reversal',
      409,
      ErrorCode.CONFLICT
    );
  }
  if (originalCharge.reversedBy) {
    throw new AppError('Charge has already been reversed', 409, ErrorCode.CONFLICT);
  }

  const hotelTimezone = folio.reservation.hotel?.timezone || 'Africa/Addis_Ababa';
  const hotelTodayStr = todayInHotelTz(hotelTimezone);
  const businessDate = new Date(`${hotelTodayStr}T00:00:00.000Z`);

  const reversal = await createChargeReversalRow(
    tx,
    originalCharge,
    null,
    businessDate,
    reversedBy
  );

  const childReversals = [];
  for (const child of originalCharge.childCharges) {
    if (child.reversesChargeId || child.reversedBy) {
      continue;
    }
    const childReversal = await createChargeReversalRow(
      tx,
      child,
      reversal.id,
      businessDate,
      reversedBy
    );
    childReversals.push(childReversal);
  }

  await recordAuditLog({
    hotelId: hotelId ?? folio.reservation.hotelId,
    userId: reversedBy,
    action: AUDIT_ACTIONS.CHARGE_REVERSED,
    entityType: 'FolioCharge',
    entityId: reversal.id,
    changes: {
      folioId,
      reservationId: folio.reservation.id,
      originalChargeId: originalCharge.id,
      reversesChargeId: originalCharge.id,
      reversalChargeId: reversal.id,
      chargeType: originalCharge.chargeType,
      amount: reversal.amount.toString(),
      businessDate: hotelTodayStr,
      reason,
      reversedChildChargeIds: childReversals.map((c) => ({
        originalChargeId: c.reversesChargeId,
        reversalChargeId: c.id,
        chargeType: c.chargeType,
        amount: c.amount.toString(),
      })),
    },
    tx,
  });

  return {
    ...reversal,
    childReversals,
  };
}

/**
 * Reverse an open-folio charge (and any child tax lines) by appending counter-entries.
 * Never modifies or deletes existing ledger rows.
 */
export async function reverseCharge(
  folioId: string,
  chargeId: string,
  input: ReverseChargeInput,
  reversedBy: string,
  hotelId?: string
) {
  const reason = input.reason?.trim();
  if (!reason) {
    throw new AppError('Reversal reason is required', 400, ErrorCode.VALIDATION_ERROR);
  }

  return prisma.$transaction((tx) =>
    reverseChargeInTx(tx, folioId, chargeId, reason, reversedBy, hotelId)
  );
}

export async function addPayment(
  folioId: string,
  input: AddPaymentInput,
  processedBy: string,
  hotelId?: string
) {
  const paymentAmountDecimal = new Decimal(input.amount);
  if (paymentAmountDecimal.lessThanOrEqualTo(0)) {
    throw new AppError(
      'Payment amount must be greater than zero',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  if (REFERENCE_REQUIRED_METHODS.has(input.method) && !input.referenceNumber?.trim()) {
    throw new AppError(
      `Reference number is required for ${input.method} payments`,
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  const paymentAmount = roundMoney(paymentAmountDecimal);

  return prisma.$transaction(async (tx) => {
    const folio = await tx.folio.findFirst({
      where: hotelId
        ? { id: folioId, reservation: { hotelId } }
        : { id: folioId },
      include: {
        charges: true,
        payments: true,
        refunds: true,
        reservation: true,
      },
    });
    if (!folio || !folio.reservation) {
      throw new AppError('Folio not found', 404, ErrorCode.NOT_FOUND);
    }

    if (folio.status !== 'OPEN') {
      throw new AppError('Cannot record payments on a closed folio', 400, ErrorCode.BAD_REQUEST);
    }

    const { balance: currentBalance } = calculateFolioBalance(folio);
    const isBeforeCheckIn = ['PENDING', 'CONFIRMED'].includes(folio.reservation.status);

    if (paymentAmountDecimal.greaterThan(currentBalance) && !isBeforeCheckIn) {
      throw new AppError(
        `Payment amount (${paymentAmount.toFixed(2)} ETB) exceeds current folio balance (${currentBalance.toFixed(2)} ETB). Overpayment is only allowed before check-in as a deposit.`,
        400,
        ErrorCode.BAD_REQUEST,
        {
          currentBalance: roundMoney(currentBalance),
          attemptedPayment: paymentAmount,
        }
      );
    }

    const payment = await tx.payment.create({
      data: {
        folioId,
        reservationId: folio.reservation.id,
        amount: paymentAmount,
        method: input.method as any,
        referenceNumber: input.referenceNumber?.trim() || null,
        status: 'COMPLETED',
        processedBy,
      },
    });

    await recordAuditLog({
      hotelId: hotelId ?? folio.reservation.hotelId,
      userId: processedBy,
      action: AUDIT_ACTIONS.PAYMENT_RECORDED,
      entityType: 'Payment',
      entityId: payment.id,
      changes: {
        folioId,
        reservationId: folio.reservation.id,
        amount: paymentAmount.toString(),
        method: input.method,
        referenceNumber: payment.referenceNumber,
        status: 'COMPLETED',
      },
      tx,
    });

    return payment;
  });
}

export async function addRefund(
  folioId: string,
  input: AddRefundInput,
  processedBy: string,
  hotelId?: string
) {
  const refundAmountDecimal = new Decimal(input.amount);
  if (refundAmountDecimal.lessThanOrEqualTo(0)) {
    throw new AppError(
      'Refund amount must be greater than zero',
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }

  const refundAmount = roundMoney(refundAmountDecimal);

  return prisma.$transaction(async (tx) => {
    const folio = await tx.folio.findFirst({
      where: hotelId
        ? { id: folioId, reservation: { hotelId } }
        : { id: folioId },
      include: {
        reservation: { select: { hotelId: true } },
      },
    });
    if (!folio) {
      throw new AppError('Folio not found', 404, ErrorCode.NOT_FOUND);
    }
    if (folio.status !== 'OPEN') {
      throw new AppError('Cannot record refunds on a closed folio', 400, ErrorCode.BAD_REQUEST);
    }

    const payment = await tx.payment.findFirst({
      where: { id: input.paymentId, folioId },
    });
    if (!payment) {
      throw new AppError('Payment not found on folio', 404, ErrorCode.NOT_FOUND);
    }
    if (payment.status !== 'COMPLETED') {
      throw new AppError('Only COMPLETED payments can be refunded', 400, ErrorCode.BAD_REQUEST);
    }

    const refund = await tx.refund.create({
      data: {
        paymentId: input.paymentId,
        folioId,
        amount: refundAmount,
        reason: input.reason.trim(),
        status: 'COMPLETED',
        processedBy,
      },
    });

    await recordAuditLog({
      hotelId: hotelId ?? folio.reservation.hotelId,
      userId: processedBy,
      action: AUDIT_ACTIONS.REFUND_RECORDED,
      entityType: 'Refund',
      entityId: refund.id,
      changes: {
        folioId,
        paymentId: input.paymentId,
        amount: refundAmount.toString(),
        reason: input.reason.trim(),
        status: 'COMPLETED',
      },
      tx,
    });

    return refund;
  });
}

export async function closeFolio(
  folioId: string,
  userId?: string,
  hotelId?: string,
  userRole?: string,
  input?: CloseFolioInput
) {
  const resolvedUserId = userId || 'system';

  return prisma.$transaction(async (tx) => {
    const folio = await tx.folio.findFirst({
      where: hotelId
        ? { id: folioId, reservation: { hotelId } }
        : { id: folioId },
      include: {
        charges: true,
        payments: true,
        refunds: true,
        reservation: { select: { hotelId: true } },
      },
    });
    if (!folio) {
      throw new AppError('Folio not found', 404, ErrorCode.NOT_FOUND);
    }
    if (folio.status === 'CLOSED') {
      throw new AppError('Folio is already closed', 400, ErrorCode.BAD_REQUEST);
    }

    const { balance } = calculateFolioBalance(folio);
    if (!balance.isZero()) {
      if (!input?.overrideBalance) {
        throw new AppError(
          `Folio balance is ${balance.toFixed(2)} ETB. Balance must be 0.00 before closing.`,
          400,
          ErrorCode.BALANCE_DUE,
          { balance: roundMoney(balance) }
        );
      }

      await assertAndLogBalanceOverride(tx, {
        userId: resolvedUserId,
        userRole,
        overrideReason: input.overrideReason,
        entityType: 'Folio',
        entityId: folioId,
        balance,
        hotelId: hotelId ?? folio.reservation.hotelId,
        action: AUDIT_ACTIONS.MANAGER_OVERRIDE,
      });
    }

    const updated = await tx.folio.update({
      where: { id: folioId },
      data: { status: 'CLOSED' },
    });

    await recordAuditLog({
      hotelId: hotelId ?? folio.reservation.hotelId,
      userId: resolvedUserId,
      action: AUDIT_ACTIONS.FOLIO_CLOSED,
      entityType: 'Folio',
      entityId: folioId,
      changes: {
        before: { status: folio.status },
        after: { status: 'CLOSED' },
        balance: balance.toFixed(2),
      },
      tx,
    });

    return updated;
  });
}

export async function getInvoice(folioId: string, hotelId?: string) {
  return getFolio(folioId, hotelId);
}
