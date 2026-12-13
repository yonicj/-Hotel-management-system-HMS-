import { prisma } from '../../config/database';
import { AppError } from '../../shared/utils/app-error';
import { ErrorCode } from '@ehms/types';
import { createPostCommitEventDispatcher } from '../../shared/events/room-status.events';
import {
  attachEffectiveStatus,
  computeRoomEffectiveStatus,
} from '../../shared/utils/effective-status';
import { getHotelToday } from '../../shared/utils/hotel-date';
import { recordAuditLog, AUDIT_ACTIONS } from '../../shared/utils/audit';
import { CreateTaskInput, UpdateTaskStatusInput } from './housekeeping.schema';

export async function getTasks(hotelId: string, date?: string) {
  const scheduledDate = date ? new Date(date) : (await getHotelToday(hotelId)).todayUtcDate;
  return prisma.housekeepingTask.findMany({
    where: {
      room: { hotelId },
      scheduledDate,
    },
    include: {
      room: { include: { roomType: true } },
      assignedUser: { select: { id: true, firstName: true, lastName: true } },
    },
    orderBy: { priority: 'asc' },
  });
}

export async function getTaskById(id: string, hotelId: string) {
  const task = await prisma.housekeepingTask.findFirst({
    where: { id, room: { hotelId } },
    include: { room: true, assignedUser: true },
  });
  if (!task) throw new AppError('Task not found', 404, ErrorCode.NOT_FOUND);
  return task;
}

export async function createTask(hotelId: string, input: CreateTaskInput, userId?: string) {
  const resolvedUserId = userId || input.assignedTo || 'system';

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
        select: { id: true },
      });
      if (!assignee) {
        throw new AppError('Assigned user not found', 404, ErrorCode.NOT_FOUND);
      }
    }

    const task = await tx.housekeepingTask.create({
      data: {
        roomId: input.roomId,
        assignedTo: input.assignedTo ?? null,
        taskType: input.taskType as any,
        priority: (input.priority as any) ?? 'NORMAL',
        notes: input.notes,
        scheduledDate: new Date(input.scheduledDate),
      },
      include: { room: true, assignedUser: true },
    });

    await recordAuditLog({
      hotelId,
      userId: resolvedUserId,
      action: AUDIT_ACTIONS.HOUSEKEEPING_TASK_CREATED,
      entityType: 'HousekeepingTask',
      entityId: task.id,
      changes: {
        roomId: task.roomId,
        assignedTo: task.assignedTo,
        taskType: task.taskType,
        priority: task.priority,
        status: task.status,
        scheduledDate: input.scheduledDate,
      },
      tx,
    });

    return task;
  });
}

export async function updateTaskStatus(
  id: string,
  hotelId: string,
  input: UpdateTaskStatusInput,
  userId?: string
) {
  const task = await getTaskById(id, hotelId);
  const resolvedUserId = userId || task.assignedTo || 'system';

  const data: any = { status: input.status };
  if (input.notes) data.notes = input.notes;
  if (input.status === 'IN_PROGRESS') data.startedAt = new Date();
  if (input.status === 'COMPLETED' || input.status === 'VERIFIED') {
    data.completedAt = new Date();
  }

  const events = createPostCommitEventDispatcher();

  const updated = await prisma.$transaction(async (tx) => {
    const res = await tx.housekeepingTask.update({
      where: { id },
      data,
      include: { room: true },
    });

    await recordAuditLog({
      hotelId,
      userId: resolvedUserId,
      action: AUDIT_ACTIONS.HOUSEKEEPING_TASK_UPDATED,
      entityType: 'HousekeepingTask',
      entityId: id,
      changes: {
        before: { status: task.status, notes: task.notes },
        after: { status: input.status, notes: input.notes ?? task.notes },
      },
      tx,
    });

    if (input.status === 'COMPLETED' || input.status === 'VERIFIED') {
      const prevRoomStatus = task.room.status;
      await tx.room.update({ where: { id: task.roomId }, data: { status: 'AVAILABLE' } });

      const effectiveStatus = await computeRoomEffectiveStatus(task.roomId, hotelId, 'AVAILABLE', tx);
      events.queueRoomStatusTransition({
        hotelId,
        roomId: task.roomId,
        roomNumber: res.room.roomNumber,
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
          reason: `Housekeeping task ${input.status.toLowerCase()}`,
        },
        tx,
      });
    }

    return res;
  });

  events.flush();

  return updated;
}

export async function getHousekeepingBoard(hotelId: string) {
  const { todayUtcDate } = await getHotelToday(hotelId);
  const rooms = await prisma.room.findMany({
    where: { hotelId },
    include: {
      roomType: true,
      floor: true,
      housekeepingTasks: {
        where: { scheduledDate: todayUtcDate },
        include: { assignedUser: { select: { id: true, firstName: true, lastName: true } } },
        orderBy: { createdAt: 'desc' },
        take: 1,
      },
    },
    orderBy: [{ floor: { floorNumber: 'asc' } }, { roomNumber: 'asc' }],
  });
  return attachEffectiveStatus(rooms, hotelId);
}
