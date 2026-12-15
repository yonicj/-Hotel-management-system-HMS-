import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { ErrorCode } from '@ehms/types';
import { Decimal, roundMoney } from '@ehms/utils';
import { getHotelToday } from '../../shared/utils/hotel-date';
import { recordAuditLog, AUDIT_ACTIONS } from '../../shared/utils/audit';
import { postRoomNight } from '../billing/billing.service';
import { settleReservationFeeInTx } from '../billing/fee-settlement';
import { getNightlyRateForDate } from '../rate-plans/rate-plans.service';

export async function getNightAuditStatus(hotelId: string) {
  const { todayDateStr: auditDate } = await getHotelToday(hotelId);
  return prisma.nightAuditLog.findFirst({
    where: { hotelId, auditDate: new Date(auditDate) },
  });
}

export async function runNightAudit(hotelId: string, userId: string) {
  const { todayDateStr: auditDate } = await getHotelToday(hotelId);

  const existing = await prisma.nightAuditLog.findFirst({
    where: { hotelId, auditDate: new Date(auditDate) },
  });
  if (existing?.status === 'COMPLETED') {
    throw new AppError('Night audit already completed for today', 400, ErrorCode.BAD_REQUEST);
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const auditLog = await tx.nightAuditLog.upsert({
        where: { hotelId_auditDate: { hotelId, auditDate: new Date(auditDate) } },
        create: { hotelId, auditDate: new Date(auditDate), status: 'RUNNING', runBy: userId },
        update: { status: 'RUNNING', runBy: userId },
      });

      // 1. Post room rates for all checked-in reservations (idempotent via postingKey)
      const checkedIn = await tx.reservation.findMany({
        where: { hotelId, status: 'CHECKED_IN' },
        include: { folios: { where: { status: 'OPEN' } }, ratePlan: true, roomType: true },
      });

      let postedCharges = 0;
      let skippedDuplicates = 0;
      const errors: Array<{ reservationId: string; reason: string }> = [];
      let totalRevenueDecimal = new Decimal(0);

      for (const res of checkedIn) {
        const folio = res.folios[0];
        if (!folio) {
          errors.push({ reservationId: res.id, reason: 'No OPEN folio found' });
          continue;
        }

        const posted = await postRoomNight(tx, res, folio, auditDate, userId);
        if (posted) {
          postedCharges += 1;
          totalRevenueDecimal = totalRevenueDecimal.plus(new Decimal(posted.amount.toString()));
        } else {
          skippedDuplicates += 1;
          const { rateDecimal } = await getNightlyRateForDate(tx, res, auditDate, res.roomType);
          totalRevenueDecimal = totalRevenueDecimal.plus(rateDecimal);
        }
      }

      // 2. Mark no-shows, post NO_SHOW_FEE (with tax if configured), and evaluate folio closure
      const hotel = await tx.hotel.findUnique({
        where: { id: hotelId },
        select: {
          timezone: true,
          noShowFeeType: true,
          noShowFeeValue: true,
          noShowFeeTaxable: true,
        },
      });
      const noShowCutoff = new Date(`${auditDate}T00:00:00.000Z`);
      const noShowReservations = await tx.reservation.findMany({
        where: { hotelId, status: 'CONFIRMED', checkInDate: { lte: noShowCutoff } },
      });

      for (const res of noShowReservations) {
        await tx.reservation.update({
          where: { id: res.id },
          data: { status: 'NO_SHOW' },
        });

        const settlement = await settleReservationFeeInTx(tx, {
          reservation: res,
          chargeType: 'NO_SHOW_FEE',
          description: `No-show fee - ${res.confirmationNumber}`,
          feeType: hotel?.noShowFeeType || 'FIRST_NIGHT',
          feeValue: hotel?.noShowFeeValue ?? 100,
          feeTaxable: hotel?.noShowFeeTaxable ?? true,
          applyFee: true,
          userId,
          timezone: hotel?.timezone || 'Africa/Addis_Ababa',
        });

        await recordAuditLog({
          hotelId,
          userId,
          action: AUDIT_ACTIONS.RESERVATION_NO_SHOW,
          entityType: 'Reservation',
          entityId: res.id,
          changes: {
            before: { status: 'CONFIRMED' },
            after: { status: 'NO_SHOW' },
            noShowFeeTotalWithTax: settlement.feeTotalWithTax,
            resultingFolioBalance: settlement.balance,
            resultingFolioStatus: settlement.folioStatus,
          },
          tx,
        });
      }

      // 3. Compute totals using exact Decimal arithmetic
      const totalOccupied = checkedIn.length;
      const finalStatus = errors.length > 0 ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED';
      const details = {
        postedCharges,
        skippedDuplicates,
        noShowsMarked: noShowReservations.length,
        errors,
      };

      const completed = await tx.nightAuditLog.update({
        where: { id: auditLog.id },
        data: {
          status: finalStatus,
          totalRoomsOccupied: totalOccupied,
          totalRevenue: roundMoney(totalRevenueDecimal),
          details,
          completedAt: new Date(),
        },
      });

      await recordAuditLog({
        hotelId,
        userId,
        action: AUDIT_ACTIONS.NIGHT_AUDIT_COMPLETED,
        entityType: 'NightAuditLog',
        entityId: completed.id,
        changes: {
          auditDate,
          status: finalStatus,
          totalRoomsOccupied: totalOccupied,
          totalRevenue: roundMoney(totalRevenueDecimal).toString(),
          details,
        },
        tx,
      });

      return completed;
    });
  } catch (err: any) {
    if (err instanceof AppError) throw err;
    await prisma.nightAuditLog
      .upsert({
        where: { hotelId_auditDate: { hotelId, auditDate: new Date(auditDate) } },
        create: {
          hotelId,
          auditDate: new Date(auditDate),
          status: 'FAILED',
          runBy: userId,
          details: { error: err?.message ?? 'Unknown night audit failure' },
        },
        update: {
          status: 'FAILED',
          runBy: userId,
          details: { error: err?.message ?? 'Unknown night audit failure' },
        },
      })
      .catch(() => {});
    throw err;
  }
}

export async function getNightAuditHistory(hotelId: string) {
  return prisma.nightAuditLog.findMany({
    where: { hotelId },
    orderBy: { auditDate: 'desc' },
    take: 30,
  });
}
