import { AxiosInstance } from 'axios';

export interface CompanionGuestPayload {
  guestId?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  email?: string | null;
  nationality?: string;
  idType?: string;
  idNumber?: string;
  address?: string;
  vipLevel?: string;
}

export interface CheckInPayload {
  roomId?: string;
  overrideEarlyCheckIn?: boolean;
  overrideReason?: string;
  companions?: CompanionGuestPayload[];
  companionGuestIds?: string[];
}

export interface WalkInCheckInPayload {
  guestId?: string;
  guest?: {
    firstName: string;
    lastName: string;
    phone: string;
    email?: string | null;
    nationality?: string;
    idType?: string;
    idNumber?: string;
    address?: string;
    vipLevel?: string;
  };
  companions?: CompanionGuestPayload[];
  companionGuestIds?: string[];
  roomTypeId: string;
  roomId: string;
  checkOutDate: string;
  ratePlanId?: string | null;
  adults?: number;
  children?: number;
  specialRequests?: string | null;
}

export interface CheckOutPayload {
  overrideBalance?: boolean;
  overrideReason?: string;
}

export interface ExtendStayPayload {
  newCheckOutDate: string;
}

export interface ShortenStayPayload {
  newCheckOutDate: string;
  reason?: string;
}

export interface MoveRoomPayload {
  toRoomId: string;
  reason: string;
  keepOldRate?: boolean;
  keepOldRateReason?: string;
}

export interface UndoCheckInPayload {
  reason?: string;
}

export const createFrontDeskApi = (client: AxiosInstance) => ({
  checkIn: async (reservationId: string, roomIdOrPayload?: string | CheckInPayload) => {
    const body =
      typeof roomIdOrPayload === 'string'
        ? { roomId: roomIdOrPayload }
        : (roomIdOrPayload ?? {});
    const res = await client.post(`/front-desk/check-in/${reservationId}`, body);
    return res.data?.data ?? res.data;
  },
  walkIn: async (data: WalkInCheckInPayload) => {
    const res = await client.post('/front-desk/walk-in', data);
    return res.data?.data ?? res.data;
  },
  checkOut: async (reservationId: string, data?: CheckOutPayload) => {
    const res = await client.post(`/front-desk/check-out/${reservationId}`, data ?? {});
    return res.data?.data ?? res.data;
  },
  extendStay: async (reservationId: string, data: ExtendStayPayload) => {
    const res = await client.post(`/front-desk/${reservationId}/extend`, data);
    return res.data?.data ?? res.data;
  },
  shortenStay: async (reservationId: string, data: ShortenStayPayload) => {
    const res = await client.post(`/front-desk/${reservationId}/shorten`, data);
    return res.data?.data ?? res.data;
  },
  moveRoom: async (reservationId: string, data: MoveRoomPayload) => {
    const res = await client.post(`/front-desk/${reservationId}/move`, data);
    return res.data?.data ?? res.data;
  },
  undoCheckIn: async (reservationId: string, data?: UndoCheckInPayload) => {
    const res = await client.post(`/front-desk/${reservationId}/undo-check-in`, data ?? {});
    return res.data?.data ?? res.data;
  },
  getArrivals: async (params?: { date?: string; page?: number; limit?: number }) => {
    const res = await client.get('/front-desk/arrivals', { params: params ?? {} });
    return res.data;
  },
  getDepartures: async (params?: { date?: string; page?: number; limit?: number }) => {
    const res = await client.get('/front-desk/departures', { params: params ?? {} });
    return res.data;
  },
  getInHouse: async (params?: { page?: number; limit?: number }) => {
    const res = await client.get('/front-desk/in-house', { params: params ?? {} });
    return res.data;
  },
  getRoomRack: async () => {
    const res = await client.get('/front-desk/room-rack');
    return res.data?.data ?? res.data;
  },
  getSummary: async () => {
    const res = await client.get('/front-desk/summary');
    return res.data?.data ?? res.data;
  },
});
