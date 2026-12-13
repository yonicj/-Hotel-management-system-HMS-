import {
  RoomStatusChangedEventPayload,
  RoomStatusUpdatedEventPayload,
  SOCKET_EVENTS,
} from '@ehms/types';
import { getIO } from '../../config/socket';

export type RoomStatusUpdatedPayload = RoomStatusUpdatedEventPayload;
export type RoomStatusChangedPayload = RoomStatusChangedEventPayload;

export function emitRoomStatusUpdated(
  hotelId: string,
  payload: RoomStatusUpdatedEventPayload
): void {
  try {
    getIO().to(`hotel:${hotelId}`).emit(SOCKET_EVENTS.ROOM_STATUS_UPDATED, payload);
  } catch {
    // Socket not yet initialised — safe to ignore during startup
  }
}

export function emitRoomStatusChanged(
  payload: RoomStatusChangedEventPayload
): void {
  try {
    getIO().to(`hotel:${payload.hotelId}`).emit(SOCKET_EVENTS.ROOM_STATUS_CHANGED, payload);
  } catch {
    // Socket not yet initialised — safe to ignore during startup
  }
}

type QueuedEmit = () => void;

/**
 * Buffers Socket.IO emissions recorded during a database transaction so nothing
 * is emitted until the transaction commits cleanly.
 */
export class PostCommitEventDispatcher {
  private readonly queue: QueuedEmit[] = [];

  defer(fn: QueuedEmit): void {
    this.queue.push(fn);
  }

  queueRoomStatusTransition(params: {
    hotelId: string;
    roomId: string;
    roomNumber: string;
    previousStatus: RoomStatusChangedEventPayload['previousStatus'];
    newStatus: RoomStatusChangedEventPayload['newStatus'];
    effectiveStatus: RoomStatusChangedEventPayload['effectiveStatus'];
    updatedBy: string;
    reservationId?: string | null;
  }): void {
    const updatedAt = new Date().toISOString();
    this.defer(() => {
      emitRoomStatusUpdated(params.hotelId, {
        roomId: params.roomId,
        roomNumber: params.roomNumber,
        status: params.newStatus,
        effectiveStatus: params.effectiveStatus,
        updatedBy: params.updatedBy,
        updatedAt,
      });
      emitRoomStatusChanged({
        hotelId: params.hotelId,
        roomId: params.roomId,
        roomNumber: params.roomNumber,
        previousStatus: params.previousStatus,
        newStatus: params.newStatus,
        effectiveStatus: params.effectiveStatus,
        reservationId: params.reservationId ?? null,
      });
    });
  }

  flush(): void {
    const pending = this.queue.splice(0, this.queue.length);
    for (const emit of pending) {
      emit();
    }
  }
}

export function createPostCommitEventDispatcher(): PostCommitEventDispatcher {
  return new PostCommitEventDispatcher();
}
