import { AxiosInstance } from 'axios';
import { RoomStatus } from './rooms.api';

export type MaintenanceReportStatus = 'REPORTED' | 'IN_PROGRESS' | 'RESOLVED' | 'CANCELLED';
export type MaintenancePriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

export interface AffectedReservationItem {
  id: string;
  confirmationNumber: string;
  status: string;
  checkInDate: string;
  checkOutDate: string;
  guest: {
    id: string;
    firstName: string;
    lastName: string;
    fullName: string;
    phone: string;
    email?: string | null;
  } | null;
}

export interface MaintenanceReportItem {
  id: string;
  roomId: string;
  reportedBy: string;
  resolvedBy?: string | null;
  issueType: string;
  description: string;
  priority: MaintenancePriority;
  status: MaintenanceReportStatus;
  previousRoomStatus?: RoomStatus | null;
  blocksRoom: boolean;
  resolutionNotes?: string | null;
  reportedAt: string;
  resolvedAt?: string | null;
  remainingOpenReportsCount?: number;
  room?: {
    id: string;
    roomNumber: string;
    status: RoomStatus;
    effectiveStatus?: RoomStatus;
    floor?: {
      id: string;
      floorNumber: number;
      name?: string | null;
    };
  };
  reportedByUser?: {
    id: string;
    firstName: string;
    lastName: string;
    email?: string;
  } | null;
  resolvedByUser?: {
    id: string;
    firstName: string;
    lastName: string;
    email?: string;
  } | null;
  affectedReservations?: AffectedReservationItem[];
}

export interface CreateMaintenanceReportPayload {
  roomId: string;
  issueType: string;
  description: string;
  priority?: MaintenancePriority;
}

export interface ResolveMaintenanceReportPayload {
  notes: string;
  roomStatus?: 'DIRTY' | 'AVAILABLE';
}

export const createMaintenanceApi = (client: AxiosInstance) => ({
  getAll: async (params?: {
    roomId?: string;
    status?: MaintenanceReportStatus | 'OPEN' | 'ALL';
    priority?: MaintenancePriority | 'ALL';
  }): Promise<MaintenanceReportItem[]> => {
    const res = await client.get('/maintenance', { params });
    return res.data?.data ?? res.data;
  },
  getById: async (id: string): Promise<MaintenanceReportItem> => {
    const res = await client.get(`/maintenance/${id}`);
    return res.data?.data ?? res.data;
  },
  create: async (data: CreateMaintenanceReportPayload): Promise<MaintenanceReportItem> => {
    const res = await client.post('/maintenance', data);
    return res.data?.data ?? res.data;
  },
  resolve: async (
    id: string,
    data: ResolveMaintenanceReportPayload
  ): Promise<MaintenanceReportItem> => {
    const res = await client.patch(`/maintenance/${id}/resolve`, data);
    return res.data?.data ?? res.data;
  },
  updateStatus: async (
    id: string,
    status: MaintenanceReportStatus,
    notes?: string
  ): Promise<MaintenanceReportItem> => {
    const res = await client.patch(`/maintenance/${id}/status`, { status, notes });
    return res.data?.data ?? res.data;
  },
});
