import { AxiosInstance } from 'axios';

export const createAuthApi = (client: AxiosInstance) => ({
  login: async (credentials: any) => {
    const res = await client.post('/auth/login', credentials);
    return res.data;
  },
  refresh: async () => {
    const res = await client.post(
      '/auth/refresh',
      {},
      {
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
        withCredentials: true,
      }
    );
    return res.data;
  },
  logout: async () => {
    const res = await client.post(
      '/auth/logout',
      {},
      {
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
        withCredentials: true,
      }
    );
    return res.data;
  },
  changePassword: async (payload: { currentPassword: string; newPassword: string }) => {
    const res = await client.post('/auth/change-password', payload);
    return res.data;
  },
});
