import { AxiosInstance } from 'axios';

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

export const createFrontDeskApi = (client: AxiosInstance) => ({
  checkIn: async (reservationId: string, roomId?: string) => {
    const res = await client.post(`/front-desk/check-in/${reservationId}`, roomId ? { roomId } : {});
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
  getArrivals: async (date?: string) => {
    const res = await client.get('/front-desk/arrivals', { params: date ? { date } : {} });
    return res.data?.data ?? res.data;
  },
  getDepartures: async (date?: string) => {
    const res = await client.get('/front-desk/departures', { params: date ? { date } : {} });
    return res.data?.data ?? res.data;
  },
  getInHouse: async () => {
    const res = await client.get('/front-desk/in-house');
    return res.data?.data ?? res.data;
  },
  getRoomRack: async () => {
    const res = await client.get('/front-desk/room-rack');
    return res.data?.data ?? res.data;
  },
});
