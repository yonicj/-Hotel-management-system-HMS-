import { Prisma, PrismaClient } from '@prisma/client';
import { ErrorCode } from '@ehms/types';
import {
  addCalendarDays,
  Decimal,
  formatDateOnly,
  roundMoney,
  todayInHotelTz,
} from '@ehms/utils';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { AUDIT_ACTIONS, recordAuditLog } from '../../shared/utils/audit';
import { postRoomNight } from '../billing/billing.service';
import { settleReservationFeeInTx, startOfHotelDayUtc } from '../billing/fee-settlement';

type DbClient = PrismaClient | Prisma.TransactionClient;

function serializeAuditLog<T extends { auditDate: Date }>(log: T) {
  return {
    ...log,
    auditDate: formatDateOnly(log.auditDate),
  };
}

function assertValidCalendarDateStr(dateStr: string) {
  const parsed = new Date(`${dateStr}T00:00:00.000Z`);
  if (isNaN(parsed.getTime()) || formatDateOnly(parsed) !== dateStr) {
    throw new AppError(
      `Invalid calendar date "${dateStr}". Expected YYYY-MM-DD.`,
      400,
      ErrorCode.VALIDATION_ERROR
    );
  }
  return parsed;
}

async function loadNightAuditBaseline(db: DbClient, hotelId: string) {
  const hotel = await db.hotel.findUnique({
    where: { id: hotelId },
    select: {
      id: true,
      timezone: true,
      goLiveDate: true,
      noShowFeeType: true,
      noShowFeeValue: true,
      noShowFeeTaxable: true,
    },
  });
  if (!hotel) {
    throw new AppError('Hotel not found', 404, ErrorCode.NOT_FOUND);
  }

  const timezone = hotel.timezone || 'Africa/Addis_Ababa';
  const todayDateStr = todayInHotelTz(timezone);

  const logs = await db.nightAuditLog.findMany({
    where: { hotelId },
    orderBy: { auditDate: 'asc' },
  });

  const completedLogs = logs.filter((l) => l.status === 'COMPLETED');
  const lastCompletedLog = completedLogs[completedLogs.length - 1] ?? null;
  const lastCompletedDateStr = lastCompletedLog
    ? formatDateOnly(lastCompletedLog.auditDate)
    : null;
  const goLiveDateStr = hotel.goLiveDate ? formatDateOnly(hotel.goLiveDate) : null;

  const nonCompletedPriorLog =
    logs.find(
      (l) =>
        l.status !== 'COMPLETED' &&
        (!lastCompletedDateStr || formatDateOnly(l.auditDate) > lastCompletedDateStr)
    ) ?? null;

  return {
    hotel,
    timezone,
    todayDateStr,
    logs,
    lastCompletedLog,
    lastCompletedDateStr,
    goLiveDateStr,
    nonCompletedPriorLog,
  };
}

export async function getNightAuditStatus(hotelId: string) {
  const {
    todayDateStr,
    logs,
    lastCompletedLog,
    lastCompletedDateStr,
    goLiveDateStr,
    nonCompletedPriorLog,
  } = await loadNightAuditBaseline(prisma, hotelId);

  let nextPendingAuditDate: string | null = null;
  if (lastCompletedDateStr) {
    const candidate = addCalendarDays(lastCompletedDateStr, 1);
    if (candidate <= todayDateStr) {
      nextPendingAuditDate = candidate;
    }
  } else if (goLiveDateStr) {
    if (goLiveDateStr <= todayDateStr) {
      nextPendingAuditDate = goLiveDateStr;
    }
  } else if (nonCompletedPriorLog) {
    const priorStr = formatDateOnly(nonCompletedPriorLog.auditDate);
    if (priorStr <= todayDateStr) {
      nextPendingAuditDate = priorStr;
    }
  } else {
    nextPendingAuditDate = todayDateStr;
  }

  const todayAuditLog = logs.find((l) => formatDateOnly(l.auditDate) === todayDateStr) ?? null;
  const nextAuditLog = nextPendingAuditDate
    ? logs.find((l) => formatDateOnly(l.auditDate) === nextPendingAuditDate) ?? null
    : null;

  const preCheckDateStr = nextPendingAuditDate ?? todayDateStr;
  const preCheckDateObj = new Date(`${preCheckDateStr}T00:00:00.000Z`);

  const [openShiftRows, overstayRows, unconfirmedArrivalRows] = await Promise.all([
    prisma.cashierShift.findMany({
      where: { hotelId, status: 'OPEN' },
      select: {
        id: true,
        userId: true,
        openedAt: true,
        openingFloat: true,
        user: { select: { firstName: true, lastName: true, email: true } },
      },
      orderBy: { openedAt: 'asc' },
    }),
    prisma.reservation.findMany({
      where: {
        hotelId,
        status: 'CHECKED_IN',
        checkInDate: { lte: preCheckDateObj },
        checkOutDate: { lte: preCheckDateObj },
      },
      select: {
        id: true,
        confirmationNumber: true,
        checkInDate: true,
        checkOutDate: true,
        room: { select: { roomNumber: true } },
        reservationGuests: {
          where: { isPrimary: true },
          take: 1,
          select: { guest: { select: { firstName: true, lastName: true } } },
        },
      },
      orderBy: { checkOutDate: 'asc' },
    }),
    prisma.reservation.findMany({
      where: {
        hotelId,
        status: { in: ['PENDING', 'CONFIRMED'] },
        checkInDate: { lte: preCheckDateObj },
      },
      select: {
        id: true,
        confirmationNumber: true,
        status: true,
        checkInDate: true,
        checkOutDate: true,
        room: { select: { roomNumber: true } },
        roomType: { select: { name: true } },
        reservationGuests: {
          where: { isPrimary: true },
          take: 1,
          select: { guest: { select: { firstName: true, lastName: true } } },
        },
      },
      orderBy: { checkInDate: 'asc' },
    }),
  ]);

  const openShifts = openShiftRows.map((s) => ({
    id: s.id,
    userId: s.userId,
    staffName: s.user ? `${s.user.firstName} ${s.user.lastName}`.trim() : 'Staff',
    staffEmail: s.user?.email ?? null,
    openedAt: s.openedAt.toISOString(),
    openingFloat: roundMoney(new Decimal(s.openingFloat.toString())),
  }));

  const overstays = overstayRows.map((r) => {
    const g = r.reservationGuests[0]?.guest;
    return {
      reservationId: r.id,
      confirmationNumber: r.confirmationNumber,
      roomNumber: r.room?.roomNumber ?? null,
      guestName: g ? `${g.firstName} ${g.lastName}`.trim() : null,
      checkInDate: formatDateOnly(r.checkInDate),
      checkOutDate: formatDateOnly(r.checkOutDate),
    };
  });

  const unconfirmedArrivals = unconfirmedArrivalRows.map((r) => {
    const g = r.reservationGuests[0]?.guest;
    return {
      reservationId: r.id,
      confirmationNumber: r.confirmationNumber,
      status: r.status,
      roomNumber: r.room?.roomNumber ?? null,
      roomTypeName: r.roomType?.name ?? null,
      guestName: g ? `${g.firstName} ${g.lastName}`.trim() : null,
      checkInDate: formatDateOnly(r.checkInDate),
      checkOutDate: formatDateOnly(r.checkOutDate),
    };
  });

  return {
    hotelToday: todayDateStr,
    goLiveDate: goLiveDateStr,
    lastCompletedAuditDate: lastCompletedDateStr,
    lastCompletedAudit: lastCompletedLog ? serializeAuditLog(lastCompletedLog) : null,
    nextPendingAuditDate,
    auditPending: Boolean(nextPendingAuditDate),
    pendingMessage: nextPendingAuditDate ? `Audit pending for ${nextPendingAuditDate}` : null,
    todayAuditLog: todayAuditLog ? serializeAuditLog(todayAuditLog) : null,
    nextAuditLog: nextAuditLog ? serializeAuditLog(nextAuditLog) : null,
    preChecks: {
      targetAuditDate: preCheckDateStr,
      openShiftsCount: openShifts.length,
      openShifts,
      overstaysCount: overstays.length,
      overstays,
      unconfirmedArrivalsCount: unconfirmedArrivals.length,
      unconfirmedArrivals,
    },
  };
}

export async function runNightAudit(
  hotelId: string,
  userId: string,
  requestedAuditDate?: string
) {
  // Phase 1: Advisory lock per hotel + sequential validation + mark RUNNING cleanly
  const acquisition = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      `SELECT pg_advisory_xact_lock(hashtext($1))`,
      `night-audit:${hotelId}`
    );

    const {
      hotel,
      timezone,
      todayDateStr,
      logs,
      lastCompletedLog,
      lastCompletedDateStr,
      goLiveDateStr,
      nonCompletedPriorLog,
    } = await loadNightAuditBaseline(tx, hotelId);

    const anyRunning = logs.find((l) => l.status === 'RUNNING');
    if (anyRunning) {
      throw new AppError(
        `Night audit for ${formatDateOnly(anyRunning.auditDate)} is already running`,
        409,
        ErrorCode.CONFLICT,
        { runningAuditDate: formatDateOnly(anyRunning.auditDate) }
      );
    }

    let targetAuditDateStr: string;

    if (requestedAuditDate) {
      assertValidCalendarDateStr(requestedAuditDate);

      if (requestedAuditDate > todayDateStr) {
        throw new AppError(
          `Cannot run night audit for future date ${requestedAuditDate} (hotel today is ${todayDateStr})`,
          400,
          ErrorCode.VALIDATION_ERROR,
          { requestedAuditDate, hotelToday: todayDateStr }
        );
      }

      const existingTargetLog = logs.find(
        (l) => formatDateOnly(l.auditDate) === requestedAuditDate
      );
      if (existingTargetLog?.status === 'COMPLETED') {
        return { kind: 'ALREADY_COMPLETED' as const, log: existingTargetLog };
      }

      if (lastCompletedDateStr) {
        const expectedNext = addCalendarDays(lastCompletedDateStr, 1);
        if (requestedAuditDate > expectedNext) {
          throw new AppError(
            `Night audit must be run sequentially: audit ${expectedNext} before ${requestedAuditDate}`,
            409,
            ErrorCode.CONFLICT,
            { expectedAuditDate: expectedNext, requestedAuditDate }
          );
        }
      } else if (goLiveDateStr) {
        if (requestedAuditDate < goLiveDateStr) {
          throw new AppError(
            `Cannot audit ${requestedAuditDate} before hotel go-live date (${goLiveDateStr})`,
            400,
            ErrorCode.VALIDATION_ERROR,
            { goLiveDate: goLiveDateStr, requestedAuditDate }
          );
        }
        if (requestedAuditDate > goLiveDateStr) {
          throw new AppError(
            `First night audit must start at hotel go-live date (${goLiveDateStr}) before auditing ${requestedAuditDate}`,
            409,
            ErrorCode.CONFLICT,
            { expectedAuditDate: goLiveDateStr, requestedAuditDate }
          );
        }
      } else if (nonCompletedPriorLog) {
        const earliestPending = formatDateOnly(nonCompletedPriorLog.auditDate);
        if (requestedAuditDate > earliestPending) {
          throw new AppError(
            `Night audit must be completed for ${earliestPending} before auditing ${requestedAuditDate}`,
            409,
            ErrorCode.CONFLICT,
            { expectedAuditDate: earliestPending, requestedAuditDate }
          );
        }
      }

      targetAuditDateStr = requestedAuditDate;
    } else {
      if (lastCompletedDateStr) {
        const expectedNext = addCalendarDays(lastCompletedDateStr, 1);
        if (expectedNext > todayDateStr) {
          return { kind: 'ALREADY_COMPLETED' as const, log: lastCompletedLog! };
        }
        targetAuditDateStr = expectedNext;
      } else if (goLiveDateStr) {
        if (goLiveDateStr > todayDateStr) {
          throw new AppError(
            `Cannot run first night audit before hotel go-live date (${goLiveDateStr}; hotel today is ${todayDateStr})`,
            400,
            ErrorCode.VALIDATION_ERROR,
            { goLiveDate: goLiveDateStr, hotelToday: todayDateStr }
          );
        }
        targetAuditDateStr = goLiveDateStr;
      } else if (nonCompletedPriorLog) {
        const earliestPending = formatDateOnly(nonCompletedPriorLog.auditDate);
        if (earliestPending > todayDateStr) {
          throw new AppError(
            `Cannot run night audit for future date ${earliestPending} (hotel today is ${todayDateStr})`,
            400,
            ErrorCode.VALIDATION_ERROR
          );
        }
        targetAuditDateStr = earliestPending;
      } else {
        targetAuditDateStr = todayDateStr;
      }
    }

    const targetDateObj = new Date(`${targetAuditDateStr}T00:00:00.000Z`);
    const runningLog = await tx.nightAuditLog.upsert({
      where: { hotelId_auditDate: { hotelId, auditDate: targetDateObj } },
      create: {
        hotelId,
        auditDate: targetDateObj,
        status: 'RUNNING',
        runBy: userId,
        completedAt: null,
      },
      update: {
        status: 'RUNNING',
        runBy: userId,
        completedAt: null,
      },
    });

    return {
      kind: 'ACQUIRED' as const,
      auditLogId: runningLog.id,
      auditDateStr: targetAuditDateStr,
      auditDateObj: targetDateObj,
      hotel,
      timezone,
    };
  });

  if (acquisition.kind === 'ALREADY_COMPLETED') {
    return serializeAuditLog(acquisition.log);
  }

  const { auditLogId, auditDateStr, auditDateObj, hotel, timezone } = acquisition;

  try {
    // Phase 2: Process each reservation in an isolated transaction so one failure never aborts others
    const errors: Array<{
      reservationId: string;
      confirmationNumber?: string;
      step: 'ROOM_NIGHT' | 'NO_SHOW';
      reason: string;
    }> = [];

    let postedCharges = 0;
    let skippedDuplicates = 0;

    // 2A. CHECKED_IN reservations covering date D (checkInDate <= D AND checkOutDate > D)
    const checkedInCovering = await prisma.reservation.findMany({
      where: {
        hotelId,
        status: 'CHECKED_IN',
        checkInDate: { lte: auditDateObj },
        checkOutDate: { gt: auditDateObj },
      },
      select: {
        id: true,
        confirmationNumber: true,
        hotelId: true,
        roomTypeId: true,
        ratePlanId: true,
      },
      orderBy: [{ createdAt: 'asc' }],
    });

    for (const res of checkedInCovering) {
      try {
        const outcome = await prisma.$transaction(async (tx) => {
          const openFolio = await tx.folio.findFirst({
            where: { reservationId: res.id, status: 'OPEN' },
            orderBy: { createdAt: 'asc' },
          });
          if (!openFolio) {
            throw new Error(`No OPEN folio found for reservation ${res.confirmationNumber}`);
          }

          const posted = await postRoomNight(tx, res, openFolio, auditDateStr, userId);
          return posted ? 'POSTED' : 'SKIPPED';
        });

        if (outcome === 'POSTED') {
          postedCharges += 1;
        } else {
          skippedDuplicates += 1;
        }
      } catch (err: any) {
        errors.push({
          reservationId: res.id,
          confirmationNumber: res.confirmationNumber,
          step: 'ROOM_NIGHT',
          reason: err?.message || 'Failed to post room night',
        });
      }
    }

    // 2B. PENDING or CONFIRMED reservations arriving on or before D -> transition to NO_SHOW + settle fee
    const pendingOrConfirmedArrivals = await prisma.reservation.findMany({
      where: {
        hotelId,
        status: { in: ['PENDING', 'CONFIRMED'] },
        checkInDate: { lte: auditDateObj },
      },
      include: {
        reservationGuests: {
          where: { isPrimary: true },
          take: 1,
          include: {
            guest: { select: { firstName: true, lastName: true } },
          },
        },
      },
      orderBy: [{ createdAt: 'asc' }],
    });

    const processedNoShows: Array<{
      reservationId: string;
      confirmationNumber: string;
      guestName: string | null;
      previousStatus: string;
      feeNetAmount: number;
      feeTotalWithTax: number;
      depositPaid: number;
      balance: number;
      folioStatus: string;
    }> = [];

    for (const res of pendingOrConfirmedArrivals) {
      try {
        const settled = await prisma.$transaction(async (tx) => {
          const current = await tx.reservation.findUnique({ where: { id: res.id } });
          if (!current || (current.status !== 'PENDING' && current.status !== 'CONFIRMED')) {
            return null;
          }

          await tx.reservation.update({
            where: { id: res.id },
            data: { status: 'NO_SHOW' },
          });

          const settlement = await settleReservationFeeInTx(tx, {
            reservation: res,
            chargeType: 'NO_SHOW_FEE',
            description: `No-show fee - ${res.confirmationNumber}`,
            feeType: hotel.noShowFeeType || 'FIRST_NIGHT',
            feeValue: hotel.noShowFeeValue ?? 100,
            feeTaxable: hotel.noShowFeeTaxable ?? true,
            applyFee: true,
            userId,
            timezone,
            businessDateStr: auditDateStr,
          });

          await recordAuditLog({
            hotelId,
            userId,
            action: AUDIT_ACTIONS.RESERVATION_NO_SHOW,
            entityType: 'Reservation',
            entityId: res.id,
            changes: {
              before: { status: current.status },
              after: { status: 'NO_SHOW' },
              auditDate: auditDateStr,
              noShowFeeNet: settlement.feeNetAmount,
              noShowFeeTotalWithTax: settlement.feeTotalWithTax,
              depositPaid: settlement.depositPaid,
              resultingFolioBalance: settlement.balance,
              resultingFolioStatus: settlement.folioStatus,
            },
            tx,
          });

          return {
            previousStatus: current.status,
            settlement,
          };
        });

        if (settled) {
          const g = res.reservationGuests[0]?.guest;
          processedNoShows.push({
            reservationId: res.id,
            confirmationNumber: res.confirmationNumber,
            guestName: g ? `${g.firstName} ${g.lastName}` : null,
            previousStatus: settled.previousStatus,
            feeNetAmount: settled.settlement.feeNetAmount,
            feeTotalWithTax: settled.settlement.feeTotalWithTax,
            depositPaid: settled.settlement.depositPaid,
            balance: settled.settlement.balance,
            folioStatus: settled.settlement.folioStatus,
          });
        }
      } catch (err: any) {
        errors.push({
          reservationId: res.id,
          confirmationNumber: res.confirmationNumber,
          step: 'NO_SHOW',
          reason: err?.message || 'Failed to settle no-show reservation',
        });
      }
    }

    // Phase 3: Compute summary totals with Decimal arithmetic & finalize under advisory lock
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        `SELECT pg_advisory_xact_lock(hashtext($1))`,
        `night-audit:${hotelId}`
      );

      const dayStartUtc = startOfHotelDayUtc(auditDateStr, timezone);
      const dayEndUtc = startOfHotelDayUtc(addCalendarDays(auditDateStr, 1), timezone);

      const [chargesForDate, overstayRows, paymentsForDate, openShifts] = await Promise.all([
        tx.folioCharge.findMany({
          where: {
            folio: { reservation: { hotelId } },
            businessDate: auditDateObj,
          },
          select: {
            chargeType: true,
            amount: true,
          },
        }),
        tx.reservation.findMany({
          where: {
            hotelId,
            status: 'CHECKED_IN',
            checkInDate: { lte: auditDateObj },
            checkOutDate: { lte: auditDateObj },
          },
          select: {
            id: true,
            confirmationNumber: true,
            checkInDate: true,
            checkOutDate: true,
            room: { select: { id: true, roomNumber: true } },
            reservationGuests: {
              where: { isPrimary: true },
              take: 1,
              select: {
                guest: { select: { firstName: true, lastName: true } },
              },
            },
          },
          orderBy: [{ checkOutDate: 'asc' }],
        }),
        tx.payment.findMany({
          where: {
            folio: { reservation: { hotelId } },
            status: 'COMPLETED',
            processedAt: {
              gte: dayStartUtc,
              lt: dayEndUtc,
            },
          },
          select: {
            method: true,
            amount: true,
          },
        }),
        tx.cashierShift.findMany({
          where: {
            hotelId,
            status: 'OPEN',
          },
          select: {
            id: true,
            userId: true,
            openedAt: true,
            user: { select: { firstName: true, lastName: true } },
          },
          orderBy: [{ openedAt: 'asc' }],
        }),
      ]);

      let roomRevenueNetDecimal = new Decimal(0);
      let taxesTotalDecimal = new Decimal(0);
      for (const ch of chargesForDate) {
        const amt = new Decimal(ch.amount.toString());
        if (ch.chargeType === 'ROOM_RATE') {
          roomRevenueNetDecimal = roomRevenueNetDecimal.plus(amt);
        } else if (ch.chargeType === 'TAX') {
          taxesTotalDecimal = taxesTotalDecimal.plus(amt);
        }
      }

      const paymentsByMethodMap = new Map<string, { count: number; total: Decimal }>();
      let totalPaymentsDecimal = new Decimal(0);
      for (const p of paymentsForDate) {
        const amt = new Decimal(p.amount.toString());
        totalPaymentsDecimal = totalPaymentsDecimal.plus(amt);
        const existingBucket = paymentsByMethodMap.get(p.method) || {
          count: 0,
          total: new Decimal(0),
        };
        existingBucket.count += 1;
        existingBucket.total = existingBucket.total.plus(amt);
        paymentsByMethodMap.set(p.method, existingBucket);
      }

      const paymentsByMethod: Record<string, { count: number; total: number }> = {};
      for (const [method, bucket] of paymentsByMethodMap.entries()) {
        paymentsByMethod[method] = {
          count: bucket.count,
          total: roundMoney(bucket.total),
        };
      }

      const overstayItems = overstayRows.map((o) => {
        const g = o.reservationGuests[0]?.guest;
        return {
          reservationId: o.id,
          confirmationNumber: o.confirmationNumber,
          roomId: o.room?.id ?? null,
          roomNumber: o.room?.roomNumber ?? null,
          guestName: g ? `${g.firstName} ${g.lastName}` : null,
          checkInDate: formatDateOnly(o.checkInDate),
          checkOutDate: formatDateOnly(o.checkOutDate),
        };
      });

      const openCashierShifts = openShifts.map((s) => ({
        id: s.id,
        userId: s.userId,
        staffName: `${s.user.firstName} ${s.user.lastName}`,
        openedAt: s.openedAt.toISOString(),
      }));

      const openShiftsWarning =
        openCashierShifts.length > 0
          ? `${openCashierShifts.length} cashier shift(s) are still open and require closing reconciliation.`
          : null;

      const roomsOccupied = checkedInCovering.length;
      const roomRevenueNet = roundMoney(roomRevenueNetDecimal);
      const taxes = roundMoney(taxesTotalDecimal);
      const totalPayments = roundMoney(totalPaymentsDecimal);

      const finalStatus = errors.length > 0 ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED';
      const details = {
        auditDate: auditDateStr,
        roomsOccupied,
        roomRevenueNet,
        taxes,
        postedCharges,
        skippedDuplicates,
        noShowsMarked: processedNoShows.length,
        noShows: {
          count: processedNoShows.length,
          items: processedNoShows,
        },
        overstays: {
          count: overstayItems.length,
          items: overstayItems,
        },
        paymentsByMethod,
        totalPayments,
        openCashierShiftsCount: openCashierShifts.length,
        openCashierShifts,
        openShiftsWarning,
        errors,
      };

      const completed = await tx.nightAuditLog.update({
        where: { id: auditLogId },
        data: {
          status: finalStatus,
          totalRoomsOccupied: roomsOccupied,
          totalRevenue: roomRevenueNet,
          details,
          completedAt: new Date(),
        },
      });

      await recordAuditLog({
        hotelId,
        userId,
        action:
          finalStatus === 'COMPLETED'
            ? AUDIT_ACTIONS.NIGHT_AUDIT_COMPLETED
            : AUDIT_ACTIONS.NIGHT_AUDIT_COMPLETED_WITH_ERRORS,
        entityType: 'NightAuditLog',
        entityId: completed.id,
        changes: {
          auditDate: auditDateStr,
          status: finalStatus,
          totalRoomsOccupied: roomsOccupied,
          roomRevenueNet,
          taxes,
          noShowsMarked: processedNoShows.length,
          overstaysCount: overstayItems.length,
          errorsCount: errors.length,
        },
        tx,
      });

      return serializeAuditLog(completed);
    });
  } catch (err: any) {
    if (err instanceof AppError) {
      await prisma.nightAuditLog
        .update({
          where: { id: auditLogId },
          data: {
            status: 'FAILED',
            details: { auditDate: auditDateStr, error: err.message },
          },
        })
        .catch(() => {});
      throw err;
    }

    await prisma.nightAuditLog
      .update({
        where: { id: auditLogId },
        data: {
          status: 'FAILED',
          details: {
            auditDate: auditDateStr,
            error: err?.message ?? 'Unknown night audit failure',
          },
        },
      })
      .catch(() => {});

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.NIGHT_AUDIT_FAILED,
      entityType: 'NightAuditLog',
      entityId: auditLogId,
      changes: {
        auditDate: auditDateStr,
        error: err?.message ?? 'Unknown night audit failure',
      },
    }).catch(() => {});

    throw err;
  }
}

export async function getNightAuditHistory(hotelId: string) {
  const logs = await prisma.nightAuditLog.findMany({
    where: { hotelId },
    orderBy: { auditDate: 'desc' },
    take: 30,
  });
  return logs.map(serializeAuditLog);
}
