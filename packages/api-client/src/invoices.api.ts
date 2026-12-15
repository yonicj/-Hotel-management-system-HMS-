import { AxiosInstance } from 'axios';

export type InvoiceType = 'INVOICE' | 'CREDIT_NOTE';

export interface InvoiceLineItem {
  id: string;
  invoiceId: string;
  sourceChargeId?: string | null;
  creditedLineId?: string | null;
  description: string;
  quantity: number;
  unitPrice: number | string;
  netAmount: number | string;
  taxCode?: string | null;
  taxAmount: number | string;
  businessDate?: string | null;
}

export interface InvoiceItem {
  id: string;
  hotelId: string;
  folioId: string;
  reservationId: string;
  guestId: string;
  invoiceNumber: string;
  type: InvoiceType;
  relatedInvoiceId?: string | null;
  reason?: string | null;
  currency: string;
  subtotal: number | string;
  lodgingTaxAmount: number | string;
  vatAmount: number | string;
  otherTaxAmount: number | string;
  totalAmount: number | string;
  buyerName: string;
  buyerTin?: string | null;
  fiscalReceiptNumber?: string | null;
  fiscalMachineId?: string | null;
  eInvoiceIrn?: string | null;
  issuedBy: string;
  issuedAt: string;
  lines?: InvoiceLineItem[];
  hotel?: {
    id: string;
    name: string;
    address?: string | null;
    city?: string | null;
    country?: string | null;
    phone?: string | null;
    email?: string | null;
    currency: string;
    timezone: string;
  } | null;
  guest?: {
    id: string;
    firstName: string;
    lastName: string;
    email?: string | null;
    phone: string;
    nationality?: string | null;
    idType?: string | null;
    idNumber?: string | null;
  } | null;
  reservation?: {
    id: string;
    confirmationNumber: string;
    checkInDate: string;
    checkOutDate: string;
    status: string;
    room?: {
      id: string;
      roomNumber: string;
      roomType?: { id: string; name: string } | null;
    } | null;
  } | null;
  folio?: {
    id: string;
    folioNumber: string;
    status: string;
    payments?: Array<{
      id: string;
      amount: number | string;
      method: string;
      referenceNumber?: string | null;
      status: string;
      processedAt: string;
    }>;
    refunds?: Array<{
      id: string;
      amount: number | string;
      method: string;
      referenceNumber?: string | null;
      reason: string;
      status: string;
      processedAt: string;
    }>;
  } | null;
  issuedByUser?: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
  } | null;
  relatedInvoice?: {
    id: string;
    invoiceNumber: string;
    type: InvoiceType;
    totalAmount: number | string;
  } | null;
  creditNotes?: Array<{
    id: string;
    invoiceNumber: string;
    type: InvoiceType;
    totalAmount: number | string;
    reason?: string | null;
    issuedAt: string;
  }>;
}

export interface IssueInvoicePayload {
  buyerName?: string;
  buyerTin?: string;
  fiscalReceiptNumber?: string;
  fiscalMachineId?: string;
  eInvoiceIrn?: string;
}

export interface CreateCreditNotePayload {
  reason: string;
  lineIds?: string[];
}

export interface RecordFiscalPayload {
  fiscalReceiptNumber?: string;
  fiscalMachineId?: string;
  eInvoiceIrn?: string;
}

export interface ListInvoicesQuery {
  from?: string;
  to?: string;
  startDate?: string;
  endDate?: string;
  type?: InvoiceType;
  guest?: string;
  guestId?: string;
  number?: string;
  invoiceNumber?: string;
  folioId?: string;
  reservationId?: string;
}

export const createInvoicesApi = (client: AxiosInstance) => ({
  list: async (query?: ListInvoicesQuery): Promise<InvoiceItem[]> => {
    const res = await client.get('/invoices', { params: query });
    return res.data?.data ?? res.data;
  },
  getById: async (id: string): Promise<InvoiceItem> => {
    const res = await client.get(`/invoices/${id}`);
    return res.data?.data ?? res.data;
  },
  issueForFolio: async (
    folioId: string,
    data: IssueInvoicePayload = {}
  ): Promise<InvoiceItem> => {
    const res = await client.post(`/billing/${folioId}/invoices`, data);
    return res.data?.data ?? res.data;
  },
  issueCreditNote: async (
    invoiceId: string,
    data: CreateCreditNotePayload
  ): Promise<InvoiceItem> => {
    const res = await client.post(`/invoices/${invoiceId}/credit-note`, data);
    return res.data?.data ?? res.data;
  },
  recordFiscal: async (
    invoiceId: string,
    data: RecordFiscalPayload
  ): Promise<InvoiceItem> => {
    const res = await client.post(`/invoices/${invoiceId}/fiscal`, data);
    return res.data?.data ?? res.data;
  },
});
