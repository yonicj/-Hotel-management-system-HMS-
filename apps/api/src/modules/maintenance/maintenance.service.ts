import { MaintenanceStatus, Prisma, RoomStatus, TaskPriority } from '@prisma/client';
import { ROLES } from '@ehms/config';
import { ErrorCode } from '@ehms/types';
import { prisma } from '../../config/database';
import { createPostCommitEventDispatcher } from '../../shared/events/room-status.events';
import { AppError } from '../../shared/utils/app-error';
import { AUDIT_ACTIONS, recordAuditLog } from '../../shared/utils/audit';
import {
  AffectedReservationSummary,
  getAffectedReservationsForRoom,
  OPEN_MAINTENANCE_STATUSES,
} from '../../shared/utils/availability';
import { computeRoomEffectiveStatus } from '../../shared/utils/effective-status';
import {
  CreateMaintenanceReportInput,
  ResolveMaintenanceInput,
} from './maintenance.schema';

export interface MaintenanceReportFilters {
  roomId?: string;
  status?: string;
  priority?: string;
}

const maintenanceRoomInclude = {
  include: {
    floor: { select: { id: true, floorNumber: true, name: true } },
    roomType: { select: { id: true, name: true, maxOccupancy: true } },
  },
} as const;

export async function getMaintenanceReports(
  hotelId: string,
  roomIdOrFilters?: string | MaintenanceReportFilters,
  userRole?: string
) {
  const filters: MaintenanceReportFilters =
    typeof roomIdOrFilters === 'string'
      ? { roomId: roomIdOrFilters }
      : roomIdOrFilters || {};

  const statusWhere: Prisma.MaintenanceReportWhereInput = {};
  if (filters.status && filters.status !== 'ALL') {
    if (filters.status === 'OPEN') {
      statusWhere.status = { in: OPEN_MAINTENANCE_STATUSES };
    } else if (['REPORTED', 'IN_PROGRESS', 'RESOLVED', 'CANCELLED'].includes(filters.status)) {
      statusWhere.status = filters.status as MaintenanceStatus;
    }
  }

  const priorityWhere: Prisma.MaintenanceReportWhereInput = {};
  if (
    filters.priority &&
    filters.priority !== 'ALL' &&
    ['LOW', 'NORMAL', 'HIGH', 'URGENT'].includes(filters.priority)
  ) {
    priorityWhere.priority = filters.priority as TaskPriority;
  }

  const reports = await prisma.maintenanceReport.findMany({
    where: {
      room: { hotelId },
      ...(filters.roomId ? { roomId: filters.roomId } : {}),
      ...statusWhere,
      ...priorityWhere,
    },
    include: {
      room: maintenanceRoomInclude,
      reportedByUser: {
        select: { id: true, firstName: true, lastName: true, email: true },
      },
      resolvedByUser: {
        select: { id: true, firstName: true, lastName: true, email: true },
      },
    },
    orderBy: { reportedAt: 'desc' },
  });

  const isHousekeeper = userRole === ROLES.HOUSEKEEPER;
  if (isHousekeeper) {
    return reports.map((r) => ({ ...r, affectedReservations: [] as AffectedReservationSummary[] }));
  }

  // Batch affected reservations once per open-report roomId so Managers/Front Desk can move them
  const openRoomIds = Array.from(
    new Set(
      reports
        .filter((r) => r.status === 'REPORTED' || r.status === 'IN_PROGRESS')
        .map((r) => r.roomId)
    )
  );

  const affectedByRoomId = new Map<string, AffectedReservationSummary[]>();
  await Promise.all(
    openRoomIds.map(async (rId) => {
      affectedByRoomId.set(rId, await getAffectedReservationsForRoom(prisma, hotelId, rId));
    })
  );

  return reports.map((r) => ({
    ...r,
    affectedReservations:
      r.status === 'REPORTED' || r.status === 'IN_PROGRESS'
        ? affectedByRoomId.get(r.roomId) ?? []
        : [],
  }));
}

export async function getMaintenanceReportById(
  id: string,
  hotelId: string,
  userRole?: string
) {
  const report = await prisma.maintenanceReport.findFirst({
    where: { id, room: { hotelId } },
    include: {
      room: maintenanceRoomInclude,
      reportedByUser: {
        select: { id: true, firstName: true, lastName: true, email: true },
      },
      resolvedByUser: {
        select: { id: true, firstName: true, lastName: true, email: true },
      },
    },
  });
  if (!report) {
    throw new AppError('Maintenance report not found', 404, ErrorCode.NOT_FOUND);
  }

  const isHousekeeper = userRole === ROLES.HOUSEKEEPER;
  const isOpen = report.status === 'REPORTED' || report.status === 'IN_PROGRESS';
  const affectedReservations =
    !isHousekeeper && isOpen
      ? await getAffectedReservationsForRoom(prisma, hotelId, report.roomId)
      : [];

  return {
    ...report,
    affectedReservations,
  };
}

export async function createMaintenanceReport(
  hotelId: string,
  data: CreateMaintenanceReportInput,
  userId: string,
  userRole?: string
) {
  const events = createPostCommitEventDispatcher();

  const result = await prisma.$transaction(async (tx) => {
    const initialRoom = await tx.room.findFirst({
      where: { id: data.roomId, hotelId },
      select: { id: true },
    });
    if (!initialRoom) {
      throw new AppError('Room not found', 404, ErrorCode.NOT_FOUND);
    }

    // Lock room row so concurrent reports/resolutions on the same room serialize
    await tx.$queryRawUnsafe(
      `SELECT id FROM rooms WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      initialRoom.id,
      hotelId
    );

    const room = await tx.room.findFirst({
      where: { id: initialRoom.id, hotelId },
      select: {
        id: true,
        roomNumber: true,
        status: true,
        outOfServiceReason: true,
        expectedBackDate: true,
      },
    });
    if (!room) {
      throw new AppError('Room not found', 404, ErrorCode.NOT_FOUND);
    }

    const isOccupied = room.status === 'OCCUPIED';
    const previousRoomStatus: RoomStatus = room.status;
    const blocksRoom = !isOccupied;

    const report = await tx.maintenanceReport.create({
      data: {
        roomId: room.id,
        issueType: data.issueType,
        description: data.description,
        priority: (data.priority || 'NORMAL') as TaskPriority,
        reportedBy: userId,
        previousRoomStatus,
        blocksRoom,
      },
    });

    let currentRoomStatus: RoomStatus = room.status;
    if (!isOccupied && room.status !== 'MAINTENANCE') {
      const updatedRoom = await tx.room.update({
        where: { id: room.id },
        data: {
          status: 'MAINTENANCE',
          ...(room.status === 'OUT_OF_SERVICE'
            ? { outOfServiceReason: null, expectedBackDate: null }
            : {}),
        },
        select: { status: true },
      });
      currentRoomStatus = updatedRoom.status;

      const effectiveStatus = await computeRoomEffectiveStatus(
        room.id,
        hotelId,
        currentRoomStatus,
        tx
      );

      events.queueRoomStatusTransition({
        hotelId,
        roomId: room.id,
        roomNumber: room.roomNumber,
        previousStatus: previousRoomStatus,
        newStatus: currentRoomStatus,
        effectiveStatus,
        updatedBy: userId,
        reservationId: null,
      });

      await recordAuditLog({
        hotelId,
        userId,
        action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
        entityType: 'Room',
        entityId: room.id,
        changes: {
          before: { status: previousRoomStatus },
          after: { status: currentRoomStatus },
          reason: `Maintenance reported: ${data.issueType}`,
          maintenanceReportId: report.id,
        },
        tx,
      });
    }

    const effectiveStatus = await computeRoomEffectiveStatus(
      room.id,
      hotelId,
      currentRoomStatus,
      tx
    );

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.MAINTENANCE_REPORT_CREATED,
      entityType: 'MaintenanceReport',
      entityId: report.id,
      changes: {
        before: null,
        after: {
          roomId: room.id,
          roomNumber: room.roomNumber,
          issueType: report.issueType,
          description: report.description,
          priority: report.priority,
          status: report.status,
          previousRoomStatus: report.previousRoomStatus,
          blocksRoom: report.blocksRoom,
        },
      },
      tx,
    });

    const affectedReservations =
      userRole === ROLES.HOUSEKEEPER
        ? []
        : await getAffectedReservationsForRoom(tx, hotelId, room.id);

    return {
      ...report,
      room: {
        id: room.id,
        roomNumber: room.roomNumber,
        status: currentRoomStatus,
        effectiveStatus,
      },
      affectedReservations,
    };
  });

  events.flush();
  return result;
}

export async function resolveMaintenanceReport(
  id: string,
  hotelId: string,
  userId: string,
  input: ResolveMaintenanceInput
) {
  const notes = input.notes?.trim();
  if (!notes) {
    throw new AppError('Resolution notes are required', 400, ErrorCode.VALIDATION_ERROR);
  }

  const events = createPostCommitEventDispatcher();

  const result = await prisma.$transaction(async (tx) => {
    const lookup = await tx.maintenanceReport.findFirst({
      where: { id, room: { hotelId } },
      select: { id: true, roomId: true },
    });
    if (!lookup) {
      throw new AppError('Maintenance report not found', 404, ErrorCode.NOT_FOUND);
    }

    // Serialize concurrent resolutions / updates on the same room
    await tx.$queryRawUnsafe(
      `SELECT id FROM rooms WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      lookup.roomId,
      hotelId
    );

    const existing = await tx.maintenanceReport.findFirst({
      where: { id, room: { hotelId } },
      include: {
        room: {
          select: {
            id: true,
            roomNumber: true,
            status: true,
            outOfServiceReason: true,
            expectedBackDate: true,
          },
        },
      },
    });
    if (!existing) {
      throw new AppError('Maintenance report not found', 404, ErrorCode.NOT_FOUND);
    }

    if (existing.status === 'RESOLVED' || existing.status === 'CANCELLED') {
      throw new AppError(
        `Maintenance report is already ${existing.status}`,
        409,
        ErrorCode.CONFLICT
      );
    }

    const otherOpenCount = await tx.maintenanceReport.count({
      where: {
        roomId: existing.roomId,
        id: { not: id },
        status: { in: OPEN_MAINTENANCE_STATUSES },
      },
    });

    const previousRoomStatus = existing.room.status;
    let nextRoomStatus: RoomStatus = previousRoomStatus;

    if (otherOpenCount > 0) {
      // Other open reports still exist -> keep MAINTENANCE unless currently OCCUPIED or OUT_OF_SERVICE
      if (previousRoomStatus !== 'OCCUPIED' && previousRoomStatus !== 'OUT_OF_SERVICE') {
        nextRoomStatus = 'MAINTENANCE';
      }
    } else {
      if (previousRoomStatus === 'OCCUPIED') {
        if (input.roomStatus) {
          throw new AppError(
            `Cannot change occupied room ${existing.room.roomNumber} status to ${input.roomStatus} while a guest is checked in`,
            409,
            ErrorCode.CONFLICT
          );
        }
        nextRoomStatus = 'OCCUPIED';
      } else if (previousRoomStatus === 'OUT_OF_SERVICE') {
        nextRoomStatus = input.roomStatus ?? 'OUT_OF_SERVICE';
      } else {
        nextRoomStatus = input.roomStatus ?? 'DIRTY';
      }
    }

    const resolvedAt = new Date();
    const updated = await tx.maintenanceReport.update({
      where: { id },
      data: {
        status: 'RESOLVED',
        resolvedBy: userId,
        resolvedAt,
        resolutionNotes: notes,
      },
      include: {
        reportedByUser: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        resolvedByUser: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
    });

    if (nextRoomStatus !== previousRoomStatus) {
      await tx.room.update({
        where: { id: existing.roomId },
        data: {
          status: nextRoomStatus,
          ...(previousRoomStatus === 'OUT_OF_SERVICE'
            ? { outOfServiceReason: null, expectedBackDate: null }
            : {}),
        },
      });

      const effectiveStatus = await computeRoomEffectiveStatus(
        existing.roomId,
        hotelId,
        nextRoomStatus,
        tx
      );

      events.queueRoomStatusTransition({
        hotelId,
        roomId: existing.roomId,
        roomNumber: existing.room.roomNumber,
        previousStatus: previousRoomStatus,
        newStatus: nextRoomStatus,
        effectiveStatus,
        updatedBy: userId,
        reservationId: null,
      });

      await recordAuditLog({
        hotelId,
        userId,
        action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
        entityType: 'Room',
        entityId: existing.roomId,
        changes: {
          before: { status: previousRoomStatus },
          after: { status: nextRoomStatus },
          reason: notes,
          maintenanceReportId: id,
        },
        tx,
      });
    }

    const finalEffectiveStatus = await computeRoomEffectiveStatus(
      existing.roomId,
      hotelId,
      nextRoomStatus,
      tx
    );

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.MAINTENANCE_REPORT_RESOLVED,
      entityType: 'MaintenanceReport',
      entityId: id,
      changes: {
        before: {
          status: existing.status,
          resolvedBy: existing.resolvedBy,
          resolvedAt: existing.resolvedAt,
          resolutionNotes: existing.resolutionNotes,
        },
        after: {
          status: 'RESOLVED',
          resolvedBy: userId,
          resolvedAt,
          resolutionNotes: notes,
          roomStatus: nextRoomStatus,
          remainingOpenReportsCount: otherOpenCount,
        },
      },
      tx,
    });

    return {
      ...updated,
      room: {
        id: existing.room.id,
        roomNumber: existing.room.roomNumber,
        status: nextRoomStatus,
        effectiveStatus: finalEffectiveStatus,
      },
      remainingOpenReportsCount: otherOpenCount,
    };
  });

  events.flush();
  return result;
}

export async function updateMaintenanceStatus(
  id: string,
  hotelId: string,
  status: MaintenanceStatus,
  userId: string,
  options?: {
    notes?: string;
    roomStatus?: 'DIRTY' | 'AVAILABLE';
    userRole?: string;
  }
) {
  const existing = await getMaintenanceReportById(id, hotelId);

  if (status === 'RESOLVED') {
    const role = options?.userRole;
    const isManagerOrAdmin =
      role === ROLES.HOTEL_MANAGER ||
      role === ROLES.SUPER_ADMIN ||
      role === 'SUPER_ADMIN' ||
      role === 'admin';
    if (!isManagerOrAdmin) {
      throw new AppError(
        `Forbidden: requires role ${ROLES.SUPER_ADMIN} or ${ROLES.HOTEL_MANAGER}`,
        403,
        ErrorCode.FORBIDDEN
      );
    }
    return resolveMaintenanceReport(id, hotelId, userId, {
      notes: options?.notes ?? '',
      roomStatus: options?.roomStatus,
    });
  }

  if (existing.status === 'RESOLVED' || existing.status === 'CANCELLED') {
    throw new AppError(
      `Maintenance report is already ${existing.status}`,
      409,
      ErrorCode.CONFLICT
    );
  }

  const events = createPostCommitEventDispatcher();

  const updated = await prisma.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(
      `SELECT id FROM rooms WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      existing.roomId,
      hotelId
    );

    const res = await tx.maintenanceReport.update({
      where: { id },
      data: {
        status,
        ...(status === 'CANCELLED' && options?.notes?.trim()
          ? { resolutionNotes: options.notes.trim() }
          : {}),
      },
    });

    if (status === 'CANCELLED') {
      const otherOpenCount = await tx.maintenanceReport.count({
        where: {
          roomId: existing.roomId,
          id: { not: id },
          status: { in: OPEN_MAINTENANCE_STATUSES },
        },
      });
      if (otherOpenCount === 0 && existing.room.status === 'MAINTENANCE') {
        const nextStatus: RoomStatus = 'DIRTY';
        await tx.room.update({
          where: { id: existing.roomId },
          data: { status: nextStatus },
        });
        const effectiveStatus = await computeRoomEffectiveStatus(
          existing.roomId,
          hotelId,
          nextStatus,
          tx
        );
        events.queueRoomStatusTransition({
          hotelId,
          roomId: existing.roomId,
          roomNumber: existing.room.roomNumber,
          previousStatus: existing.room.status,
          newStatus: nextStatus,
          effectiveStatus,
          updatedBy: userId,
          reservationId: null,
        });
        await recordAuditLog({
          hotelId,
          userId,
          action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
          entityType: 'Room',
          entityId: existing.roomId,
          changes: {
            before: { status: existing.room.status },
            after: { status: nextStatus },
            reason: options?.notes?.trim() || `Maintenance report ${id} cancelled`,
          },
          tx,
        });
      }
    }

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.MAINTENANCE_STATUS_UPDATED,
      entityType: 'MaintenanceReport',
      entityId: id,
      changes: {
        before: { status: existing.status, resolvedBy: existing.resolvedBy },
        after: { status, resolvedBy: existing.resolvedBy },
      },
      tx,
    });

    return res;
  });

  events.flush();
  return updated;
}
