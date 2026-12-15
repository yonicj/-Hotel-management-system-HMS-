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

export interface FolioListItem {
  id: string;
  folioNumber: string;
  status: FolioStatus | string;
  reservationId: string;
  confirmationNumber: string;
  reservationStatus: string;
  checkInDate: string | null;
  checkOutDate: string | null;
  roomNumber: string | null;
  roomTypeName: string | null;
  guestName: string;
  guestPhone: string | null;
  totalCharges: number;
  totalPayments: number;
  totalRefunds: number;
  balance: number;
  invoiceCount: number;
  latestInvoiceNumber: string | null;
  latestInvoiceId: string | null;
  createdAt: string;
}

export interface ListFoliosQuery {
  status?: FolioStatus;
  search?: string;
  reservationId?: string;
  page?: number;
  limit?: number;
}

export interface ListFoliosResponse {
  items: FolioListItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface PaymentLedgerItem {
  id: string;
  folioId: string;
  folioNumber: string;
  folioStatus: string;
  reservationId: string;
  confirmationNumber: string;
  guestName: string;
  cashierShiftId?: string | null;
  amount: number;
  refundedAmount: number;
  remainingRefundable: number;
  method: PaymentMethod | string;
  referenceNumber?: string | null;
  status: string;
  processedAt: string;
}

export interface RefundLedgerItem {
  id: string;
  paymentId: string;
  folioId: string;
  folioNumber: string;
  folioStatus: string;
  cashierShiftId?: string | null;
  amount: number;
  method: PaymentMethod | string;
  referenceNumber?: string | null;
  reason: string;
  status: string;
  processedAt: string;
}

export interface ListPaymentsQuery {
  method?: PaymentMethod;
  status?: string;
  search?: string;
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
}

export interface ListPaymentsResponse {
  items: PaymentLedgerItem[];
  refunds: RefundLedgerItem[];
  summaryByMethod: Array<{ method: string; total: number; count: number }>;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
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
  reservation?: {
    id: string;
    confirmationNumber: string;
    status: string;
    checkInDate: string;
    checkOutDate: string;
    room?: { id: string; roomNumber: string } | null;
    roomType?: { id: string; name: string } | null;
    reservationGuests?: Array<{
      guest: {
        id: string;
        firstName: string;
        lastName: string;
        phone: string;
        email?: string | null;
      };
    }>;
  } | null;
  invoices?: Array<{
    id: string;
    invoiceNumber: string;
    type: 'INVOICE' | 'CREDIT_NOTE' | string;
    totalAmount: number | string;
    issuedAt: string;
    relatedInvoiceId?: string | null;
    fiscalReceiptNumber?: string | null;
  }>;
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
  listFolios: async (query?: ListFoliosQuery): Promise<ListFoliosResponse> => {
    const res = await client.get('/billing', { params: query });
    return res.data?.data ?? res.data;
  },
  listPayments: async (query?: ListPaymentsQuery): Promise<ListPaymentsResponse> => {
    const res = await client.get('/billing/payments', { params: query });
    return res.data?.data ?? res.data;
  },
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
