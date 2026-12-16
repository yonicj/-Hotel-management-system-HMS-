import { AxiosInstance } from 'axios';

export interface AuditLogEntryItem {
  id: string;
  hotelId: string | null;
  userId: string;
  action: string;
  entityType: string;
  entityId: string;
  changes: Record<string, unknown> | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
  createdAt: string;
  user?: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
  } | null;
}

export interface AuditLogPagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ListAuditLogsParams {
  page?: number;
  limit?: number;
  userId?: string;
  entityType?: string;
  entityId?: string;
  action?: string;
  from?: string;
  to?: string;
}

export const createAuditLogsApi = (client: AxiosInstance) => ({
  list: async (
    params?: ListAuditLogsParams
  ): Promise<{ items: AuditLogEntryItem[]; pagination: AuditLogPagination }> => {
    const res = await client.get('/audit-logs', { params });
    const items = (res.data?.data ?? []) as AuditLogEntryItem[];
    const pagination = (res.data?.pagination ?? {
      page: params?.page ?? 1,
      limit: params?.limit ?? 50,
      total: items.length,
      totalPages: 1,
    }) as AuditLogPagination;
    return { items, pagination };
  },
  exportCsv: async (params?: Omit<ListAuditLogsParams, 'page' | 'limit'>): Promise<string> => {
    const res = await client.get('/audit-logs', {
      params: { ...params, format: 'csv' },
      responseType: 'text',
    });
    return typeof res.data === 'string' ? res.data : String(res.data);
  },
});
