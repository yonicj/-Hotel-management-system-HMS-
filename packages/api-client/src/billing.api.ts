import { AxiosInstance } from 'axios';

export type FolioStatus = 'OPEN' | 'CLOSED';
export type ChargeType =
  | 'ROOM_RATE'
  | 'FNB'
  | 'MINIBAR'
  | 'LAUNDRY'
  | 'TAX'
  | 'SERVICE_CHARGE'
  | 'MISC'
  | 'CANCELLATION_FEE'
  | 'NO_SHOW_FEE';

export type PaymentMethod =
  | 'CASH'
  | 'CREDIT_CARD'
  | 'DEBIT_CARD'
  | 'BANK_TRANSFER'
  | 'TELEBIRR'
  | 'CBE_BIRR'
  | 'VOUCHER';

export interface FolioChargeItem {
  id: string;
  folioId: string;
  chargeType: ChargeType | string;
  description: string;
  amount: number | string;
  quantity: number;
  unitPrice: number | string;
  businessDate?: string | null;
  taxable?: boolean;
  reversesChargeId?: string | null;
  parentChargeId?: string | null;
  postingKey?: string | null;
  postedAt: string;
}

export interface FolioPaymentItem {
  id: string;
  folioId: string;
  reservationId: string;
  cashierShiftId?: string | null;
  amount: number | string;
  method: PaymentMethod | string;
  referenceNumber?: string | null;
  status: string;
  processedAt: string;
  warnings?: string[];
}

export interface FolioRefundItem {
  id: string;
  paymentId: string;
  folioId: string;
  cashierShiftId?: string | null;
  amount: number | string;
  method: PaymentMethod | string;
  referenceNumber?: string | null;
  reason: string;
  status: string;
  processedAt: string;
}

export interface FolioDetail {
  id: string;
  reservationId: string;
  folioNumber: string;
  status: FolioStatus | string;
  createdAt: string;
  charges: FolioChargeItem[];
  payments: FolioPaymentItem[];
  refunds: FolioRefundItem[];
  totalCharges: number;
  totalPayments: number;
  totalRefunds: number;
  balance: number;
}

export interface AddChargePayload {
  chargeType: ChargeType | string;
  description: string;
  quantity: number;
  unitPrice: number;
  businessDate?: string;
  taxable?: boolean;
}

export interface AddPaymentPayload {
  amount: number;
  method: PaymentMethod | string;
  referenceNumber?: string;
}

export interface AddRefundPayload {
  paymentId: string;
  amount: number;
  method: PaymentMethod | string;
  referenceNumber?: string;
  reason: string;
}

export interface CloseFolioPayload {
  overrideBalance?: boolean;
  overrideReason?: string;
}

export interface ReverseChargePayload {
  reason: string;
}

export interface ReverseChargeResult extends FolioChargeItem {
  childReversals?: FolioChargeItem[];
}

export const createBillingApi = (client: AxiosInstance) => ({
  getFolio: async (folioId: string): Promise<FolioDetail> => {
    const res = await client.get(`/billing/${folioId}`);
    return res.data?.data ?? res.data;
  },
  getInvoice: async (folioId: string): Promise<FolioDetail> => {
    const res = await client.get(`/billing/${folioId}/invoice`);
    return res.data?.data ?? res.data;
  },
  addCharge: async (folioId: string, data: AddChargePayload): Promise<FolioChargeItem> => {
    const res = await client.post(`/billing/${folioId}/charges`, data);
    return res.data?.data ?? res.data;
  },
  addPayment: async (folioId: string, data: AddPaymentPayload): Promise<FolioPaymentItem> => {
    const res = await client.post(`/billing/${folioId}/payments`, data);
    return res.data?.data ?? res.data;
  },
  addRefund: async (folioId: string, data: AddRefundPayload): Promise<FolioRefundItem> => {
    const res = await client.post(`/billing/${folioId}/refunds`, data);
    return res.data?.data ?? res.data;
  },
  closeFolio: async (folioId: string, data?: CloseFolioPayload) => {
    const res = await client.post(`/billing/${folioId}/close`, data ?? {});
    return res.data?.data ?? res.data;
  },
  reverseCharge: async (
    folioId: string,
    chargeId: string,
    data: ReverseChargePayload
  ): Promise<ReverseChargeResult> => {
    const res = await client.post(`/billing/${folioId}/charges/${chargeId}/reverse`, data);
    return res.data?.data ?? res.data;
  },
});
