import { RoomStatus } from './room';

export interface RoomStatusChangedEventPayload {
  hotelId: string;
  roomId: string;
  roomNumber: string;
  previousStatus: RoomStatus;
  newStatus: RoomStatus;
  effectiveStatus: RoomStatus;
  reservationId?: string | null;
}

export interface RoomStatusUpdatedEventPayload {
  roomId: string;
  roomNumber: string;
  status: RoomStatus;
  effectiveStatus: RoomStatus;
  updatedBy: string;
  updatedAt: string;
}
