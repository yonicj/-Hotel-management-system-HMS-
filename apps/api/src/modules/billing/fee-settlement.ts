import { Prisma } from '@prisma/client';
import { Decimal, formatDateOnly, roundMoney, todayInHotelTz } from '@ehms/utils';
import { AUDIT_ACTIONS, recordAuditLog } from '../../shared/utils/audit';
import { getNightlyRateForDate } from '../rate-plans/rate-plans.service';
import { calculateFolioBalance } from './billing.service';
import { postChargeWithTaxesInTx } from './tax-engine';

export function startOfHotelDayUtc(dateStr: string, timeZone: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  const utcGuess = new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(utcGuess);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const tzAsUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') % 24,
    get('minute'),
    get('second')
  );
  const offsetMs = tzAsUtc - utcGuess.getTime();
  return new Date(utcGuess.getTime() - offsetMs);
}

/**
 * Determine whether a cancellation timestamp is past the hotel's free-cancellation deadline
 * (checkInDate at hotel.checkInTime minus hotel.cancellationFreeHours).
 */
export function isLateCancellationAt(params: {
  cancelledAt: Date;
  checkInDate: Date;
  timezone: string;
  checkInTime: string;
  cancellationFreeHours: number;
}): boolean {
  const checkInStr = formatDateOnly(params.checkInDate);
  const [hh, mm] = (params.checkInTime || '14:00').split(':').map(Number);
  const dayStartUtc = startOfHotelDayUtc(checkInStr, params.timezone || 'Africa/Addis_Ababa');
  const checkInInstant = new Date(dayStartUtc.getTime() + (hh * 60 + mm) * 60 * 1000);
  const freeDeadline = new Date(
    checkInInstant.getTime() - params.cancellationFreeHours * 60 * 60 * 1000
  );
  return params.cancelledAt.getTime() >= freeDeadline.getTime();
}

/**
 * Compute depositPaid across folios as COMPLETED payments minus non-FAILED refunds.
 */
export function computeReservationDepositPaid(
  folios: Array<{
    payments?: Array<{ amount: any; status: string }>;
    refunds?: Array<{ amount: any; status?: string }>;
  }>
): number {
  let totalPayments = new Decimal(0);
  let totalRefunds = new Decimal(0);
  for (const folio of folios) {
    for (const p of folio.payments ?? []) {
      if (p.status === 'COMPLETED') {
        totalPayments = totalPayments.plus(new Decimal(p.amount.toString()));
      }
    }
    for (const r of folio.refunds ?? []) {
      if (r.status !== 'FAILED') {
        totalRefunds = totalRefunds.plus(new Decimal(r.amount.toString()));
      }
    }
  }
  return roundMoney(totalPayments.minus(totalRefunds));
}

/**
 * Settle a reservation cancellation or no-show inside tx:
 * 1) Optionally post CANCELLATION_FEE or NO_SHOW_FEE (with taxes if feeTaxable) onto the folio.
 * 2) Apply existing deposits and evaluate remaining balance.
 * 3) Close the OPEN folio ONLY if balance is exact zero; otherwise leave OPEN (balance due or refund due).
 */
export async function settleReservationFeeInTx(
  tx: Prisma.TransactionClient,
  params: {
    reservation: {
      id: string;
      confirmationNumber: string;
      hotelId: string;
      roomTypeId: string;
      ratePlanId?: string | null;
      checkInDate: Date;
      totalAmount: any;
    };
    chargeType: 'CANCELLATION_FEE' | 'NO_SHOW_FEE';
    description: string;
    feeType: 'FIRST_NIGHT' | 'PERCENT' | string;
    feeValue: any;
    feeTaxable: boolean;
    applyFee: boolean;
    userId: string;
    timezone: string;
    businessDateStr?: string;
  }
) {
  let openFolio = await tx.folio.findFirst({
    where: { reservationId: params.reservation.id, status: 'OPEN' },
    orderBy: { createdAt: 'asc' },
  });

  if (!openFolio) {
    const anyFolio = await tx.folio.findFirst({
      where: { reservationId: params.reservation.id },
      orderBy: { createdAt: 'asc' },
    });
    if (!anyFolio) {
      openFolio = await tx.folio.create({
        data: {
          reservationId: params.reservation.id,
          folioNumber: `FOL-${params.reservation.confirmationNumber}`,
          status: 'OPEN',
        },
      });
    }
  }

  let feeNetAmount = 0;
  let feeTotalWithTax = 0;

  if (openFolio && params.applyFee) {
    const valueDec = new Decimal(params.feeValue.toString());
    let baseFee = new Decimal(0);

    if (valueDec.greaterThan(0)) {
      if (params.feeType === 'FIRST_NIGHT') {
        const checkInStr = formatDateOnly(params.reservation.checkInDate);
        const { rateDecimal } = await getNightlyRateForDate(
          tx,
          {
            hotelId: params.reservation.hotelId,
            roomTypeId: params.reservation.roomTypeId,
            ratePlanId: params.reservation.ratePlanId,
          },
          checkInStr
        );
        baseFee = rateDecimal
          .times(valueDec)
          .div(100)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      } else {
        baseFee = new Decimal(params.reservation.totalAmount.toString())
          .times(valueDec)
          .div(100)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      }
    }

    if (baseFee.greaterThan(0)) {
      const effectiveBusinessDateStr =
        params.businessDateStr || todayInHotelTz(params.timezone || 'Africa/Addis_Ababa');
      const businessDate = new Date(`${effectiveBusinessDateStr}T00:00:00.000Z`);
      const posted = await postChargeWithTaxesInTx(tx, {
        folioId: openFolio.id,
        hotelId: params.reservation.hotelId,
        chargeType: params.chargeType,
        description: params.description,
        quantity: 1,
        unitPrice: baseFee,
        businessDate,
        postedBy: params.userId,
        taxable: params.feeTaxable,
        auditChangesExtra: {
          reservationId: params.reservation.id,
        },
      });
      feeNetAmount = roundMoney(posted.calculation.netAmount);
      feeTotalWithTax = roundMoney(posted.calculation.grossAmount);
    }
  }

  const allOpenFolios = await tx.folio.findMany({
    where: { reservationId: params.reservation.id, status: 'OPEN' },
    include: { charges: true, payments: true, refunds: true },
  });

  let totalBalance = new Decimal(0);
  let totalDepositsPaid = new Decimal(0);
  for (const f of allOpenFolios) {
    const ledger = calculateFolioBalance(f);
    totalBalance = totalBalance.plus(ledger.balance);
    totalDepositsPaid = totalDepositsPaid.plus(ledger.totalPayments).minus(ledger.totalRefunds);
  }

  let closedFolio = false;
  if (allOpenFolios.length > 0 && totalBalance.isZero()) {
    await tx.folio.updateMany({
      where: { id: { in: allOpenFolios.map((f) => f.id) } },
      data: { status: 'CLOSED' },
    });
    for (const f of allOpenFolios) {
      await recordAuditLog({
        hotelId: params.reservation.hotelId,
        userId: params.userId,
        action: AUDIT_ACTIONS.FOLIO_CLOSED,
        entityType: 'Folio',
        entityId: f.id,
        changes: {
          before: { status: 'OPEN' },
          after: { status: 'CLOSED' },
          balance: '0.00',
          reason: params.chargeType,
        },
        tx,
      });
    }
    closedFolio = true;
  }

  return {
    feeNetAmount,
    feeTotalWithTax,
    depositPaid: roundMoney(totalDepositsPaid),
    balance: roundMoney(totalBalance),
    folioStatus: closedFolio ? 'CLOSED' : allOpenFolios.length > 0 ? 'OPEN' : 'CLOSED',
  };
}
