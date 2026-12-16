import { AxiosInstance } from 'axios';

export type NightAuditStatusType =
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'COMPLETED_WITH_ERRORS';

export interface NightAuditSummaryDetails {
  auditDate?: string;
  roomsOccupied?: number;
  roomRevenueNet?: number;
  taxes?: number;
  postedCharges?: number;
  skippedDuplicates?: number;
  noShowsMarked?: number;
  noShows?: {
    count: number;
    items: Array<{
      reservationId: string;
      confirmationNumber: string;
      guestName: string | null;
      previousStatus: string;
      feeNetAmount: number;
      feeTotalWithTax: number;
      depositPaid: number;
      balance: number;
      folioStatus: string;
    }>;
  };
  overstays?: {
    count: number;
    items: Array<{
      reservationId: string;
      confirmationNumber: string;
      roomId: string | null;
      roomNumber: string | null;
      guestName: string | null;
      checkInDate: string;
      checkOutDate: string;
    }>;
  };
  paymentsByMethod?: Record<string, { count: number; total: number }>;
  totalPayments?: number;
  openCashierShiftsCount?: number;
  openCashierShifts?: Array<{
    id: string;
    userId: string;
    staffName: string;
    openedAt: string;
  }>;
  openShiftsWarning?: string | null;
  errors?: Array<{
    reservationId: string;
    confirmationNumber?: string;
    step: string;
    reason: string;
  }>;
  error?: string;
}

export interface NightAuditLogItem {
  id: string;
  hotelId: string;
  auditDate: string;
  status: NightAuditStatusType;
  totalRoomsOccupied: number;
  totalRevenue: number | string;
  details?: NightAuditSummaryDetails | null;
  runBy: string;
  completedAt?: string | null;
}

export interface NightAuditPreChecks {
  targetAuditDate: string;
  openShiftsCount: number;
  openShifts: Array<{
    id: string;
    userId: string;
    staffName: string;
    staffEmail: string | null;
    openedAt: string;
    openingFloat: number;
  }>;
  overstaysCount: number;
  overstays: Array<{
    reservationId: string;
    confirmationNumber: string;
    roomNumber: string | null;
    guestName: string | null;
    checkInDate: string;
    checkOutDate: string;
  }>;
  unconfirmedArrivalsCount: number;
  unconfirmedArrivals: Array<{
    reservationId: string;
    confirmationNumber: string;
    status: string;
    roomNumber: string | null;
    roomTypeName: string | null;
    guestName: string | null;
    checkInDate: string;
    checkOutDate: string;
  }>;
}

export interface NightAuditStatusResponse {
  hotelToday: string;
  goLiveDate: string | null;
  lastCompletedAuditDate: string | null;
  lastCompletedAudit: NightAuditLogItem | null;
  nextPendingAuditDate: string | null;
  auditPending: boolean;
  pendingMessage: string | null;
  todayAuditLog: NightAuditLogItem | null;
  nextAuditLog: NightAuditLogItem | null;
  preChecks?: NightAuditPreChecks;
}

export const createNightAuditApi = (client: AxiosInstance) => ({
  getStatus: async (): Promise<NightAuditStatusResponse> => {
    const res = await client.get('/night-audit/status');
    return res.data?.data ?? res.data;
  },
  getHistory: async (): Promise<NightAuditLogItem[]> => {
    const res = await client.get('/night-audit/history');
    return res.data?.data ?? res.data;
  },
  run: async (auditDate?: string): Promise<NightAuditLogItem> => {
    const res = await client.post('/night-audit/run', auditDate ? { auditDate } : {});
    return res.data?.data ?? res.data;
  },
});
