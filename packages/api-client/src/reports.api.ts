import { AxiosInstance } from 'axios';

export interface ReportDefinitions {
  occupancyPercent: string;
  adr: string;
  revpar: string;
  revenueSource: string;
}

export interface OccupancyDailyRow {
  date: string;
  roomsSold: number;
  roomsAvailable: number;
  occupancyPercent: number;
  roomRevenueNet: number;
  adr: number;
  revpar: number;
}

export interface OccupancyReportResponse {
  from: string;
  to: string;
  definitions: ReportDefinitions;
  summary: {
    daysCount: number;
    activeRoomsCount: number;
    totalRoomNightsSold: number;
    totalRoomNightsAvailable: number;
    occupancyPercent: number;
    totalRoomRevenueNet: number;
    adr: number;
    revpar: number;
  };
  daily: OccupancyDailyRow[];
}

export interface RevenueDayRow {
  date: string;
  roomRevenueNet: number;
  otherNetRevenue: number;
  totalNetRevenue: number;
  taxAmount: number;
  grossRevenue: number;
  paymentsCollected: number;
  refundsIssued: number;
  netCashflow: number;
}

export interface RevenueCategoryRow {
  category: string;
  entryCount: number;
  amount: number;
}

export interface RevenuePaymentMethodRow {
  method: string;
  paymentsCount: number;
  paymentsTotal: number;
  refundsCount: number;
  refundsTotal: number;
  netCollected: number;
}

export interface RevenueReportResponse {
  from: string;
  to: string;
  definitions: ReportDefinitions;
  summary: {
    totalRoomRevenueNet: number;
    totalNonRoomNetRevenue: number;
    totalNetRevenue: number;
    totalTax: number;
    totalGrossRevenue: number;
    totalPaymentsCollected: number;
    totalRefundsIssued: number;
    netPaymentsCollected: number;
  };
  byDay: RevenueDayRow[];
  byChargeCategory: RevenueCategoryRow[];
  byPaymentMethod: RevenuePaymentMethodRow[];
}

export interface TaxReportBreakdownRow {
  taxCode: string;
  lineCount: number;
  invoiceTaxAmount: number;
  creditNoteTaxAmount: number;
  netTaxAmount: number;
}

export interface TaxReportDocumentRow {
  id: string;
  invoiceNumber: string;
  type: 'INVOICE' | 'CREDIT_NOTE' | string;
  issuedAt: string;
  buyerName: string;
  subtotal: number;
  lodgingTaxAmount: number;
  vatAmount: number;
  otherTaxAmount: number;
  totalAmount: number;
}

export interface TaxReportResponse {
  from: string | null;
  to: string | null;
  folioId: string | null;
  netAmount: number;
  lodgingTaxAmount: number;
  vatAmount: number;
  otherTaxAmount: number;
  totalTax: number;
  totalAmount: number;
  byTaxCode: Record<string, number>;
  taxBreakdown: TaxReportBreakdownRow[];
  reconciliation: {
    reconciled: boolean;
    invoiceCount: number;
    creditNoteCount: number;
    invoicesSubtotal: number;
    invoicesTotalTax: number;
    invoicesTotalAmount: number;
    linesSubtotal: number;
    linesTotalTax: number;
    linesTotalAmount: number;
    difference: number;
  };
  documents: TaxReportDocumentRow[];
}

export interface CashCountShiftRow {
  id: string;
  userId: string;
  cashierName: string;
  cashierEmail: string;
  status: 'OPEN' | 'CLOSED';
  openedAt: string;
  closedAt: string | null;
  openingFloat: number;
  cashPayments: number;
  cashRefunds: number;
  expectedCash: number;
  countedCash: number | null;
  actualCash: number | null;
  variance: number | null;
  notes: string | null;
}

export interface CashierShiftsReportResponse {
  from: string | null;
  to: string | null;
  status: 'OPEN' | 'CLOSED' | null;
  summary: {
    totalShifts: number;
    openShiftsCount: number;
    closedShiftsCount: number;
    shiftsWithVarianceCount: number;
    totalOpeningFloat: number;
    totalCashPayments: number;
    totalCashRefunds: number;
    totalExpectedCash: number;
    totalCountedCash: number;
    totalVariance: number;
  };
  shifts: CashCountShiftRow[];
}

export interface BalanceItemRow {
  folioId: string;
  folioNumber: string;
  folioStatus: string;
  reservationId: string;
  confirmationNumber: string;
  reservationStatus: string;
  roomNumber: string | null;
  guestName: string;
  guestPhone: string | null;
  checkInDate: string;
  checkOutDate: string;
  actualCheckOut: string | null;
  totalCharges: number;
  totalPayments: number;
  totalRefunds: number;
  balance: number;
}

export interface BalancesReportResponse {
  summary: {
    inHouseCount: number;
    inHouseTotalBalance: number;
    postCheckoutCount: number;
    postCheckoutTotalBalance: number;
    combinedTotalBalance: number;
  };
  inHouseBalances: BalanceItemRow[];
  postCheckoutBalances: BalanceItemRow[];
}

export interface VisitorRegisterEntry {
  reservationId: string;
  confirmationNumber: string;
  reservationStatus: string;
  guestId: string;
  isPrimary: boolean;
  guestRole: 'PRIMARY' | 'COMPANION';
  fullName: string;
  nationality: string | null;
  idType: string | null;
  idNumber: string | null;
  idNumberMasked: boolean;
  roomNumber: string | null;
  arrivalDate: string;
  departureDate: string;
  actualCheckIn: string | null;
  actualCheckOut: string | null;
}

export interface VisitorRegisterReportResponse {
  from: string;
  to: string;
  unmasked: boolean;
  regulatoryNotice: string;
  totalRecords: number;
  entries: VisitorRegisterEntry[];
}

export const createReportsApi = (client: AxiosInstance) => ({
  getOccupancy: async (params?: { from?: string; to?: string }): Promise<OccupancyReportResponse> => {
    const res = await client.get('/reports/occupancy', { params });
    return res.data?.data ?? res.data;
  },
  getRevenue: async (params?: { from?: string; to?: string }): Promise<RevenueReportResponse> => {
    const res = await client.get('/reports/revenue', { params });
    return res.data?.data ?? res.data;
  },
  getTax: async (params?: { from?: string; to?: string; folioId?: string }): Promise<TaxReportResponse> => {
    const res = await client.get('/reports/tax', { params });
    return res.data?.data ?? res.data;
  },
  getCashierShifts: async (params?: {
    from?: string;
    to?: string;
    status?: 'OPEN' | 'CLOSED';
  }): Promise<CashierShiftsReportResponse> => {
    const res = await client.get('/reports/cashier-shifts', { params });
    return res.data?.data ?? res.data;
  },
  getBalances: async (): Promise<BalancesReportResponse> => {
    const res = await client.get('/reports/balances');
    return res.data?.data ?? res.data;
  },
  getVisitorRegister: async (params?: {
    from?: string;
    to?: string;
  }): Promise<VisitorRegisterReportResponse> => {
    const res = await client.get('/reports/visitor-register', { params });
    return res.data?.data ?? res.data;
  },
  exportCsv: async (
    report:
      | 'occupancy'
      | 'revenue'
      | 'tax'
      | 'cashier-shifts'
      | 'balances'
      | 'visitor-register',
    params?: Record<string, string | undefined>
  ): Promise<string> => {
    const res = await client.get(`/reports/${report}`, {
      params: { ...params, format: 'csv' },
      responseType: 'text',
    });
    return typeof res.data === 'string' ? res.data : String(res.data);
  },
});
