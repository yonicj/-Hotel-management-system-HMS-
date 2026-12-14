import type { RoomStatus } from '@ehms/api-client';

export interface FrontDeskGuestSummary {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  phone: string;
  email?: string | null;
  idType?: string | null;
  idNumber?: string | null;
  nationality?: string | null;
  vipLevel?: string;
}

export interface FrontDeskRoomRef {
  id: string;
  roomNumber: string;
  status: RoomStatus;
  effectiveStatus?: RoomStatus;
}

export interface FrontDeskRoomTypeRef {
  id: string;
  name: string;
  baseRate: number | string;
}

export interface FrontDeskArrivalItem {
  id: string;
  confirmationNumber: string;
  status: 'PENDING' | 'CONFIRMED' | string;
  checkInDate: string;
  checkOutDate: string;
  nights: number;
  guest: FrontDeskGuestSummary | null;
  guestName: string | null;
  guestPhone: string | null;
  room: FrontDeskRoomRef | null;
  roomType: FrontDeskRoomTypeRef | null;
  depositPaid: number;
  balance: number;
  totalAmount: number;
}

export interface FrontDeskDepartureItem {
  id: string;
  confirmationNumber: string;
  status: string;
  checkInDate: string;
  checkOutDate: string;
  departureDate: string;
  nights: number;
  guest: FrontDeskGuestSummary | null;
  guestName: string | null;
  guestPhone: string | null;
  room: FrontDeskRoomRef | null;
  roomType: FrontDeskRoomTypeRef | null;
  totalCharges: number;
  depositPaid: number;
  balance: number;
  openFoliosCount: number;
}

export interface FrontDeskInHouseItem extends FrontDeskDepartureItem {
  actualCheckIn?: string | null;
  hasOpenMaintenance: boolean;
}

export interface RoomRackRoomItem {
  id: string;
  roomNumber: string;
  floorId: string;
  roomTypeId: string;
  isSmoking: boolean;
  roomType: {
    id: string;
    name: string;
    baseRate: number;
    maxOccupancy: number;
  };
  status: RoomStatus;
  effectiveStatus: RoomStatus;
  currentReservationId?: string | null;
  currentStay?: {
    reservationId: string;
    confirmationNumber: string;
    checkInDate: string;
    checkOutDate: string;
  } | null;
  currentGuest: {
    id: string;
    firstName: string;
    lastName: string;
    fullName: string;
    phone: string;
  } | null;
  departureDate: string | null;
  nextArrival: {
    reservationId: string;
    confirmationNumber: string;
    arrivalDate: string;
    status: string;
    guestName: string | null;
  } | null;
  hasOpenMaintenance: boolean;
  openHousekeepingTaskStatus: 'PENDING' | 'IN_PROGRESS' | string | null;
}

export interface FloorRoomRackGroup {
  floorId: string;
  floorNumber: number;
  floorName: string | null;
  rooms: RoomRackRoomItem[];
}

export interface FrontDeskSummary {
  date: string;
  arrivals: number;
  departures: number;
  inHouse: number;
  roomsByEffectiveStatus: Record<RoomStatus, number>;
  roomsToClean: number;
  oldestUnauditedNightDate: string | null;
}

export interface FrontDeskPaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface FrontDeskPaginatedResponse<T> {
  success: boolean;
  data: T[];
  pagination: FrontDeskPaginationMeta;
}

export type RoomDrawerTab = 'folio' | 'extend' | 'move' | 'checkout';

export interface RoomDrawerSelection {
  roomId?: string;
  roomNumber?: string;
  reservationId?: string | null;
  initialTab?: RoomDrawerTab;
  rackRoom?: RoomRackRoomItem | null;
}
