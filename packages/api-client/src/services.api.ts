import { AxiosInstance } from 'axios';

export interface ServiceItem {
  id: string;
  hotelId: string;
  name: string;
  category: string;
  unitPrice: number | string;
  isTaxable: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface CreateServicePayload {
  name: string;
  category: string;
  unitPrice: number;
  isTaxable?: boolean;
  isActive?: boolean;
}

export type UpdateServicePayload = Partial<CreateServicePayload>;

export interface ListServicesQuery {
  category?: string;
  isActive?: boolean;
  search?: string;
}

export type ServiceOrderStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'POSTED'
  | 'COMPLETED'
  | 'CANCELLED';

export interface ServiceOrderItem {
  id: string;
  reservationId: string;
  folioId: string;
  serviceId: string;
  folioChargeId?: string | null;
  quantity: number;
  unitPrice: number | string;
  totalAmount: number | string;
  status: ServiceOrderStatus | string;
  notes?: string | null;
  cancelReason?: string | null;
  cancelledAt?: string | null;
  orderedBy: string;
  orderedAt: string;
  service?: ServiceItem;
}

export interface CreateServiceOrderPayload {
  reservationId: string;
  serviceId: string;
  quantity: number;
  notes?: string;
}

export interface CancelServiceOrderPayload {
  reason: string;
}

export interface ListServiceOrdersQuery {
  reservation?: string;
  reservationId?: string;
  date?: string;
  status?: ServiceOrderStatus;
}

export const createServicesApi = (client: AxiosInstance) => ({
  list: async (query?: ListServicesQuery): Promise<ServiceItem[]> => {
    const res = await client.get('/services', { params: query });
    return res.data?.data ?? res.data;
  },
  getById: async (id: string): Promise<ServiceItem> => {
    const res = await client.get(`/services/${id}`);
    return res.data?.data ?? res.data;
  },
  create: async (data: CreateServicePayload): Promise<ServiceItem> => {
    const res = await client.post('/services', data);
    return res.data?.data ?? res.data;
  },
  update: async (id: string, data: UpdateServicePayload): Promise<ServiceItem> => {
    const res = await client.patch(`/services/${id}`, data);
    return res.data?.data ?? res.data;
  },
  deactivate: async (id: string): Promise<ServiceItem> => {
    const res = await client.patch(`/services/${id}/deactivate`);
    return res.data?.data ?? res.data;
  },
});

export const createServiceOrdersApi = (client: AxiosInstance) => ({
  list: async (query?: ListServiceOrdersQuery): Promise<ServiceOrderItem[]> => {
    const res = await client.get('/service-orders', { params: query });
    return res.data?.data ?? res.data;
  },
  getById: async (id: string): Promise<ServiceOrderItem> => {
    const res = await client.get(`/service-orders/${id}`);
    return res.data?.data ?? res.data;
  },
  create: async (data: CreateServiceOrderPayload): Promise<ServiceOrderItem> => {
    const res = await client.post('/service-orders', data);
    return res.data?.data ?? res.data;
  },
  cancel: async (id: string, data: CancelServiceOrderPayload): Promise<ServiceOrderItem> => {
    const res = await client.post(`/service-orders/${id}/cancel`, data);
    return res.data?.data ?? res.data;
  },
});
