import { AxiosInstance } from 'axios';

export interface StaffUserItem {
  id: string;
  hotelId: string;
  firstName: string;
  lastName: string;
  email: string;
  roleId: string;
  isActive: boolean;
  mustChangePassword?: boolean;
  lastLogin?: string | null;
  createdAt: string;
  role: {
    id: string;
    name: string;
  };
}

export interface ListUsersResponse {
  users: StaffUserItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface CreateStaffUserPayload {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  roleId: string;
  mustChangePassword?: boolean;
}

export interface UpdateStaffUserPayload {
  firstName?: string;
  lastName?: string;
  email?: string;
  roleId?: string;
  isActive?: boolean;
}

export interface ResetPasswordResponse {
  userId: string;
  email: string;
  mustChangePassword: boolean;
  temporaryPassword: string;
}

export const createUsersApi = (client: AxiosInstance) => ({
  list: async (params?: { page?: number; limit?: number }): Promise<ListUsersResponse> => {
    const res = await client.get('/users', { params });
    const inner = res.data?.data ?? res.data;
    if (Array.isArray(inner)) {
      return {
        users: inner,
        pagination: res.data?.meta ?? {
          page: 1,
          limit: inner.length || 20,
          total: inner.length,
          totalPages: 1,
        },
      };
    }
    return inner;
  },
  create: async (data: CreateStaffUserPayload): Promise<StaffUserItem> => {
    const res = await client.post('/users', data);
    return res.data?.data ?? res.data;
  },
  update: async (id: string, data: UpdateStaffUserPayload): Promise<StaffUserItem> => {
    const res = await client.patch(`/users/${id}`, data);
    return res.data?.data ?? res.data;
  },
  assignRole: async (id: string, roleId: string): Promise<StaffUserItem> => {
    const res = await client.patch(`/users/${id}/role`, { roleId });
    return res.data?.data ?? res.data;
  },
  deactivate: async (id: string): Promise<StaffUserItem> => {
    const res = await client.patch(`/users/${id}/deactivate`);
    return res.data?.data ?? res.data;
  },
  resetPassword: async (id: string): Promise<ResetPasswordResponse> => {
    const res = await client.post(`/users/${id}/reset-password`, {});
    return res.data?.data ?? res.data;
  },
});
