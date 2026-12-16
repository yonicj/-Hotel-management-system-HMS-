import { AxiosInstance } from 'axios';
import { RoomStatus } from './rooms.api';

export type HousekeepingTaskType =
  | 'CHECKOUT_CLEAN'
  | 'STAYOVER_CLEAN'
  | 'TURNDOWN'
  | 'INSPECTION'
  | 'MAINTENANCE';

export type HousekeepingTaskStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'VERIFIED';
export type HousekeepingTaskPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

export interface HousekeepingTaskItem {
  id: string;
  roomId: string;
  assignedTo: string | null;
  taskType: HousekeepingTaskType;
  priority: HousekeepingTaskPriority;
  status: HousekeepingTaskStatus;
  notes?: string | null;
  scheduledDate: string;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
  room?: {
    id: string;
    roomNumber: string;
    status: RoomStatus;
    effectiveStatus?: RoomStatus;
    floorId: string;
    roomTypeId: string;
    isSmoking?: boolean;
    floor?: {
      id: string;
      floorNumber: number;
      name?: string | null;
    };
    roomType?: {
      id: string;
      name: string;
      maxOccupancy?: number;
    };
  };
  assignedUser?: {
    id: string;
    firstName: string;
    lastName: string;
    email?: string;
  } | null;
}

export interface HousekeepingBoardRoom {
  id: string;
  roomNumber: string;
  status: RoomStatus;
  effectiveStatus: RoomStatus;
  floorId: string;
  roomTypeId: string;
  floor?: {
    id: string;
    floorNumber: number;
    name?: string | null;
  };
  roomType?: {
    id: string;
    name: string;
    maxOccupancy?: number;
  };
  housekeepingTasks: HousekeepingTaskItem[];
}

export interface CreateHousekeepingTaskPayload {
  roomId: string;
  assignedTo?: string | null;
  taskType: HousekeepingTaskType;
  priority?: HousekeepingTaskPriority;
  notes?: string;
  scheduledDate: string;
}

export interface AutoAssignTasksResult {
  assignedCount: number;
  assignments: HousekeepingTaskItem[];
}

export const createHousekeepingApi = (client: AxiosInstance) => ({
  getBoard: async (): Promise<HousekeepingBoardRoom[]> => {
    const res = await client.get('/housekeeping/board');
    return res.data?.data ?? res.data;
  },
  getTasks: async (params?: {
    date?: string;
    status?: HousekeepingTaskStatus;
    taskType?: HousekeepingTaskType;
    assignedTo?: string;
    floorId?: string;
  }): Promise<HousekeepingTaskItem[]> => {
    const res = await client.get('/housekeeping/tasks', { params });
    return res.data?.data ?? res.data;
  },
  createTask: async (data: CreateHousekeepingTaskPayload): Promise<HousekeepingTaskItem> => {
    const res = await client.post('/housekeeping/tasks', data);
    return res.data?.data ?? res.data;
  },
  assignTask: async (id: string, assignedTo: string | null): Promise<HousekeepingTaskItem> => {
    const res = await client.patch(`/housekeeping/tasks/${id}/assign`, { assignedTo });
    return res.data?.data ?? res.data;
  },
  autoAssign: async (date?: string): Promise<AutoAssignTasksResult> => {
    const res = await client.post('/housekeeping/tasks/auto-assign', date ? { date } : {});
    return res.data?.data ?? res.data;
  },
  claimTask: async (id: string): Promise<HousekeepingTaskItem> => {
    const res = await client.post(`/housekeeping/tasks/${id}/claim`, {});
    return res.data?.data ?? res.data;
  },
  startTask: async (id: string, notes?: string): Promise<HousekeepingTaskItem> => {
    const res = await client.post(`/housekeeping/tasks/${id}/start`, notes ? { notes } : {});
    return res.data?.data ?? res.data;
  },
  completeTask: async (id: string, notes?: string): Promise<HousekeepingTaskItem> => {
    const res = await client.post(`/housekeeping/tasks/${id}/complete`, notes ? { notes } : {});
    return res.data?.data ?? res.data;
  },
  updateStatus: async (
    id: string,
    status: HousekeepingTaskStatus,
    notes?: string
  ): Promise<HousekeepingTaskItem> => {
    const res = await client.patch(`/housekeeping/tasks/${id}/status`, { status, notes });
    return res.data?.data ?? res.data;
  },
});
