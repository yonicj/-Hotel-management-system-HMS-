import { Prisma } from '@prisma/client';
import { PERMISSIONS } from '@ehms/config';
import { addCalendarDays, Decimal, formatDateOnly, roundMoney } from '@ehms/utils';
import { prisma } from '../../config/database';
import { userHasPermission } from '../../shared/middleware/authorize';
import { AUDIT_ACTIONS, recordAuditLog } from '../../shared/utils/audit';
import { getHotelToday } from '../../shared/utils/hotel-date';
import {
  CashierShiftsReportQuery,
  DateRangeReportQuery,
  TaxReportQuery,
} from './reports.schema';

// ─── CSV Helpers ─────────────────────────────────────────────────────────────

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsv(headers: string[], rows: Array<Array<unknown>>): string {
  const headerLine = headers.map(escapeCsvCell).join(',');
  const dataLines = rows.map((row) => row.map(escapeCsvCell).join(','));
  return [headerLine, ...dataLines].join('\r\n');
}

function toDec(val: unknown): Decimal {
  if (val === null || val === undefined || val === '') return new Decimal(0);
  return new Decimal(String(val));
}

async function resolveDefaultRange(hotelId: string, from?: string, to?: string) {
  const { timezone, todayDateStr } = await getHotelToday(hotelId);
  const resolvedTo = to ?? todayDateStr;
  const resolvedFrom = from ?? addCalendarDays(resolvedTo, -29);
  return { timezone, todayDateStr, from: resolvedFrom, to: resolvedTo };
}

export const REPORT_DEFINITIONS = {
  occupancyPercent:
    'Room nights sold divided by room nights available (rooms in OUT_OF_SERVICE status are excluded).',
  adr: 'Room revenue (net of tax) divided by room nights sold.',
  revpar: 'Room revenue (net of tax) divided by room nights available.',
  revenueSource:
    'Revenue comes strictly from the immutable folio ledger (folio_charges grouped by businessDate), never from reservation.totalAmount.',
};

// ─── 1. Occupancy Report (SQL Aggregation) ───────────────────────────────────

interface RawOccupancyDayRow {
  day: Date;
  rooms_available: number;
  rooms_sold: number;
  room_revenue_net: string;
}

export async function getOccupancyReport(
  hotelId: string,
  query: DateRangeReportQuery | string = {},
  legacyTo?: string
) {
  const normalized: DateRangeReportQuery =
    typeof query === 'string' ? { from: query, to: legacyTo } : query;
  const { from, to } = await resolveDefaultRange(hotelId, normalized.from, normalized.to);

  const rows = await prisma.$queryRaw<RawOccupancyDayRow[]>(Prisma.sql`
    WITH active_rooms AS (
      SELECT COUNT(*)::int AS cnt
      FROM rooms
      WHERE hotel_id = ${hotelId}
        AND status <> 'OUT_OF_SERVICE'::"RoomStatus"
    ),
    days AS (
      SELECT generate_series(${from}::date, ${to}::date, interval '1 day')::date AS day
    ),
    daily_room_charges AS (
      SELECT
        fc.business_date AS day,
        COALESCE(SUM(fc.quantity), 0)::int AS rooms_sold,
        COALESCE(SUM(fc.amount), 0)::text AS room_revenue_net
      FROM folio_charges fc
      INNER JOIN folios f ON f.id = fc.folio_id
      INNER JOIN reservations r ON r.id = f.reservation_id
      WHERE r.hotel_id = ${hotelId}
        AND fc.charge_type = 'ROOM_RATE'::"ChargeType"
        AND fc.business_date >= ${from}::date
        AND fc.business_date <= ${to}::date
      GROUP BY fc.business_date
    )
    SELECT
      d.day,
      ar.cnt AS rooms_available,
      COALESCE(c.rooms_sold, 0)::int AS rooms_sold,
      COALESCE(c.room_revenue_net, '0') AS room_revenue_net
    FROM days d
    CROSS JOIN active_rooms ar
    LEFT JOIN daily_room_charges c ON c.day = d.day
    ORDER BY d.day ASC
  `);

  let totalSold = 0;
  let totalAvailable = 0;
  let totalRoomRevenueDec = new Decimal(0);

  const daily = rows.map((row) => {
    const roomsSold = Number(row.rooms_sold);
    const roomsAvailable = Number(row.rooms_available);
    const revDec = toDec(row.room_revenue_net);
    const occupancyPercent =
      roomsAvailable > 0
        ? roundMoney(new Decimal(roomsSold).div(roomsAvailable).times(100))
        : 0;
    const adr = roomsSold > 0 ? roundMoney(revDec.div(roomsSold)) : 0;
    const revpar = roomsAvailable > 0 ? roundMoney(revDec.div(roomsAvailable)) : 0;

    totalSold += roomsSold;
    totalAvailable += roomsAvailable;
    totalRoomRevenueDec = totalRoomRevenueDec.plus(revDec);

    return {
      date: formatDateOnly(row.day),
      roomsSold,
      roomsAvailable,
      occupancyPercent,
      roomRevenueNet: roundMoney(revDec),
      adr,
      revpar,
    };
  });

  const activeRoomsCount = daily[0]?.roomsAvailable ?? 0;

  return {
    from,
    to,
    definitions: REPORT_DEFINITIONS,
    summary: {
      daysCount: daily.length,
      activeRoomsCount,
      totalRoomNightsSold: totalSold,
      totalRoomNightsAvailable: totalAvailable,
      occupancyPercent:
        totalAvailable > 0
          ? roundMoney(new Decimal(totalSold).div(totalAvailable).times(100))
          : 0,
      totalRoomRevenueNet: roundMoney(totalRoomRevenueDec),
      adr: totalSold > 0 ? roundMoney(totalRoomRevenueDec.div(totalSold)) : 0,
      revpar:
        totalAvailable > 0 ? roundMoney(totalRoomRevenueDec.div(totalAvailable)) : 0,
    },
    daily,
  };
}

export function occupancyReportToCsv(
  report: Awaited<ReturnType<typeof getOccupancyReport>>
): string {
  const headers = [
    'Date',
    'Rooms Sold',
    'Rooms Available (Excl. Out of Service)',
    'Occupancy %',
    'Room Revenue Net (ETB)',
    'ADR (ETB)',
    'RevPAR (ETB)',
  ];
  const rows: Array<Array<unknown>> = report.daily.map((d) => [
    d.date,
    d.roomsSold,
    d.roomsAvailable,
    d.occupancyPercent.toFixed(2),
    d.roomRevenueNet.toFixed(2),
    d.adr.toFixed(2),
    d.revpar.toFixed(2),
  ]);
  rows.push([
    'TOTAL',
    report.summary.totalRoomNightsSold,
    report.summary.totalRoomNightsAvailable,
    report.summary.occupancyPercent.toFixed(2),
    report.summary.totalRoomRevenueNet.toFixed(2),
    report.summary.adr.toFixed(2),
    report.summary.revpar.toFixed(2),
  ]);
  return buildCsv(headers, rows);
}

// ─── 2. Revenue Report (SQL Aggregation) ─────────────────────────────────────

interface RawRevenueDayRow {
  day: Date;
  room_revenue_net: string;
  other_net_revenue: string;
  total_net_revenue: string;
  tax_amount: string;
  payments_collected: string;
  refunds_issued: string;
}

interface RawChargeCategoryRow {
  category: string;
  entry_count: number;
  total_amount: string;
}

interface RawPaymentMethodRow {
  method: string;
  payments_total: string;
  payments_count: number;
  refunds_total: string;
  refunds_count: number;
}

export async function getRevenueReport(
  hotelId: string,
  query: DateRangeReportQuery | string = {},
  legacyTo?: string
) {
  const normalized: DateRangeReportQuery =
    typeof query === 'string' ? { from: query, to: legacyTo } : query;
  const { timezone, from, to } = await resolveDefaultRange(
    hotelId,
    normalized.from,
    normalized.to
  );

  const [dayRows, categoryRows, methodRows] = await Promise.all([
    prisma.$queryRaw<RawRevenueDayRow[]>(Prisma.sql`
      WITH days AS (
        SELECT generate_series(${from}::date, ${to}::date, interval '1 day')::date AS day
      ),
      daily_charges AS (
        SELECT
          fc.business_date AS day,
          COALESCE(SUM(CASE WHEN fc.charge_type = 'ROOM_RATE'::"ChargeType" THEN fc.amount ELSE 0 END), 0)::text AS room_revenue_net,
          COALESCE(SUM(CASE WHEN fc.charge_type NOT IN ('ROOM_RATE'::"ChargeType", 'TAX'::"ChargeType") THEN fc.amount ELSE 0 END), 0)::text AS other_net_revenue,
          COALESCE(SUM(CASE WHEN fc.charge_type <> 'TAX'::"ChargeType" THEN fc.amount ELSE 0 END), 0)::text AS total_net_revenue,
          COALESCE(SUM(CASE WHEN fc.charge_type = 'TAX'::"ChargeType" THEN fc.amount ELSE 0 END), 0)::text AS tax_amount
        FROM folio_charges fc
        INNER JOIN folios f ON f.id = fc.folio_id
        INNER JOIN reservations r ON r.id = f.reservation_id
        WHERE r.hotel_id = ${hotelId}
          AND fc.business_date >= ${from}::date
          AND fc.business_date <= ${to}::date
        GROUP BY fc.business_date
      ),
      daily_payments AS (
        SELECT
          sub.day,
          COALESCE(SUM(sub.amount), 0)::text AS payments_collected
        FROM (
          SELECT
            (p.processed_at AT TIME ZONE ${timezone})::date AS day,
            p.amount
          FROM payments p
          INNER JOIN folios f ON f.id = p.folio_id
          INNER JOIN reservations r ON r.id = f.reservation_id
          WHERE r.hotel_id = ${hotelId}
            AND p.status = 'COMPLETED'::"PaymentStatus"
            AND (p.processed_at AT TIME ZONE ${timezone})::date >= ${from}::date
            AND (p.processed_at AT TIME ZONE ${timezone})::date <= ${to}::date
        ) sub
        GROUP BY sub.day
      ),
      daily_refunds AS (
        SELECT
          sub.day,
          COALESCE(SUM(sub.amount), 0)::text AS refunds_issued
        FROM (
          SELECT
            (rf.processed_at AT TIME ZONE ${timezone})::date AS day,
            rf.amount
          FROM refunds rf
          INNER JOIN folios f ON f.id = rf.folio_id
          INNER JOIN reservations r ON r.id = f.reservation_id
          WHERE r.hotel_id = ${hotelId}
            AND rf.status <> 'FAILED'::"RefundStatus"
            AND (rf.processed_at AT TIME ZONE ${timezone})::date >= ${from}::date
            AND (rf.processed_at AT TIME ZONE ${timezone})::date <= ${to}::date
        ) sub
        GROUP BY sub.day
      )
      SELECT
        d.day,
        COALESCE(dc.room_revenue_net, '0') AS room_revenue_net,
        COALESCE(dc.other_net_revenue, '0') AS other_net_revenue,
        COALESCE(dc.total_net_revenue, '0') AS total_net_revenue,
        COALESCE(dc.tax_amount, '0') AS tax_amount,
        COALESCE(dp.payments_collected, '0') AS payments_collected,
        COALESCE(dr.refunds_issued, '0') AS refunds_issued
      FROM days d
      LEFT JOIN daily_charges dc ON dc.day = d.day
      LEFT JOIN daily_payments dp ON dp.day = d.day
      LEFT JOIN daily_refunds dr ON dr.day = d.day
      ORDER BY d.day ASC
    `),
    prisma.$queryRaw<RawChargeCategoryRow[]>(Prisma.sql`
      SELECT
        fc.charge_type::text AS category,
        COUNT(*)::int AS entry_count,
        COALESCE(SUM(fc.amount), 0)::text AS total_amount
      FROM folio_charges fc
      INNER JOIN folios f ON f.id = fc.folio_id
      INNER JOIN reservations r ON r.id = f.reservation_id
      WHERE r.hotel_id = ${hotelId}
        AND fc.business_date >= ${from}::date
        AND fc.business_date <= ${to}::date
      GROUP BY fc.charge_type
      ORDER BY SUM(fc.amount) DESC, fc.charge_type ASC
    `),
    prisma.$queryRaw<RawPaymentMethodRow[]>(Prisma.sql`
      WITH pay_agg AS (
        SELECT
          p.method::text AS method,
          COUNT(*)::int AS payments_count,
          COALESCE(SUM(p.amount), 0)::numeric(12, 2) AS payments_total
        FROM payments p
        INNER JOIN folios f ON f.id = p.folio_id
        INNER JOIN reservations r ON r.id = f.reservation_id
        WHERE r.hotel_id = ${hotelId}
          AND p.status = 'COMPLETED'::"PaymentStatus"
          AND (p.processed_at AT TIME ZONE ${timezone})::date >= ${from}::date
          AND (p.processed_at AT TIME ZONE ${timezone})::date <= ${to}::date
        GROUP BY p.method
      ),
      ref_agg AS (
        SELECT
          rf.method::text AS method,
          COUNT(*)::int AS refunds_count,
          COALESCE(SUM(rf.amount), 0)::numeric(12, 2) AS refunds_total
        FROM refunds rf
        INNER JOIN folios f ON f.id = rf.folio_id
        INNER JOIN reservations r ON r.id = f.reservation_id
        WHERE r.hotel_id = ${hotelId}
          AND rf.status <> 'FAILED'::"RefundStatus"
          AND (rf.processed_at AT TIME ZONE ${timezone})::date >= ${from}::date
          AND (rf.processed_at AT TIME ZONE ${timezone})::date <= ${to}::date
        GROUP BY rf.method
      )
      SELECT
        COALESCE(pa.method, ra.method) AS method,
        COALESCE(pa.payments_total, 0)::text AS payments_total,
        COALESCE(pa.payments_count, 0)::int AS payments_count,
        COALESCE(ra.refunds_total, 0)::text AS refunds_total,
        COALESCE(ra.refunds_count, 0)::int AS refunds_count
      FROM pay_agg pa
      FULL OUTER JOIN ref_agg ra ON ra.method = pa.method
      ORDER BY COALESCE(pa.payments_total, 0) - COALESCE(ra.refunds_total, 0) DESC, COALESCE(pa.method, ra.method) ASC
    `),
  ]);

  let totalRoomRevenueDec = new Decimal(0);
  let totalNonRoomNetDec = new Decimal(0);
  let totalNetDec = new Decimal(0);
  let totalTaxDec = new Decimal(0);
  let totalPaymentsDec = new Decimal(0);
  let totalRefundsDec = new Decimal(0);

  const byDay = dayRows.map((row) => {
    const roomRev = toDec(row.room_revenue_net);
    const otherNet = toDec(row.other_net_revenue);
    const totalNet = toDec(row.total_net_revenue);
    const tax = toDec(row.tax_amount);
    const gross = totalNet.plus(tax);
    const payments = toDec(row.payments_collected);
    const refunds = toDec(row.refunds_issued);
    const netCashflow = payments.minus(refunds);

    totalRoomRevenueDec = totalRoomRevenueDec.plus(roomRev);
    totalNonRoomNetDec = totalNonRoomNetDec.plus(otherNet);
    totalNetDec = totalNetDec.plus(totalNet);
    totalTaxDec = totalTaxDec.plus(tax);
    totalPaymentsDec = totalPaymentsDec.plus(payments);
    totalRefundsDec = totalRefundsDec.plus(refunds);

    return {
      date: formatDateOnly(row.day),
      roomRevenueNet: roundMoney(roomRev),
      otherNetRevenue: roundMoney(otherNet),
      totalNetRevenue: roundMoney(totalNet),
      taxAmount: roundMoney(tax),
      grossRevenue: roundMoney(gross),
      paymentsCollected: roundMoney(payments),
      refundsIssued: roundMoney(refunds),
      netCashflow: roundMoney(netCashflow),
    };
  });

  const byChargeCategory = categoryRows.map((c) => ({
    category: c.category,
    entryCount: Number(c.entry_count),
    amount: roundMoney(toDec(c.total_amount)),
  }));

  const byPaymentMethod = methodRows.map((m) => {
    const paymentsDec = toDec(m.payments_total);
    const refundsDec = toDec(m.refunds_total);
    return {
      method: m.method,
      paymentsCount: Number(m.payments_count),
      paymentsTotal: roundMoney(paymentsDec),
      refundsCount: Number(m.refunds_count),
      refundsTotal: roundMoney(refundsDec),
      netCollected: roundMoney(paymentsDec.minus(refundsDec)),
    };
  });

  const totalGrossDec = totalNetDec.plus(totalTaxDec);
  const netPaymentsDec = totalPaymentsDec.minus(totalRefundsDec);

  return {
    from,
    to,
    definitions: REPORT_DEFINITIONS,
    summary: {
      totalRoomRevenueNet: roundMoney(totalRoomRevenueDec),
      totalNonRoomNetRevenue: roundMoney(totalNonRoomNetDec),
      totalNetRevenue: roundMoney(totalNetDec),
      totalTax: roundMoney(totalTaxDec),
      totalGrossRevenue: roundMoney(totalGrossDec),
      totalPaymentsCollected: roundMoney(totalPaymentsDec),
      totalRefundsIssued: roundMoney(totalRefundsDec),
      netPaymentsCollected: roundMoney(netPaymentsDec),
    },
    byDay,
    byChargeCategory,
    byPaymentMethod,
  };
}

export function revenueReportToCsv(
  report: Awaited<ReturnType<typeof getRevenueReport>>
): string {
  const headers = [
    'Section',
    'Key / Date',
    'Room Revenue Net (ETB)',
    'Other Net Revenue (ETB)',
    'Total Net Revenue (ETB)',
    'Tax (ETB)',
    'Gross Revenue (ETB)',
    'Payments Collected (ETB)',
    'Refunds Issued (ETB)',
    'Net Cashflow / Net Collected (ETB)',
    'Entry Count',
  ];
  const rows: Array<Array<unknown>> = [];

  for (const d of report.byDay) {
    rows.push([
      'BY_DAY',
      d.date,
      d.roomRevenueNet.toFixed(2),
      d.otherNetRevenue.toFixed(2),
      d.totalNetRevenue.toFixed(2),
      d.taxAmount.toFixed(2),
      d.grossRevenue.toFixed(2),
      d.paymentsCollected.toFixed(2),
      d.refundsIssued.toFixed(2),
      d.netCashflow.toFixed(2),
      '',
    ]);
  }
  for (const c of report.byChargeCategory) {
    rows.push([
      'BY_CHARGE_CATEGORY',
      c.category,
      '',
      '',
      c.category === 'TAX' ? '' : c.amount.toFixed(2),
      c.category === 'TAX' ? c.amount.toFixed(2) : '',
      c.amount.toFixed(2),
      '',
      '',
      '',
      c.entryCount,
    ]);
  }
  for (const m of report.byPaymentMethod) {
    rows.push([
      'BY_PAYMENT_METHOD',
      m.method,
      '',
      '',
      '',
      '',
      '',
      m.paymentsTotal.toFixed(2),
      m.refundsTotal.toFixed(2),
      m.netCollected.toFixed(2),
      m.paymentsCount + m.refundsCount,
    ]);
  }
  return buildCsv(headers, rows);
}

// ─── 3. Tax Report (SQL Aggregation from Invoice Lines + Reconciliation) ──────

interface RawInvoiceLineTaxGroupRow {
  tax_code: string | null;
  line_count: number;
  invoice_net_amount: string;
  credit_note_net_amount: string;
  net_amount: string;
  invoice_tax_amount: string;
  credit_note_tax_amount: string;
  net_tax_amount: string;
}

interface RawInvoiceReconciliationRow {
  invoice_count: number;
  credit_note_count: number;
  invoices_subtotal: string;
  invoices_lodging_tax: string;
  invoices_vat: string;
  invoices_other_tax: string;
  invoices_total_amount: string;
}

interface RawTaxInvoiceListRow {
  id: string;
  invoice_number: string;
  type: string;
  issued_at: Date;
  buyer_name: string;
  subtotal: string;
  lodging_tax_amount: string;
  vat_amount: string;
  other_tax_amount: string;
  total_amount: string;
}

export async function getTaxReport(
  hotelId: string,
  queryOrFrom?: TaxReportQuery | string,
  legacyTo?: string,
  legacyFolioId?: string
) {
  const normalized: TaxReportQuery =
    typeof queryOrFrom === 'string' || typeof queryOrFrom === 'undefined'
      ? { from: queryOrFrom, to: legacyTo, folioId: legacyFolioId }
      : queryOrFrom;

  const { timezone, todayDateStr } = await getHotelToday(hotelId);
  const folioId = normalized.folioId;

  // When filtering by a specific folio without explicit dates, span all issued documents for that folio.
  const from =
    normalized.from ?? (folioId || normalized.to ? undefined : addCalendarDays(todayDateStr, -29));
  const to =
    normalized.to ?? (folioId || normalized.from ? undefined : todayDateStr);

  const filterSql = Prisma.sql`
    i.hotel_id = ${hotelId}
    ${folioId ? Prisma.sql`AND i.folio_id = ${folioId}` : Prisma.empty}
    ${from ? Prisma.sql`AND (i.issued_at AT TIME ZONE ${timezone})::date >= ${from}::date` : Prisma.empty}
    ${to ? Prisma.sql`AND (i.issued_at AT TIME ZONE ${timezone})::date <= ${to}::date` : Prisma.empty}
  `;

  const [lineGroups, reconRows, documents] = await Promise.all([
    prisma.$queryRaw<RawInvoiceLineTaxGroupRow[]>(Prisma.sql`
      SELECT
        il.tax_code AS tax_code,
        COUNT(*)::int AS line_count,
        COALESCE(SUM(CASE WHEN i.type = 'INVOICE'::"InvoiceType" THEN il.net_amount ELSE 0 END), 0)::text AS invoice_net_amount,
        COALESCE(SUM(CASE WHEN i.type = 'CREDIT_NOTE'::"InvoiceType" THEN il.net_amount ELSE 0 END), 0)::text AS credit_note_net_amount,
        COALESCE(SUM(il.net_amount), 0)::text AS net_amount,
        COALESCE(SUM(CASE WHEN i.type = 'INVOICE'::"InvoiceType" THEN il.tax_amount ELSE 0 END), 0)::text AS invoice_tax_amount,
        COALESCE(SUM(CASE WHEN i.type = 'CREDIT_NOTE'::"InvoiceType" THEN il.tax_amount ELSE 0 END), 0)::text AS credit_note_tax_amount,
        COALESCE(SUM(il.tax_amount), 0)::text AS net_tax_amount
      FROM invoice_lines il
      INNER JOIN invoices i ON i.id = il.invoice_id
      WHERE ${filterSql}
      GROUP BY il.tax_code
      ORDER BY il.tax_code ASC NULLS FIRST
    `),
    prisma.$queryRaw<RawInvoiceReconciliationRow[]>(Prisma.sql`
      SELECT
        COUNT(*) FILTER (WHERE i.type = 'INVOICE'::"InvoiceType")::int AS invoice_count,
        COUNT(*) FILTER (WHERE i.type = 'CREDIT_NOTE'::"InvoiceType")::int AS credit_note_count,
        COALESCE(SUM(i.subtotal), 0)::text AS invoices_subtotal,
        COALESCE(SUM(i.lodging_tax_amount), 0)::text AS invoices_lodging_tax,
        COALESCE(SUM(i.vat_amount), 0)::text AS invoices_vat,
        COALESCE(SUM(i.other_tax_amount), 0)::text AS invoices_other_tax,
        COALESCE(SUM(i.total_amount), 0)::text AS invoices_total_amount
      FROM invoices i
      WHERE ${filterSql}
    `),
    prisma.$queryRaw<RawTaxInvoiceListRow[]>(Prisma.sql`
      SELECT
        i.id,
        i.invoice_number,
        i.type::text AS type,
        i.issued_at,
        i.buyer_name,
        i.subtotal::text AS subtotal,
        i.lodging_tax_amount::text AS lodging_tax_amount,
        i.vat_amount::text AS vat_amount,
        i.other_tax_amount::text AS other_tax_amount,
        i.total_amount::text AS total_amount
      FROM invoices i
      WHERE ${filterSql}
      ORDER BY i.issued_at DESC, i.invoice_number DESC
      LIMIT 500
    `),
  ]);

  let netAmountDec = new Decimal(0);
  let lodgingTaxDec = new Decimal(0);
  let vatDec = new Decimal(0);
  let otherTaxDec = new Decimal(0);

  const byTaxCode: Record<string, number> = {
    LODGING_TAX: 0,
    VAT: 0,
  };
  const taxBreakdown: Array<{
    taxCode: string;
    lineCount: number;
    invoiceTaxAmount: number;
    creditNoteTaxAmount: number;
    netTaxAmount: number;
  }> = [];

  for (const g of lineGroups) {
    netAmountDec = netAmountDec.plus(toDec(g.net_amount));
    if (!g.tax_code) {
      continue;
    }

    const code = g.tax_code;
    const netTax = toDec(g.net_tax_amount);
    const invTax = toDec(g.invoice_tax_amount);
    const cnTax = toDec(g.credit_note_tax_amount);

    if (code === 'LODGING_TAX') {
      lodgingTaxDec = lodgingTaxDec.plus(netTax);
    } else if (code === 'VAT') {
      vatDec = vatDec.plus(netTax);
    } else {
      otherTaxDec = otherTaxDec.plus(netTax);
    }

    byTaxCode[code] = roundMoney(toDec(byTaxCode[code] ?? 0).plus(netTax));
    taxBreakdown.push({
      taxCode: code,
      lineCount: Number(g.line_count),
      invoiceTaxAmount: roundMoney(invTax),
      creditNoteTaxAmount: roundMoney(cnTax),
      netTaxAmount: roundMoney(netTax),
    });
  }

  const totalTaxDec = lodgingTaxDec.plus(vatDec).plus(otherTaxDec);
  const totalAmountDec = netAmountDec.plus(totalTaxDec);

  const recon = reconRows[0] ?? {
    invoice_count: 0,
    credit_note_count: 0,
    invoices_subtotal: '0',
    invoices_lodging_tax: '0',
    invoices_vat: '0',
    invoices_other_tax: '0',
    invoices_total_amount: '0',
  };

  const invoicesSubtotalDec = toDec(recon.invoices_subtotal);
  const invoicesLodgingTaxDec = toDec(recon.invoices_lodging_tax);
  const invoicesVatDec = toDec(recon.invoices_vat);
  const invoicesOtherTaxDec = toDec(recon.invoices_other_tax);
  const invoicesTotalTaxDec = invoicesLodgingTaxDec
    .plus(invoicesVatDec)
    .plus(invoicesOtherTaxDec);
  const invoicesTotalAmountDec = toDec(recon.invoices_total_amount);

  const differenceDec = totalAmountDec.minus(invoicesTotalAmountDec);
  const reconciled =
    differenceDec.isZero() &&
    netAmountDec.eq(invoicesSubtotalDec) &&
    totalTaxDec.eq(invoicesTotalTaxDec);

  return {
    from: from ?? null,
    to: to ?? null,
    folioId: folioId ?? null,
    netAmount: roundMoney(netAmountDec),
    lodgingTaxAmount: roundMoney(lodgingTaxDec),
    vatAmount: roundMoney(vatDec),
    otherTaxAmount: roundMoney(otherTaxDec),
    totalTax: roundMoney(totalTaxDec),
    totalAmount: roundMoney(totalAmountDec),
    byTaxCode,
    taxBreakdown,
    reconciliation: {
      reconciled,
      invoiceCount: Number(recon.invoice_count),
      creditNoteCount: Number(recon.credit_note_count),
      invoicesSubtotal: roundMoney(invoicesSubtotalDec),
      invoicesTotalTax: roundMoney(invoicesTotalTaxDec),
      invoicesTotalAmount: roundMoney(invoicesTotalAmountDec),
      linesSubtotal: roundMoney(netAmountDec),
      linesTotalTax: roundMoney(totalTaxDec),
      linesTotalAmount: roundMoney(totalAmountDec),
      difference: roundMoney(differenceDec),
    },
    documents: documents.map((d) => ({
      id: d.id,
      invoiceNumber: d.invoice_number,
      type: d.type,
      issuedAt: d.issued_at.toISOString(),
      buyerName: d.buyer_name,
      subtotal: roundMoney(toDec(d.subtotal)),
      lodgingTaxAmount: roundMoney(toDec(d.lodging_tax_amount)),
      vatAmount: roundMoney(toDec(d.vat_amount)),
      otherTaxAmount: roundMoney(toDec(d.other_tax_amount)),
      totalAmount: roundMoney(toDec(d.total_amount)),
    })),
  };
}

export function taxReportToCsv(
  report: Awaited<ReturnType<typeof getTaxReport>>
): string {
  const headers = [
    'Section',
    'Tax Code / Document Number',
    'Type',
    'Line Count / Buyer',
    'Invoice Tax / Subtotal (ETB)',
    'Credit Note Tax / Tax (ETB)',
    'Net Tax / Total (ETB)',
  ];
  const rows: Array<Array<unknown>> = [];

  for (const tb of report.taxBreakdown) {
    rows.push([
      'TAX_SUMMARY',
      tb.taxCode,
      'TAX_CODE',
      tb.lineCount,
      tb.invoiceTaxAmount.toFixed(2),
      tb.creditNoteTaxAmount.toFixed(2),
      tb.netTaxAmount.toFixed(2),
    ]);
  }
  rows.push([
    'TOTAL_RECONCILIATION',
    report.reconciliation.reconciled ? 'RECONCILED' : 'MISMATCH',
    `${report.reconciliation.invoiceCount} INV / ${report.reconciliation.creditNoteCount} CN`,
    '',
    report.netAmount.toFixed(2),
    report.totalTax.toFixed(2),
    report.totalAmount.toFixed(2),
  ]);

  for (const doc of report.documents) {
    const docTax = new Decimal(doc.lodgingTaxAmount)
      .plus(doc.vatAmount)
      .plus(doc.otherTaxAmount);
    rows.push([
      'DOCUMENT',
      doc.invoiceNumber,
      doc.type,
      doc.buyerName,
      doc.subtotal.toFixed(2),
      roundMoney(docTax).toFixed(2),
      doc.totalAmount.toFixed(2),
    ]);
  }

  return buildCsv(headers, rows);
}

// ─── 4. Cashier Shifts / Cash Counts Report (SQL Aggregation) ─────────────────

interface RawCashCountShiftRow {
  id: string;
  user_id: string;
  cashier_name: string;
  cashier_email: string;
  status: string;
  opened_at: Date;
  closed_at: Date | null;
  opening_float: string;
  cash_payments: string;
  cash_refunds: string;
  expected_cash: string;
  actual_cash: string | null;
  variance: string | null;
  notes: string | null;
}

export async function getCashierShiftsReport(
  hotelId: string,
  query: CashierShiftsReportQuery = {}
) {
  const { timezone, todayDateStr } = await getHotelToday(hotelId);
  const from = query.from ?? (query.to ? undefined : addCalendarDays(todayDateStr, -29));
  const to = query.to ?? (query.from ? undefined : todayDateStr);

  const rows = await prisma.$queryRaw<RawCashCountShiftRow[]>(Prisma.sql`
    WITH shift_cash_payments AS (
      SELECT
        p.cashier_shift_id AS shift_id,
        COALESCE(SUM(p.amount), 0)::numeric(12, 2) AS cash_payments
      FROM payments p
      WHERE p.cashier_shift_id IS NOT NULL
        AND p.status = 'COMPLETED'::"PaymentStatus"
        AND p.method = 'CASH'::"PaymentMethod"
      GROUP BY p.cashier_shift_id
    ),
    shift_cash_refunds AS (
      SELECT
        rf.cashier_shift_id AS shift_id,
        COALESCE(SUM(rf.amount), 0)::numeric(12, 2) AS cash_refunds
      FROM refunds rf
      WHERE rf.cashier_shift_id IS NOT NULL
        AND rf.status <> 'FAILED'::"RefundStatus"
        AND rf.method = 'CASH'::"PaymentMethod"
      GROUP BY rf.cashier_shift_id
    )
    SELECT
      cs.id,
      cs.user_id,
      TRIM(CONCAT(u.first_name, ' ', u.last_name)) AS cashier_name,
      u.email AS cashier_email,
      cs.status::text AS status,
      cs.opened_at,
      cs.closed_at,
      cs.opening_float::text AS opening_float,
      COALESCE(scp.cash_payments, 0)::text AS cash_payments,
      COALESCE(scr.cash_refunds, 0)::text AS cash_refunds,
      COALESCE(
        cs.expected_cash,
        cs.opening_float + COALESCE(scp.cash_payments, 0) - COALESCE(scr.cash_refunds, 0)
      )::text AS expected_cash,
      cs.actual_cash::text AS actual_cash,
      cs.variance::text AS variance,
      cs.notes
    FROM cashier_shifts cs
    INNER JOIN users u ON u.id = cs.user_id
    LEFT JOIN shift_cash_payments scp ON scp.shift_id = cs.id
    LEFT JOIN shift_cash_refunds scr ON scr.shift_id = cs.id
    WHERE cs.hotel_id = ${hotelId}
      ${from ? Prisma.sql`AND (cs.opened_at AT TIME ZONE ${timezone})::date >= ${from}::date` : Prisma.empty}
      ${to ? Prisma.sql`AND (cs.opened_at AT TIME ZONE ${timezone})::date <= ${to}::date` : Prisma.empty}
      ${query.status ? Prisma.sql`AND cs.status = ${query.status}::"CashierShiftStatus"` : Prisma.empty}
    ORDER BY cs.opened_at DESC
  `);

  let totalOpeningFloatDec = new Decimal(0);
  let totalCashPaymentsDec = new Decimal(0);
  let totalCashRefundsDec = new Decimal(0);
  let totalExpectedCashDec = new Decimal(0);
  let totalCountedCashDec = new Decimal(0);
  let totalVarianceDec = new Decimal(0);
  let openShiftsCount = 0;
  let closedShiftsCount = 0;
  let shiftsWithVarianceCount = 0;

  const shifts = rows.map((row) => {
    const openingFloatDec = toDec(row.opening_float);
    const cashPaymentsDec = toDec(row.cash_payments);
    const cashRefundsDec = toDec(row.cash_refunds);
    const expectedCashDec = toDec(row.expected_cash);
    const countedCashDec = row.actual_cash !== null ? toDec(row.actual_cash) : null;
    const varianceDec = row.variance !== null ? toDec(row.variance) : null;

    totalOpeningFloatDec = totalOpeningFloatDec.plus(openingFloatDec);
    totalCashPaymentsDec = totalCashPaymentsDec.plus(cashPaymentsDec);
    totalCashRefundsDec = totalCashRefundsDec.plus(cashRefundsDec);
    totalExpectedCashDec = totalExpectedCashDec.plus(expectedCashDec);

    if (row.status === 'OPEN') {
      openShiftsCount += 1;
    } else {
      closedShiftsCount += 1;
    }

    if (countedCashDec !== null) {
      totalCountedCashDec = totalCountedCashDec.plus(countedCashDec);
    }
    if (varianceDec !== null) {
      totalVarianceDec = totalVarianceDec.plus(varianceDec);
      if (!varianceDec.isZero()) {
        shiftsWithVarianceCount += 1;
      }
    }

    return {
      id: row.id,
      userId: row.user_id,
      cashierName: row.cashier_name,
      cashierEmail: row.cashier_email,
      status: row.status as 'OPEN' | 'CLOSED',
      openedAt: row.opened_at.toISOString(),
      closedAt: row.closed_at ? row.closed_at.toISOString() : null,
      openingFloat: roundMoney(openingFloatDec),
      cashPayments: roundMoney(cashPaymentsDec),
      cashRefunds: roundMoney(cashRefundsDec),
      expectedCash: roundMoney(expectedCashDec),
      countedCash: countedCashDec !== null ? roundMoney(countedCashDec) : null,
      actualCash: countedCashDec !== null ? roundMoney(countedCashDec) : null,
      variance: varianceDec !== null ? roundMoney(varianceDec) : null,
      notes: row.notes,
    };
  });

  return {
    from: from ?? null,
    to: to ?? null,
    status: query.status ?? null,
    summary: {
      totalShifts: shifts.length,
      openShiftsCount,
      closedShiftsCount,
      shiftsWithVarianceCount,
      totalOpeningFloat: roundMoney(totalOpeningFloatDec),
      totalCashPayments: roundMoney(totalCashPaymentsDec),
      totalCashRefunds: roundMoney(totalCashRefundsDec),
      totalExpectedCash: roundMoney(totalExpectedCashDec),
      totalCountedCash: roundMoney(totalCountedCashDec),
      totalVariance: roundMoney(totalVarianceDec),
    },
    shifts,
  };
}

export function cashierShiftsReportToCsv(
  report: Awaited<ReturnType<typeof getCashierShiftsReport>>
): string {
  const headers = [
    'Shift ID',
    'Cashier',
    'Email',
    'Status',
    'Opened At',
    'Closed At',
    'Opening Float (ETB)',
    'Cash Payments (ETB)',
    'Cash Refunds (ETB)',
    'Expected Cash (ETB)',
    'Counted Cash (ETB)',
    'Variance (ETB)',
    'Notes',
  ];
  const rows: Array<Array<unknown>> = report.shifts.map((s) => [
    s.id,
    s.cashierName,
    s.cashierEmail,
    s.status,
    s.openedAt,
    s.closedAt ?? '',
    s.openingFloat.toFixed(2),
    s.cashPayments.toFixed(2),
    s.cashRefunds.toFixed(2),
    s.expectedCash.toFixed(2),
    s.countedCash !== null ? s.countedCash.toFixed(2) : '',
    s.variance !== null ? s.variance.toFixed(2) : '',
    s.notes ?? '',
  ]);
  return buildCsv(headers, rows);
}

// ─── 5. Open & Post-Checkout Balances Report (SQL Aggregation) ───────────────

interface RawBalanceFolioRow {
  bucket: 'IN_HOUSE' | 'POST_CHECKOUT';
  folio_id: string;
  folio_number: string;
  folio_status: string;
  reservation_id: string;
  confirmation_number: string;
  reservation_status: string;
  room_number: string | null;
  guest_name: string | null;
  guest_phone: string | null;
  check_in_date: Date;
  check_out_date: Date;
  actual_check_out: Date | null;
  total_charges: string;
  total_payments: string;
  total_refunds: string;
  balance: string;
}

export async function getBalancesReport(hotelId: string) {
  const rows = await prisma.$queryRaw<RawBalanceFolioRow[]>(Prisma.sql`
    WITH ledger_lines AS (
      SELECT
        fc.folio_id,
        fc.amount AS charge_amt,
        0::numeric(12, 2) AS pay_amt,
        0::numeric(12, 2) AS ref_amt
      FROM folio_charges fc
      INNER JOIN folios f ON f.id = fc.folio_id
      INNER JOIN reservations r ON r.id = f.reservation_id
      WHERE r.hotel_id = ${hotelId}
        AND (
          (r.status = 'CHECKED_IN'::"ReservationStatus" AND f.status = 'OPEN'::"FolioStatus")
          OR r.status = 'COMPLETED'::"ReservationStatus"
        )
      UNION ALL
      SELECT
        p.folio_id,
        0::numeric(12, 2) AS charge_amt,
        p.amount AS pay_amt,
        0::numeric(12, 2) AS ref_amt
      FROM payments p
      INNER JOIN folios f ON f.id = p.folio_id
      INNER JOIN reservations r ON r.id = f.reservation_id
      WHERE r.hotel_id = ${hotelId}
        AND p.status = 'COMPLETED'::"PaymentStatus"
        AND (
          (r.status = 'CHECKED_IN'::"ReservationStatus" AND f.status = 'OPEN'::"FolioStatus")
          OR r.status = 'COMPLETED'::"ReservationStatus"
        )
      UNION ALL
      SELECT
        rf.folio_id,
        0::numeric(12, 2) AS charge_amt,
        0::numeric(12, 2) AS pay_amt,
        rf.amount AS ref_amt
      FROM refunds rf
      INNER JOIN folios f ON f.id = rf.folio_id
      INNER JOIN reservations r ON r.id = f.reservation_id
      WHERE r.hotel_id = ${hotelId}
        AND rf.status <> 'FAILED'::"RefundStatus"
        AND (
          (r.status = 'CHECKED_IN'::"ReservationStatus" AND f.status = 'OPEN'::"FolioStatus")
          OR r.status = 'COMPLETED'::"ReservationStatus"
        )
    ),
    non_zero AS (
      SELECT
        folio_id,
        SUM(charge_amt)::numeric(12, 2) AS total_charges,
        SUM(pay_amt)::numeric(12, 2) AS total_payments,
        SUM(ref_amt)::numeric(12, 2) AS total_refunds,
        (SUM(charge_amt) - SUM(pay_amt) + SUM(ref_amt))::numeric(12, 2) AS balance
      FROM ledger_lines
      GROUP BY folio_id
      HAVING (SUM(charge_amt) - SUM(pay_amt) + SUM(ref_amt)) <> 0
    )
    SELECT
      CASE
        WHEN r.status = 'CHECKED_IN'::"ReservationStatus" THEN 'IN_HOUSE'
        ELSE 'POST_CHECKOUT'
      END AS bucket,
      f.id AS folio_id,
      f.folio_number,
      f.status::text AS folio_status,
      r.id AS reservation_id,
      r.confirmation_number,
      r.status::text AS reservation_status,
      rm.room_number,
      TRIM(CONCAT(g.first_name, ' ', g.last_name)) AS guest_name,
      g.phone AS guest_phone,
      r.check_in_date,
      r.check_out_date,
      r.actual_check_out,
      nz.total_charges::text AS total_charges,
      nz.total_payments::text AS total_payments,
      nz.total_refunds::text AS total_refunds,
      nz.balance::text AS balance
    FROM non_zero nz
    INNER JOIN folios f ON f.id = nz.folio_id
    INNER JOIN reservations r ON r.id = f.reservation_id
    LEFT JOIN rooms rm ON rm.id = r.room_id
    LEFT JOIN LATERAL (
      SELECT gt.first_name, gt.last_name, gt.phone
      FROM reservation_guests rg
      INNER JOIN guests gt ON gt.id = rg.guest_id
      WHERE rg.reservation_id = r.id
      ORDER BY rg.is_primary DESC, rg.id ASC
      LIMIT 1
    ) g ON true
    ORDER BY bucket ASC, nz.balance DESC, r.check_in_date ASC
  `);

  let inHouseTotalDec = new Decimal(0);
  let postCheckoutTotalDec = new Decimal(0);

  const mapItem = (row: RawBalanceFolioRow) => {
    const balanceDec = toDec(row.balance);
    return {
      folioId: row.folio_id,
      folioNumber: row.folio_number,
      folioStatus: row.folio_status,
      reservationId: row.reservation_id,
      confirmationNumber: row.confirmation_number,
      reservationStatus: row.reservation_status,
      roomNumber: row.room_number,
      guestName: row.guest_name || 'Unknown Guest',
      guestPhone: row.guest_phone,
      checkInDate: formatDateOnly(row.check_in_date),
      checkOutDate: formatDateOnly(row.check_out_date),
      actualCheckOut: row.actual_check_out ? row.actual_check_out.toISOString() : null,
      totalCharges: roundMoney(toDec(row.total_charges)),
      totalPayments: roundMoney(toDec(row.total_payments)),
      totalRefunds: roundMoney(toDec(row.total_refunds)),
      balance: roundMoney(balanceDec),
    };
  };

  const inHouseBalances: Array<ReturnType<typeof mapItem>> = [];
  const postCheckoutBalances: Array<ReturnType<typeof mapItem>> = [];

  for (const row of rows) {
    const item = mapItem(row);
    if (row.bucket === 'IN_HOUSE') {
      inHouseBalances.push(item);
      inHouseTotalDec = inHouseTotalDec.plus(toDec(row.balance));
    } else {
      postCheckoutBalances.push(item);
      postCheckoutTotalDec = postCheckoutTotalDec.plus(toDec(row.balance));
    }
  }

  return {
    summary: {
      inHouseCount: inHouseBalances.length,
      inHouseTotalBalance: roundMoney(inHouseTotalDec),
      postCheckoutCount: postCheckoutBalances.length,
      postCheckoutTotalBalance: roundMoney(postCheckoutTotalDec),
      combinedTotalBalance: roundMoney(inHouseTotalDec.plus(postCheckoutTotalDec)),
    },
    inHouseBalances,
    postCheckoutBalances,
  };
}

export function balancesReportToCsv(
  report: Awaited<ReturnType<typeof getBalancesReport>>
): string {
  const headers = [
    'Section',
    'Folio Number',
    'Folio Status',
    'Confirmation Number',
    'Reservation Status',
    'Room',
    'Guest Name',
    'Guest Phone',
    'Check-In',
    'Check-Out',
    'Actual Check-Out',
    'Total Charges (ETB)',
    'Total Payments (ETB)',
    'Total Refunds (ETB)',
    'Balance (ETB)',
  ];
  const rows: Array<Array<unknown>> = [
    ...report.inHouseBalances.map((b) => [
      'IN_HOUSE',
      b.folioNumber,
      b.folioStatus,
      b.confirmationNumber,
      b.reservationStatus,
      b.roomNumber ?? '',
      b.guestName,
      b.guestPhone ?? '',
      b.checkInDate,
      b.checkOutDate,
      b.actualCheckOut ?? '',
      b.totalCharges.toFixed(2),
      b.totalPayments.toFixed(2),
      b.totalRefunds.toFixed(2),
      b.balance.toFixed(2),
    ]),
    ...report.postCheckoutBalances.map((b) => [
      'POST_CHECKOUT',
      b.folioNumber,
      b.folioStatus,
      b.confirmationNumber,
      b.reservationStatus,
      b.roomNumber ?? '',
      b.guestName,
      b.guestPhone ?? '',
      b.checkInDate,
      b.checkOutDate,
      b.actualCheckOut ?? '',
      b.totalCharges.toFixed(2),
      b.totalPayments.toFixed(2),
      b.totalRefunds.toFixed(2),
      b.balance.toFixed(2),
    ]),
  ];
  return buildCsv(headers, rows);
}

// ─── 6. Visitor Register (Addis Ababa Lodging Regulation) ─────────────────────

interface RawVisitorRegisterRow {
  reservation_id: string;
  confirmation_number: string;
  reservation_status: string;
  room_number: string | null;
  check_in_date: Date;
  check_out_date: Date;
  actual_check_in: Date | null;
  actual_check_out: Date | null;
  is_primary: boolean;
  guest_id: string;
  full_name: string;
  nationality: string | null;
  id_type: string | null;
  id_number: string | null;
}

export function maskIdNumber(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 3) {
    return '*'.repeat(trimmed.length);
  }
  return `${'*'.repeat(trimmed.length - 3)}${trimmed.slice(-3)}`;
}

export const VISITOR_REGISTER_NOTICE =
  'Visitor register entries follow the Addis Ababa lodging regulation format. This system does not perform police or immigration reporting unless confirmed by the pilot hotel.';

export async function getVisitorRegisterReport(
  hotelId: string,
  query: DateRangeReportQuery = {},
  actor: {
    userId: string;
    role: string;
    ip?: string | null;
    userAgent?: string | null;
    requestId?: string | null;
  },
  isCsvExport = false
) {
  const { from, to } = await resolveDefaultRange(hotelId, query.from, query.to);
  const canViewUnmasked = await userHasPermission(
    actor.role,
    PERMISSIONS.REPORTS_VISITOR_REGISTER_FULL
  );

  const rows = await prisma.$queryRaw<RawVisitorRegisterRow[]>(Prisma.sql`
    SELECT
      r.id AS reservation_id,
      r.confirmation_number,
      r.status::text AS reservation_status,
      rm.room_number,
      r.check_in_date,
      r.check_out_date,
      r.actual_check_in,
      r.actual_check_out,
      rg.is_primary,
      g.id AS guest_id,
      TRIM(CONCAT(g.first_name, ' ', g.last_name)) AS full_name,
      g.nationality,
      g.id_type,
      g.id_number
    FROM reservations r
    INNER JOIN reservation_guests rg ON rg.reservation_id = r.id
    INNER JOIN guests g ON g.id = rg.guest_id
    LEFT JOIN rooms rm ON rm.id = r.room_id
    WHERE r.hotel_id = ${hotelId}
      AND r.status IN ('CHECKED_IN'::"ReservationStatus", 'COMPLETED'::"ReservationStatus")
      AND r.check_in_date <= ${to}::date
      AND r.check_out_date >= ${from}::date
    ORDER BY r.check_in_date DESC, r.confirmation_number ASC, rg.is_primary DESC, g.last_name ASC
  `);

  const entries = rows.map((row) => ({
    reservationId: row.reservation_id,
    confirmationNumber: row.confirmation_number,
    reservationStatus: row.reservation_status,
    guestId: row.guest_id,
    isPrimary: Boolean(row.is_primary),
    guestRole: row.is_primary ? ('PRIMARY' as const) : ('COMPANION' as const),
    fullName: row.full_name,
    nationality: row.nationality,
    idType: row.id_type,
    idNumber: canViewUnmasked ? row.id_number : maskIdNumber(row.id_number),
    idNumberMasked: !canViewUnmasked && Boolean(row.id_number),
    roomNumber: row.room_number,
    arrivalDate: formatDateOnly(row.check_in_date),
    departureDate: formatDateOnly(row.check_out_date),
    actualCheckIn: row.actual_check_in ? row.actual_check_in.toISOString() : null,
    actualCheckOut: row.actual_check_out ? row.actual_check_out.toISOString() : null,
  }));

  if (isCsvExport || canViewUnmasked) {
    await recordAuditLog({
      hotelId,
      userId: actor.userId,
      action: isCsvExport
        ? AUDIT_ACTIONS.VISITOR_REGISTER_EXPORTED
        : AUDIT_ACTIONS.VISITOR_REGISTER_UNMASKED_VIEW,
      entityType: 'VisitorRegister',
      entityId: hotelId,
      changes: {
        from,
        to,
        format: isCsvExport ? 'csv' : 'json',
        unmasked: canViewUnmasked,
        recordCount: entries.length,
      },
      ip: actor.ip ?? null,
      userAgent: actor.userAgent ?? null,
      requestId: actor.requestId ?? null,
    });
  }

  return {
    from,
    to,
    unmasked: canViewUnmasked,
    regulatoryNotice: VISITOR_REGISTER_NOTICE,
    totalRecords: entries.length,
    entries,
  };
}

export function visitorRegisterReportToCsv(
  report: Awaited<ReturnType<typeof getVisitorRegisterReport>>
): string {
  const headers = [
    'Confirmation Number',
    'Stay Status',
    'Room Number',
    'Guest Role',
    'Full Name',
    'Nationality',
    'ID Type',
    'ID Number',
    'Arrival Date',
    'Departure Date',
    'Actual Check-In',
    'Actual Check-Out',
  ];
  const rows: Array<Array<unknown>> = report.entries.map((e) => [
    e.confirmationNumber,
    e.reservationStatus,
    e.roomNumber ?? '',
    e.guestRole,
    e.fullName,
    e.nationality ?? '',
    e.idType ?? '',
    e.idNumber ?? '',
    e.arrivalDate,
    e.departureDate,
    e.actualCheckIn ?? '',
    e.actualCheckOut ?? '',
  ]);
  return buildCsv(headers, rows);
}

// ─── Legacy Compatibility Endpoints ──────────────────────────────────────────

export async function getArrivalsDeparturesReport(hotelId: string, date?: string) {
  const targetDate = date || (await getHotelToday(hotelId)).todayDateStr;
  const [arrivals, departures] = await Promise.all([
    prisma.reservation.count({
      where: {
        hotelId,
        checkInDate: new Date(`${targetDate}T00:00:00.000Z`),
        status: { in: ['CONFIRMED', 'CHECKED_IN'] },
      },
    }),
    prisma.reservation.count({
      where: {
        hotelId,
        checkOutDate: new Date(`${targetDate}T00:00:00.000Z`),
        status: { in: ['CHECKED_IN', 'COMPLETED'] },
      },
    }),
  ]);
  return { date: targetDate, arrivals, departures };
}

export async function getHousekeepingSummary(hotelId: string, date?: string) {
  const targetDate = date || (await getHotelToday(hotelId)).todayDateStr;
  const tasks = await prisma.housekeepingTask.groupBy({
    by: ['status'],
    where: { room: { hotelId }, scheduledDate: new Date(`${targetDate}T00:00:00.000Z`) },
    _count: { status: true },
  });
  return tasks.map((t) => ({ status: t.status, count: t._count.status }));
}

export async function getGuestLedger(hotelId: string) {
  return prisma.folio.findMany({
    where: { reservation: { hotelId }, status: 'OPEN' },
    include: {
      reservation: {
        include: {
          reservationGuests: { include: { guest: true }, where: { isPrimary: true } },
          room: true,
        },
      },
      charges: true,
      payments: true,
    },
  });
}
