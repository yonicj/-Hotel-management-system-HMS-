import { AxiosInstance } from 'axios';

export type CashierShiftStatus = 'OPEN' | 'CLOSED';

export interface ShiftMethodSummary {
  method: string;
  paymentsTotal: number;
  paymentsCount: number;
  refundsTotal: number;
  refundsCount: number;
  netTotal: number;
}

export interface CashierShiftItem {
  id: string;
  hotelId: string;
  userId: string;
  openedAt: string;
  closedAt?: string | null;
  openingFloat: number | string;
  expectedCash?: number | string | null;
  actualCash?: number | string | null;
  variance?: number | string | null;
  status: CashierShiftStatus;
  notes?: string | null;
  cashPaymentsTotal?: number;
  cashRefundsTotal?: number;
  totalsByMethod?: ShiftMethodSummary[];
  user?: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
  };
  _count?: {
    payments: number;
    refunds: number;
  };
}

export interface OpenShiftPayload {
  openingFloat: number;
  notes?: string;
}

export interface CloseShiftPayload {
  actualCash: number;
  notes?: string;
}

export interface ListShiftsQuery {
  status?: CashierShiftStatus;
  userId?: string;
}

export const createCashierShiftsApi = (client: AxiosInstance) => ({
  list: async (query?: ListShiftsQuery): Promise<CashierShiftItem[]> => {
    const res = await client.get('/cashier-shifts', { params: query });
    return res.data?.data ?? res.data;
  },
  getCurrent: async (): Promise<CashierShiftItem | null> => {
    const res = await client.get('/cashier-shifts/current');
    return res.data?.data ?? null;
  },
  open: async (data: OpenShiftPayload): Promise<CashierShiftItem> => {
    const res = await client.post('/cashier-shifts/open', data);
    return res.data?.data ?? res.data;
  },
  close: async (id: string, data: CloseShiftPayload): Promise<CashierShiftItem> => {
    const res = await client.post(`/cashier-shifts/${id}/close`, data);
    return res.data?.data ?? res.data;
  },
});
