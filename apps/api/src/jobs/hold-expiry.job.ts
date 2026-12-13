import cron, { ScheduledTask } from 'node-cron';
import { prisma } from '../config/database';
import { AUDIT_ACTIONS, recordAuditLog } from '../shared/utils/audit';
import { createPostCommitEventDispatcher } from '../shared/events/room-status.events';
import { computeRoomEffectiveStatus } from '../shared/utils/effective-status';

const HOLD_EXPIRY_LOCK_KEY = 'ehms:job:hold-expiry';

export async function expirePendingHolds(
  now: Date = new Date()
): Promise<{ expiredCount: number; cancelledIds: string[] }> {
  const events = createPostCommitEventDispatcher();

  const result = await prisma.$transaction(async (tx) => {
    const lockRows = await tx.$queryRaw<Array<{ locked: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtext(${HOLD_EXPIRY_LOCK_KEY})) AS locked
    `;

    if (!lockRows[0]?.locked) {
      return { expiredCount: 0, cancelledIds: [] };
    }

    const expiredHolds = await tx.reservation.findMany({
      where: {
        status: 'PENDING',
        holdExpiresAt: { not: null, lte: now },
      },
      include: {
        room: { select: { id: true, roomNumber: true, status: true } },
      },
    });

    const cancelledIds: string[] = [];

    for (const hold of expiredHolds) {
      await tx.reservation.update({
        where: { id: hold.id },
        data: {
          status: 'CANCELLED',
          cancelledAt: now,
          cancelReason: 'HOLD_EXPIRED',
        },
      });

      await recordAuditLog({
        hotelId: hold.hotelId,
        userId: hold.createdBy,
        action: AUDIT_ACTIONS.RESERVATION_CANCELLED,
        entityType: 'Reservation',
        entityId: hold.id,
        changes: {
          before: {
            status: 'PENDING',
            holdExpiresAt: hold.holdExpiresAt,
          },
          after: {
            status: 'CANCELLED',
            cancelledAt: now,
            cancelReason: 'HOLD_EXPIRED',
          },
          reason: 'HOLD_EXPIRED',
        },
        tx,
      });

      if (hold.room) {
        const effectiveStatus = await computeRoomEffectiveStatus(
          hold.room.id,
          hold.hotelId,
          hold.room.status,
          tx
        );
        events.queueRoomStatusTransition({
          hotelId: hold.hotelId,
          roomId: hold.room.id,
          roomNumber: hold.room.roomNumber,
          previousStatus: hold.room.status,
          newStatus: hold.room.status,
          effectiveStatus,
          updatedBy: hold.createdBy,
          reservationId: hold.id,
        });
      }

      cancelledIds.push(hold.id);
    }

    return {
      expiredCount: cancelledIds.length,
      cancelledIds,
    };
  });

  events.flush();
  return result;
}

export function startHoldExpiryJob(): ScheduledTask {
  return cron.schedule('* * * * *', () => {
    expirePendingHolds().catch((err) => {
      console.error('Hold expiry job failed:', err);
    });
  });
}
