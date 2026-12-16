import { Prisma } from '@prisma/client';
import { ROLES } from '@ehms/config';
import { ErrorCode } from '@ehms/types';
import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { createPostCommitEventDispatcher } from '../../shared/events/room-status.events';
import { hasOpenMaintenanceReport } from '../../shared/utils/availability';
import {
  attachEffectiveStatus,
  computeRoomEffectiveStatus,
} from '../../shared/utils/effective-status';
import { getHotelToday } from '../../shared/utils/hotel-date';
import { recordAuditLog, AUDIT_ACTIONS } from '../../shared/utils/audit';
import {
  AssignTaskInput,
  CreateTaskInput,
  ListTasksQuery,
  UpdateTaskStatusInput,
} from './housekeeping.schema';

const housekeepingRoomSelect = {
  id: true,
  roomNumber: true,
  status: true,
  floorId: true,
  roomTypeId: true,
  isSmoking: true,
  floor: { select: { id: true, floorNumber: true, name: true } },
  roomType: { select: { id: true, name: true, maxOccupancy: true } },
} as const;

const TASK_PRIORITY_WEIGHT: Record<string, number> = {
  URGENT: 4,
  HIGH: 3,
  NORMAL: 2,
  LOW: 1,
};

async function lockAndLoadTaskForHotel(
  tx: Prisma.TransactionClient,
  taskId: string,
  hotelId: string
) {
  await tx.$queryRawUnsafe(
    `SELECT "id" FROM "housekeeping_tasks" WHERE "id" = $1 FOR UPDATE`,
    taskId
  );

  const task = await tx.housekeepingTask.findFirst({
    where: { id: taskId, room: { hotelId } },
    include: {
      room: { select: housekeepingRoomSelect },
      assignedUser: { select: { id: true, firstName: true, lastName: true, email: true } },
    },
  });
  if (!task) {
    throw new AppError('Task not found', 404, ErrorCode.NOT_FOUND);
  }
  return task;
}

export async function getTasks(
  hotelId: string,
  userId: string,
  userRole: string,
  query: ListTasksQuery = {}
) {
  const scheduledDate = query.date
    ? new Date(`${query.date}T00:00:00.000Z`)
    : (await getHotelToday(hotelId)).todayUtcDate;

  const isHousekeeper = userRole === ROLES.HOUSEKEEPER;

  return prisma.housekeepingTask.findMany({
    where: {
      room: {
        hotelId,
        ...(query.floorId ? { floorId: query.floorId } : {}),
      },
      scheduledDate,
      ...(query.status ? { status: query.status } : {}),
      ...(query.taskType ? { taskType: query.taskType } : {}),
      ...(isHousekeeper
        ? { OR: [{ assignedTo: userId }, { assignedTo: null }] }
        : query.assignedTo
        ? { assignedTo: query.assignedTo }
        : {}),
    },
    include: {
      room: { select: housekeepingRoomSelect },
      assignedUser: { select: { id: true, firstName: true, lastName: true, email: true } },
    },
    orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
  });
}

export async function getTaskById(
  id: string,
  hotelId: string,
  userId?: string,
  userRole?: string
) {
  const task = await prisma.housekeepingTask.findFirst({
    where: { id, room: { hotelId } },
    include: {
      room: true,
      assignedUser: { select: { id: true, firstName: true, lastName: true, email: true } },
    },
  });
  if (!task) throw new AppError('Task not found', 404, ErrorCode.NOT_FOUND);

  if (
    userRole === ROLES.HOUSEKEEPER &&
    task.assignedTo !== null &&
    task.assignedTo !== userId
  ) {
    throw new AppError(
      'You can only view tasks assigned to you or unassigned tasks',
      403,
      ErrorCode.FORBIDDEN
    );
  }

  return task;
}

export async function createTask(
  hotelId: string,
  input: CreateTaskInput,
  userId?: string,
  userRole?: string
) {
  const resolvedUserId = userId || input.assignedTo || 'system';

  if (userRole === ROLES.HOUSEKEEPER && input.taskType === 'STAYOVER_CLEAN') {
    throw new AppError(
      'Only a Hotel Manager or Super Admin can create STAYOVER_CLEAN tasks',
      403,
      ErrorCode.FORBIDDEN
    );
  }

  return prisma.$transaction(async (tx) => {
    const room = await tx.room.findFirst({
      where: { id: input.roomId, hotelId },
      select: { id: true },
    });
    if (!room) {
      throw new AppError('Room not found', 404, ErrorCode.NOT_FOUND);
    }

    if (input.assignedTo) {
      const assignee = await tx.user.findFirst({
        where: { id: input.assignedTo, hotelId },
        select: { id: true, isActive: true },
      });
      if (!assignee) {
        throw new AppError('Assigned user not found', 404, ErrorCode.NOT_FOUND);
      }
      if (!assignee.isActive) {
        throw new AppError('Cannot assign task to an inactive staff member', 409, ErrorCode.CONFLICT);
      }
    }

    const task = await tx.housekeepingTask.create({
      data: {
        roomId: input.roomId,
        assignedTo: input.assignedTo ?? null,
        taskType: input.taskType as any,
        priority: (input.priority as any) ?? 'NORMAL',
        notes: input.notes,
        scheduledDate: new Date(`${input.scheduledDate}T00:00:00.000Z`),
      },
      include: {
        room: { select: housekeepingRoomSelect },
        assignedUser: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });

    await recordAuditLog({
      hotelId,
      userId: resolvedUserId,
      action: AUDIT_ACTIONS.HOUSEKEEPING_TASK_CREATED,
      entityType: 'HousekeepingTask',
      entityId: task.id,
      changes: {
        before: null,
        after: {
          roomId: task.roomId,
          assignedTo: task.assignedTo,
          taskType: task.taskType,
          priority: task.priority,
          status: task.status,
          scheduledDate: input.scheduledDate,
        },
      },
      tx,
    });

    return task;
  });
}

export async function assignTask(
  id: string,
  hotelId: string,
  input: AssignTaskInput,
  actorUserId: string
) {
  return prisma.$transaction(async (tx) => {
    const task = await lockAndLoadTaskForHotel(tx, id, hotelId);

    if (task.status === 'COMPLETED' || task.status === 'VERIFIED') {
      throw new AppError(
        `Cannot assign a task that is already ${task.status}`,
        409,
        ErrorCode.CONFLICT
      );
    }

    if (input.assignedTo !== null) {
      const assignee = await tx.user.findFirst({
        where: { id: input.assignedTo, hotelId },
        select: { id: true, isActive: true },
      });
      if (!assignee) {
        throw new AppError('Assigned user not found', 404, ErrorCode.NOT_FOUND);
      }
      if (!assignee.isActive) {
        throw new AppError('Cannot assign task to an inactive staff member', 409, ErrorCode.CONFLICT);
      }
    }

    const updated = await tx.housekeepingTask.update({
      where: { id },
      data: { assignedTo: input.assignedTo },
      include: {
        room: { select: housekeepingRoomSelect },
        assignedUser: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });

    await recordAuditLog({
      hotelId,
      userId: actorUserId,
      action: AUDIT_ACTIONS.HOUSEKEEPING_TASK_ASSIGNED,
      entityType: 'HousekeepingTask',
      entityId: id,
      changes: {
        before: { assignedTo: task.assignedTo },
        after: { assignedTo: updated.assignedTo },
      },
      tx,
    });

    return updated;
  });
}

export async function claimTask(id: string, hotelId: string, userId: string) {
  return prisma.$transaction(async (tx) => {
    const task = await lockAndLoadTaskForHotel(tx, id, hotelId);

    if (task.status === 'COMPLETED' || task.status === 'VERIFIED') {
      throw new AppError(
        `Cannot claim a task that is already ${task.status}`,
        409,
        ErrorCode.CONFLICT
      );
    }

    if (task.assignedTo !== null) {
      throw new AppError(
        'This task has already been claimed or assigned to another staff member',
        409,
        ErrorCode.CONFLICT
      );
    }

    const updated = await tx.housekeepingTask.update({
      where: { id },
      data: { assignedTo: userId },
      include: {
        room: { select: housekeepingRoomSelect },
        assignedUser: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });

    await recordAuditLog({
      hotelId,
      userId,
      action: AUDIT_ACTIONS.HOUSEKEEPING_TASK_CLAIMED,
      entityType: 'HousekeepingTask',
      entityId: id,
      changes: {
        before: { assignedTo: null },
        after: { assignedTo: userId },
      },
      tx,
    });

    return updated;
  });
}

export async function autoAssignTasks(
  hotelId: string,
  actorUserId: string,
  dateStr?: string
) {
  return prisma.$transaction(async (tx) => {
    const scheduledDate = dateStr
      ? new Date(`${dateStr}T00:00:00.000Z`)
      : (await getHotelToday(hotelId, tx)).todayUtcDate;

    const housekeepers = await tx.user.findMany({
      where: {
        hotelId,
        isActive: true,
        role: { name: ROLES.HOUSEKEEPER },
      },
      select: { id: true, firstName: true, lastName: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });

    if (housekeepers.length === 0) {
      throw new AppError(
        'No active housekeepers available for auto-assignment',
        409,
        ErrorCode.CONFLICT
      );
    }

    const openTasks = await tx.housekeepingTask.findMany({
      where: {
        room: { hotelId },
        scheduledDate,
        status: { in: ['PENDING', 'IN_PROGRESS'] },
      },
      include: {
        room: { select: housekeepingRoomSelect },
      },
      orderBy: [{ createdAt: 'asc' }],
    });

    const loadByHk = new Map<string, number>();
    for (const hk of housekeepers) {
      loadByHk.set(hk.id, 0);
    }
    for (const t of openTasks) {
      if (t.assignedTo && loadByHk.has(t.assignedTo)) {
        loadByHk.set(t.assignedTo, (loadByHk.get(t.assignedTo) ?? 0) + 1);
      }
    }

    const unassigned = openTasks
      .filter((t) => t.assignedTo === null)
      .sort((a, b) => {
        const diff =
          (TASK_PRIORITY_WEIGHT[b.priority] ?? 0) - (TASK_PRIORITY_WEIGHT[a.priority] ?? 0);
        if (diff !== 0) return diff;
        return a.createdAt.getTime() - b.createdAt.getTime();
      });

    if (unassigned.length === 0) {
      return { assignedCount: 0, assignments: [] };
    }

    const assignments = [];
    for (const task of unassigned) {
      await tx.$queryRawUnsafe(
        `SELECT "id" FROM "housekeeping_tasks" WHERE "id" = $1 FOR UPDATE`,
        task.id
      );

      let chosenHk = housekeepers[0];
      let minLoad = loadByHk.get(chosenHk.id) ?? 0;
      for (const hk of housekeepers) {
        const load = loadByHk.get(hk.id) ?? 0;
        if (load < minLoad) {
          chosenHk = hk;
          minLoad = load;
        }
      }

      const updated = await tx.housekeepingTask.update({
        where: { id: task.id },
        data: { assignedTo: chosenHk.id },
        include: {
          room: { select: housekeepingRoomSelect },
          assignedUser: { select: { id: true, firstName: true, lastName: true, email: true } },
        },
      });

      loadByHk.set(chosenHk.id, minLoad + 1);

      await recordAuditLog({
        hotelId,
        userId: actorUserId,
        action: AUDIT_ACTIONS.HOUSEKEEPING_TASK_ASSIGNED,
        entityType: 'HousekeepingTask',
        entityId: task.id,
        changes: {
          before: { assignedTo: null },
          after: { assignedTo: chosenHk.id, autoAssigned: true },
        },
        tx,
      });

      assignments.push(updated);
    }

    return { assignedCount: assignments.length, assignments };
  });
}

export async function updateTaskStatus(
  id: string,
  hotelId: string,
  input: UpdateTaskStatusInput,
  userId?: string,
  userRole?: string
) {
  const events = createPostCommitEventDispatcher();

  const updated = await prisma.$transaction(async (tx) => {
    const task = await lockAndLoadTaskForHotel(tx, id, hotelId);
    const resolvedUserId = userId || task.assignedTo || 'system';

    if (userRole === ROLES.HOUSEKEEPER && task.assignedTo !== userId) {
      throw new AppError(
        'Forbidden: you can only start or complete tasks assigned to you',
        403,
        ErrorCode.FORBIDDEN
      );
    }

    const now = new Date();
    const updateData: Prisma.HousekeepingTaskUpdateInput = {
      status: input.status,
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
    };

    if (input.status === 'IN_PROGRESS') {
      if (task.status !== 'PENDING') {
        throw new AppError(
          `Cannot start task from ${task.status} status`,
          409,
          ErrorCode.CONFLICT
        );
      }
      updateData.startedAt = task.startedAt ?? now;

      if (task.taskType === 'CHECKOUT_CLEAN') {
        const prevRoomStatus = task.room.status;
        if (prevRoomStatus !== 'CLEANING') {
          await tx.room.update({
            where: { id: task.roomId },
            data: { status: 'CLEANING' },
          });

          const effectiveStatus = await computeRoomEffectiveStatus(
            task.roomId,
            hotelId,
            'CLEANING',
            tx
          );

          events.queueRoomStatusTransition({
            hotelId,
            roomId: task.roomId,
            roomNumber: task.room.roomNumber,
            previousStatus: prevRoomStatus,
            newStatus: 'CLEANING',
            effectiveStatus,
            updatedBy: resolvedUserId,
            reservationId: null,
          });

          await recordAuditLog({
            hotelId,
            userId: resolvedUserId,
            action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
            entityType: 'Room',
            entityId: task.roomId,
            changes: {
              before: { status: prevRoomStatus },
              after: { status: 'CLEANING' },
              reason: `CHECKOUT_CLEAN task ${id} started`,
            },
            tx,
          });
        }
      }
    } else if (input.status === 'COMPLETED' || input.status === 'VERIFIED') {
      if (input.status === 'COMPLETED' && (task.status === 'COMPLETED' || task.status === 'VERIFIED')) {
        throw new AppError(
          `Task is already ${task.status}`,
          409,
          ErrorCode.CONFLICT
        );
      }
      updateData.completedAt = task.completedAt ?? now;

      if (task.taskType === 'CHECKOUT_CLEAN' && input.status === 'COMPLETED') {
        if (task.room.status !== 'CLEANING') {
          throw new AppError(
            `Cannot complete CHECKOUT_CLEAN for room ${task.room.roomNumber}: room stored status must be CLEANING (currently ${task.room.status})`,
            409,
            ErrorCode.CONFLICT,
            { roomNumber: task.room.roomNumber, currentRoomStatus: task.room.status }
          );
        }

        const hasMaintenance = await hasOpenMaintenanceReport(tx, task.roomId);
        if (hasMaintenance) {
          throw new AppError(
            `Cannot mark room ${task.room.roomNumber} AVAILABLE while an open maintenance report exists`,
            409,
            ErrorCode.CONFLICT,
            { roomNumber: task.room.roomNumber, openMaintenanceReport: true }
          );
        }

        const prevRoomStatus = task.room.status;
        await tx.room.update({
          where: { id: task.roomId },
          data: { status: 'AVAILABLE' },
        });

        const effectiveStatus = await computeRoomEffectiveStatus(
          task.roomId,
          hotelId,
          'AVAILABLE',
          tx
        );

        events.queueRoomStatusTransition({
          hotelId,
          roomId: task.roomId,
          roomNumber: task.room.roomNumber,
          previousStatus: prevRoomStatus,
          newStatus: 'AVAILABLE',
          effectiveStatus,
          updatedBy: resolvedUserId,
          reservationId: null,
        });

        await recordAuditLog({
          hotelId,
          userId: resolvedUserId,
          action: AUDIT_ACTIONS.ROOM_STATUS_UPDATED,
          entityType: 'Room',
          entityId: task.roomId,
          changes: {
            before: { status: prevRoomStatus },
            after: { status: 'AVAILABLE' },
            reason: `CHECKOUT_CLEAN task ${id} completed`,
          },
          tx,
        });
      }
      // STAYOVER_CLEAN (and non-CHECKOUT_CLEAN tasks) never change room status
    }

    const res = await tx.housekeepingTask.update({
      where: { id },
      data: updateData,
      include: {
        room: { select: housekeepingRoomSelect },
        assignedUser: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });

    await recordAuditLog({
      hotelId,
      userId: resolvedUserId,
      action: AUDIT_ACTIONS.HOUSEKEEPING_TASK_UPDATED,
      entityType: 'HousekeepingTask',
      entityId: id,
      changes: {
        before: {
          status: task.status,
          notes: task.notes,
          startedAt: task.startedAt,
          completedAt: task.completedAt,
        },
        after: {
          status: res.status,
          notes: res.notes,
          startedAt: res.startedAt,
          completedAt: res.completedAt,
        },
      },
      tx,
    });

    return res;
  });

  events.flush();

  return updated;
}

export async function getHousekeepingBoard(
  hotelId: string,
  userId?: string,
  userRole?: string
) {
  const { todayUtcDate } = await getHotelToday(hotelId);
  const taskFilter: Prisma.HousekeepingTaskWhereInput = {
    scheduledDate: todayUtcDate,
    ...(userRole === ROLES.HOUSEKEEPER && userId
      ? { OR: [{ assignedTo: userId }, { assignedTo: null }] }
      : {}),
  };

  const rooms = await prisma.room.findMany({
    where: { hotelId },
    include: {
      roomType: { select: { id: true, name: true, maxOccupancy: true } },
      floor: { select: { id: true, floorNumber: true, name: true } },
      housekeepingTasks: {
        where: taskFilter,
        include: { assignedUser: { select: { id: true, firstName: true, lastName: true } } },
        orderBy: { createdAt: 'desc' },
        take: 1,
      },
    },
    orderBy: [{ floor: { floorNumber: 'asc' } }, { roomNumber: 'asc' }],
  });
  return attachEffectiveStatus(rooms, hotelId);
}
