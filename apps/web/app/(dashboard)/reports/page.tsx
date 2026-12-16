'use client';

import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  BarChart3,
  BookOpen,
  Calculator,
  CheckCircle2,
  ClipboardList,
  Coins,
  Download,
  FileSpreadsheet,
  Printer,
  Receipt,
  ShieldAlert,
  Wallet,
} from 'lucide-react';
import { Button, StatusPill, useToast } from '@ehms/ui';
import { useAuthStore } from '@/stores/auth.store';
import { api, isApiClientError } from '@/lib/api-client';

type ReportTab = 'occupancy-revenue' | 'tax' | 'visitor-register' | 'cashier-shifts' | 'balances';

function todayIsoLocal(): string {
  const d = new Date();
  const offsetMs = d.getTimezoneOffset() * 60_000;
  return new Date(d.getTime() - offsetMs).toISOString().slice(0, 10);
}

function addDaysIso(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function formatEtb(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const num = Number(value);
  if (Number.isNaN(num)) return '0.00 ETB';
  return `${num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ETB`;
}

function downloadCsvFile(filename: string, csvContent: string) {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export default function ReportsPage() {
  const user = useAuthStore((s) => s.user);
  const toast = useToast();

  const initialTo = useMemo(() => todayIsoLocal(), []);
  const initialFrom = useMemo(() => addDaysIso(initialTo, -29), [initialTo]);

  const [activeTab, setActiveTab] = useState<ReportTab>('occupancy-revenue');
  const [fromDate, setFromDate] = useState(initialFrom);
  const [toDate, setToDate] = useState(initialTo);
  const [shiftStatus, setShiftStatus] = useState<'ALL' | 'OPEN' | 'CLOSED'>('ALL');
  const [exporting, setExporting] = useState<string | null>(null);

  const isSuperAdmin = user?.role === 'Super Admin' || user?.role === 'SUPER_ADMIN';
  const canReadReports =
    isSuperAdmin || Boolean(user?.permissions?.includes('reports:read'));

  const dateParams = useMemo(
    () => ({ from: fromDate || undefined, to: toDate || undefined }),
    [fromDate, toDate]
  );

  const occupancyQuery = useQuery({
    queryKey: ['reports', 'occupancy', dateParams],
    queryFn: () => api.reports.getOccupancy(dateParams),
    enabled: canReadReports && activeTab === 'occupancy-revenue',
  });

  const revenueQuery = useQuery({
    queryKey: ['reports', 'revenue', dateParams],
    queryFn: () => api.reports.getRevenue(dateParams),
    enabled: canReadReports && activeTab === 'occupancy-revenue',
  });

  const taxQuery = useQuery({
    queryKey: ['reports', 'tax', dateParams],
    queryFn: () => api.reports.getTax(dateParams),
    enabled: canReadReports && activeTab === 'tax',
  });

  const visitorRegisterQuery = useQuery({
    queryKey: ['reports', 'visitor-register', dateParams],
    queryFn: () => api.reports.getVisitorRegister(dateParams),
    enabled: canReadReports && activeTab === 'visitor-register',
  });

  const cashCountsQuery = useQuery({
    queryKey: ['reports', 'cashier-shifts', dateParams, shiftStatus],
    queryFn: () =>
      api.reports.getCashierShifts({
        ...dateParams,
        status: shiftStatus === 'ALL' ? undefined : shiftStatus,
      }),
    enabled: canReadReports && activeTab === 'cashier-shifts',
  });

  const balancesQuery = useQuery({
    queryKey: ['reports', 'balances'],
    queryFn: () => api.reports.getBalances(),
    enabled: canReadReports && activeTab === 'balances',
  });

  const handleExportCsv = async (
    targetReport:
      | 'occupancy'
      | 'revenue'
      | 'tax'
      | 'visitor-register'
      | 'cashier-shifts'
      | 'balances'
  ) => {
    try {
      setExporting(targetReport);
      const params: Record<string, string | undefined> =
        targetReport === 'balances'
          ? {}
          : targetReport === 'cashier-shifts'
          ? {
              ...dateParams,
              status: shiftStatus === 'ALL' ? undefined : shiftStatus,
            }
          : dateParams;

      const csv = await api.reports.exportCsv(targetReport, params);
      const suffix = targetReport === 'balances' ? 'snapshot' : `${fromDate}-to-${toDate}`;
      downloadCsvFile(`${targetReport}-report-${suffix}.csv`, csv);
      toast.success('CSV export downloaded.', 'Export Ready');
    } catch (err) {
      const msg = isApiClientError(err) ? err.message : 'Unable to export report CSV.';
      toast.error(msg, 'Export Failed');
    } finally {
      setExporting(null);
    }
  };

  if (!canReadReports) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-2">
        <ShieldAlert className="w-8 h-8 text-amber-500 mx-auto" />
        <h1 className="text-lg font-bold text-slate-900">Reports Access Restricted</h1>
        <p className="text-sm text-slate-500 max-w-md mx-auto">
          Financial and operational reports require the{' '}
          <code className="px-1.5 py-0.5 rounded bg-slate-100">reports:read</code> permission
          (Accountant, Hotel Manager, or Super Admin).
        </p>
      </div>
    );
  }

  const tabs: Array<{ id: ReportTab; label: string; icon: React.ReactNode }> = [
    {
      id: 'occupancy-revenue',
      label: 'Occupancy & Revenue',
      icon: <BarChart3 className="w-4 h-4" />,
    },
    { id: 'tax', label: 'Tax & VAT', icon: <Receipt className="w-4 h-4" /> },
    {
      id: 'visitor-register',
      label: 'Visitor Register',
      icon: <ClipboardList className="w-4 h-4" />,
    },
    { id: 'cashier-shifts', label: 'Cashier Shifts', icon: <Coins className="w-4 h-4" /> },
    { id: 'balances', label: 'Balances', icon: <Wallet className="w-4 h-4" /> },
  ];

  return (
    <div className="space-y-6">
      {/* Header & Controls (hidden during print) */}
      <div className="print:hidden flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-2 border-b border-slate-200">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Financial & Operational Reports
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            SQL ledger aggregations in ETB with audit reconciliation, print sheets, and CSV exports.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {activeTab !== 'balances' && (
            <>
              <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-3 py-1.5">
                <span className="text-xs font-semibold text-slate-500">From</span>
                <input
                  type="date"
                  aria-label="Report start date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="text-xs font-medium text-slate-800 bg-transparent focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-3 py-1.5">
                <span className="text-xs font-semibold text-slate-500">To</span>
                <input
                  type="date"
                  aria-label="Report end date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="text-xs font-medium text-slate-800 bg-transparent focus:outline-none"
                />
              </div>
            </>
          )}

          {activeTab === 'cashier-shifts' && (
            <select
              aria-label="Shift status filter"
              value={shiftStatus}
              onChange={(e) => setShiftStatus(e.target.value as 'ALL' | 'OPEN' | 'CLOSED')}
              className="text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-xl px-3 py-2"
            >
              <option value="ALL">All Shifts</option>
              <option value="OPEN">Open Only</option>
              <option value="CLOSED">Closed Only</option>
            </select>
          )}

          {activeTab === 'occupancy-revenue' ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                disabled={exporting !== null}
                onClick={() => handleExportCsv('occupancy')}
              >
                <Download className="w-4 h-4 mr-1.5" />
                {exporting === 'occupancy' ? 'Exporting...' : 'Occupancy CSV'}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={exporting !== null}
                onClick={() => handleExportCsv('revenue')}
              >
                <Download className="w-4 h-4 mr-1.5" />
                {exporting === 'revenue' ? 'Exporting...' : 'Revenue CSV'}
              </Button>
            </>
          ) : (
            <>
              {activeTab === 'visitor-register' && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => window.print()}
                >
                  <Printer className="w-4 h-4 mr-1.5" />
                  Print Register
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                disabled={exporting !== null}
                onClick={() => handleExportCsv(activeTab)}
              >
                <Download className="w-4 h-4 mr-1.5" />
                {exporting ? 'Exporting...' : 'Export CSV'}
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Report Tabs (hidden during print) */}
      <div className="print:hidden flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition border ${
                active
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* 1. OCCUPANCY & REVENUE TAB (with Formula Definitions shown) */}
      {activeTab === 'occupancy-revenue' && (
        <div className="space-y-6">
          {/* KPI Formula Definitions */}
          <div
            className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2"
            data-testid="report-definitions"
          >
            <div className="flex items-center gap-2 text-xs font-bold text-slate-800 uppercase tracking-wider">
              <BookOpen className="w-4 h-4 text-emerald-600" />
              Formula Definitions & Ledger Rules
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs text-slate-600">
              <div className="bg-white rounded-xl border border-slate-200/80 p-3">
                <span className="font-semibold text-slate-900 block">Occupancy %</span>
                Room nights sold ÷ room nights available (rooms in{' '}
                <code className="text-[11px] bg-slate-100 px-1 rounded">OUT_OF_SERVICE</code> are
                excluded).
              </div>
              <div className="bg-white rounded-xl border border-slate-200/80 p-3">
                <span className="font-semibold text-slate-900 block">ADR</span>
                Room revenue (net of tax) ÷ room nights sold.
              </div>
              <div className="bg-white rounded-xl border border-slate-200/80 p-3">
                <span className="font-semibold text-slate-900 block">RevPAR</span>
                Room revenue (net of tax) ÷ room nights available.
              </div>
              <div className="bg-white rounded-xl border border-slate-200/80 p-3">
                <span className="font-semibold text-slate-900 block">Revenue Source</span>
                Derived strictly from the ledger (
                <code className="text-[11px] bg-slate-100 px-1 rounded">folio_charges</code> by{' '}
                <code className="text-[11px] bg-slate-100 px-1 rounded">businessDate</code>), never{' '}
                <code className="text-[11px] bg-slate-100 px-1 rounded">
                  reservation.totalAmount
                </code>
                .
              </div>
            </div>
          </div>

          {occupancyQuery.isLoading || revenueQuery.isLoading ? (
            <div className="h-48 rounded-2xl bg-white border border-slate-200 animate-pulse" />
          ) : (
            <>
              {occupancyQuery.data && (
                <>
                  <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
                    <StatCard
                      label="Occupancy %"
                      value={`${occupancyQuery.data.summary.occupancyPercent.toFixed(2)}%`}
                      sub={`${occupancyQuery.data.summary.totalRoomNightsSold} / ${occupancyQuery.data.summary.totalRoomNightsAvailable} room nights`}
                    />
                    <StatCard
                      label="Room Nights Sold"
                      value={String(occupancyQuery.data.summary.totalRoomNightsSold)}
                      sub={`${occupancyQuery.data.summary.activeRoomsCount} sellable rooms/day`}
                    />
                    <StatCard
                      label="Room Revenue (Net)"
                      value={formatEtb(occupancyQuery.data.summary.totalRoomRevenueNet)}
                      sub={`${occupancyQuery.data.summary.daysCount} days`}
                    />
                    <StatCard
                      label="ADR"
                      value={formatEtb(occupancyQuery.data.summary.adr)}
                      sub="Room Rev Net ÷ Sold"
                    />
                    <StatCard
                      label="RevPAR"
                      value={formatEtb(occupancyQuery.data.summary.revpar)}
                      sub="Room Rev Net ÷ Available"
                    />
                  </div>

                  <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
                    <div className="px-4 py-3 border-b border-slate-100 font-bold text-sm text-slate-900">
                      Daily Occupancy, ADR & RevPAR
                    </div>
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                        <tr>
                          <th className="px-4 py-2.5">Date</th>
                          <th className="px-4 py-2.5 text-right">Rooms Sold</th>
                          <th className="px-4 py-2.5 text-right">Rooms Available</th>
                          <th className="px-4 py-2.5 text-right">Occupancy %</th>
                          <th className="px-4 py-2.5 text-right">Room Rev (Net)</th>
                          <th className="px-4 py-2.5 text-right">ADR</th>
                          <th className="px-4 py-2.5 text-right">RevPAR</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {occupancyQuery.data.daily.map((row) => (
                          <tr key={row.date} className="hover:bg-slate-50/70">
                            <td className="px-4 py-2.5 font-medium text-slate-900">{row.date}</td>
                            <td className="px-4 py-2.5 text-right">{row.roomsSold}</td>
                            <td className="px-4 py-2.5 text-right">{row.roomsAvailable}</td>
                            <td className="px-4 py-2.5 text-right font-semibold text-emerald-700">
                              {row.occupancyPercent.toFixed(2)}%
                            </td>
                            <td className="px-4 py-2.5 text-right font-medium">
                              {formatEtb(row.roomRevenueNet)}
                            </td>
                            <td className="px-4 py-2.5 text-right">{formatEtb(row.adr)}</td>
                            <td className="px-4 py-2.5 text-right">{formatEtb(row.revpar)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {revenueQuery.data && (
                <>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <StatCard
                      label="Total Net Revenue"
                      value={formatEtb(revenueQuery.data.summary.totalNetRevenue)}
                      sub={`Rooms ${formatEtb(revenueQuery.data.summary.totalRoomRevenueNet)}`}
                    />
                    <StatCard
                      label="Non-Room Net Revenue"
                      value={formatEtb(revenueQuery.data.summary.totalNonRoomNetRevenue)}
                      sub="Services, fees & ancillary"
                    />
                    <StatCard
                      label="Taxes Posted"
                      value={formatEtb(revenueQuery.data.summary.totalTax)}
                      sub={`Gross ${formatEtb(revenueQuery.data.summary.totalGrossRevenue)}`}
                    />
                    <StatCard
                      label="Net Cash Collected"
                      value={formatEtb(revenueQuery.data.summary.netPaymentsCollected)}
                      sub={`Refunds ${formatEtb(revenueQuery.data.summary.totalRefundsIssued)}`}
                    />
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
                      <div className="px-4 py-3 border-b border-slate-100 font-bold text-sm text-slate-900">
                        Ledger Revenue by Charge Category
                      </div>
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                          <tr>
                            <th className="px-4 py-2.5">Category</th>
                            <th className="px-4 py-2.5 text-right">Entries</th>
                            <th className="px-4 py-2.5 text-right">Amount (ETB)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {revenueQuery.data.byChargeCategory.length === 0 ? (
                            <tr>
                              <td colSpan={3} className="px-4 py-6 text-center text-slate-500">
                                No ledger charges in selected date range.
                              </td>
                            </tr>
                          ) : (
                            revenueQuery.data.byChargeCategory.map((c) => (
                              <tr key={c.category}>
                                <td className="px-4 py-2.5 font-semibold text-slate-900">
                                  {c.category}
                                </td>
                                <td className="px-4 py-2.5 text-right">{c.entryCount}</td>
                                <td className="px-4 py-2.5 text-right font-medium">
                                  {formatEtb(c.amount)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>

                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
                      <div className="px-4 py-3 border-b border-slate-100 font-bold text-sm text-slate-900">
                        Collections by Payment Method
                      </div>
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                          <tr>
                            <th className="px-4 py-2.5">Method</th>
                            <th className="px-4 py-2.5 text-right">Payments</th>
                            <th className="px-4 py-2.5 text-right">Refunds</th>
                            <th className="px-4 py-2.5 text-right">Net Collected</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {revenueQuery.data.byPaymentMethod.length === 0 ? (
                            <tr>
                              <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                                No completed payments or refunds in selected date range.
                              </td>
                            </tr>
                          ) : (
                            revenueQuery.data.byPaymentMethod.map((m) => (
                              <tr key={m.method}>
                                <td className="px-4 py-2.5 font-semibold text-slate-900">
                                  {m.method}
                                </td>
                                <td className="px-4 py-2.5 text-right">
                                  {formatEtb(m.paymentsTotal)} ({m.paymentsCount})
                                </td>
                                <td className="px-4 py-2.5 text-right text-rose-600">
                                  {formatEtb(m.refundsTotal)} ({m.refundsCount})
                                </td>
                                <td className="px-4 py-2.5 text-right font-bold text-slate-900">
                                  {formatEtb(m.netCollected)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}

      {/* 2. TAX & VAT TAB */}
      {activeTab === 'tax' && (
        <div className="space-y-5">
          {taxQuery.isLoading ? (
            <div className="h-48 rounded-2xl bg-white border border-slate-200 animate-pulse" />
          ) : taxQuery.data ? (
            <>
              <div
                className={`rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  taxQuery.data.reconciliation.reconciled
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
              >
                <div className="flex items-center gap-2.5 text-xs font-semibold">
                  <CheckCircle2 className="w-5 h-5 shrink-0" />
                  <span>
                    {taxQuery.data.reconciliation.reconciled
                      ? 'Reconciled to the cent: Invoice lines match issued invoices and credit notes.'
                      : `Reconciliation mismatch detected (${formatEtb(taxQuery.data.reconciliation.difference)}).`}
                  </span>
                </div>
                <div className="text-xs font-medium">
                  {taxQuery.data.reconciliation.invoiceCount} Invoices /{' '}
                  {taxQuery.data.reconciliation.creditNoteCount} Credit Notes
                </div>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
                <StatCard label="Net Subtotal" value={formatEtb(taxQuery.data.netAmount)} />
                <StatCard label="Lodging Tax" value={formatEtb(taxQuery.data.lodgingTaxAmount)} />
                <StatCard label="VAT" value={formatEtb(taxQuery.data.vatAmount)} />
                <StatCard label="Other Taxes" value={formatEtb(taxQuery.data.otherTaxAmount)} />
                <StatCard
                  label="Total Tax / Gross"
                  value={formatEtb(taxQuery.data.totalTax)}
                  sub={`Gross ${formatEtb(taxQuery.data.totalAmount)}`}
                />
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
                <div className="px-4 py-3 border-b border-slate-100 font-bold text-sm text-slate-900 flex items-center gap-2">
                  <Calculator className="w-4 h-4 text-emerald-600" />
                  Tax & VAT Breakdown by Code (Credit Notes Included as Negatives)
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <tr>
                      <th className="px-4 py-2.5">Tax Code</th>
                      <th className="px-4 py-2.5 text-right">Invoice Lines</th>
                      <th className="px-4 py-2.5 text-right">Invoiced Tax</th>
                      <th className="px-4 py-2.5 text-right">Credit Note Reduction</th>
                      <th className="px-4 py-2.5 text-right">Net Tax Payable</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {taxQuery.data.taxBreakdown.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                          No invoice tax lines in this period.
                        </td>
                      </tr>
                    ) : (
                      taxQuery.data.taxBreakdown.map((t) => (
                        <tr key={t.taxCode}>
                          <td className="px-4 py-2.5 font-bold text-slate-900">{t.taxCode}</td>
                          <td className="px-4 py-2.5 text-right">{t.lineCount}</td>
                          <td className="px-4 py-2.5 text-right">{formatEtb(t.invoiceTaxAmount)}</td>
                          <td className="px-4 py-2.5 text-right text-rose-600">
                            {formatEtb(t.creditNoteTaxAmount)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-bold text-slate-900">
                            {formatEtb(t.netTaxAmount)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
                <div className="px-4 py-3 border-b border-slate-100 font-bold text-sm text-slate-900 flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-slate-600" />
                  Issued Invoices & Credit Notes
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <tr>
                      <th className="px-4 py-2.5">Number</th>
                      <th className="px-4 py-2.5">Type</th>
                      <th className="px-4 py-2.5">Buyer</th>
                      <th className="px-4 py-2.5">Issued</th>
                      <th className="px-4 py-2.5 text-right">Subtotal</th>
                      <th className="px-4 py-2.5 text-right">Lodging</th>
                      <th className="px-4 py-2.5 text-right">VAT</th>
                      <th className="px-4 py-2.5 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {taxQuery.data.documents.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                          No invoices or credit notes issued in this period.
                        </td>
                      </tr>
                    ) : (
                      taxQuery.data.documents.map((doc) => (
                        <tr key={doc.id}>
                          <td className="px-4 py-2.5 font-semibold text-slate-900">
                            {doc.invoiceNumber}
                          </td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                                doc.type === 'CREDIT_NOTE'
                                  ? 'bg-rose-50 text-rose-700'
                                  : 'bg-emerald-50 text-emerald-700'
                              }`}
                            >
                              {doc.type}
                            </span>
                          </td>
                          <td className="px-4 py-2.5">{doc.buyerName}</td>
                          <td className="px-4 py-2.5 text-slate-500">
                            {new Date(doc.issuedAt).toLocaleString()}
                          </td>
                          <td className="px-4 py-2.5 text-right">{formatEtb(doc.subtotal)}</td>
                          <td className="px-4 py-2.5 text-right">{formatEtb(doc.lodgingTaxAmount)}</td>
                          <td className="px-4 py-2.5 text-right">{formatEtb(doc.vatAmount)}</td>
                          <td className="px-4 py-2.5 text-right font-bold">{formatEtb(doc.totalAmount)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* 3. VISITOR REGISTER TAB (with Print Stylesheet & CSV) */}
      {activeTab === 'visitor-register' && (
        <div className="space-y-5 print-sheet-a4">
          {visitorRegisterQuery.isLoading ? (
            <div className="h-48 rounded-2xl bg-white border border-slate-200 animate-pulse" />
          ) : visitorRegisterQuery.data ? (
            <>
              {/* Dedicated Print Header (visible when printing) */}
              <div className="hidden print:block border-b border-slate-900 pb-3 mb-4">
                <h2 className="text-lg font-bold text-slate-900">
                  Hotel Visitor Register (Addis Ababa Lodging Regulation)
                </h2>
                <p className="text-xs text-slate-700 mt-1">
                  Period: {visitorRegisterQuery.data.from} to {visitorRegisterQuery.data.to} ·
                  Records: {visitorRegisterQuery.data.totalRecords} · Printed:{' '}
                  {new Date().toLocaleString()}
                </p>
                <p className="text-[11px] text-slate-600 mt-1">
                  {visitorRegisterQuery.data.regulatoryNotice}
                </p>
              </div>

              <div className="print:hidden rounded-2xl border border-amber-200 bg-amber-50/90 p-4 text-xs text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <span className="font-bold block">
                    Addis Ababa Lodging Regulation Visitor Register
                  </span>
                  <span>{visitorRegisterQuery.data.regulatoryNotice}</span>
                </div>
                <span
                  className={`px-3 py-1 rounded-full font-semibold shrink-0 ${
                    visitorRegisterQuery.data.unmasked
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-slate-200 text-slate-800'
                  }`}
                >
                  {visitorRegisterQuery.data.unmasked
                    ? 'Full IDs (Unmasked — Audited)'
                    : 'Masked IDs (Last 3 Visible)'}
                </span>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto print:border-slate-400 print:rounded-none print:shadow-none">
                <div className="px-4 py-3 border-b border-slate-100 font-bold text-sm text-slate-900 print:hidden">
                  Registered Primary & Companion Guests ({visitorRegisterQuery.data.totalRecords})
                </div>
                <table className="w-full text-left text-xs print:text-[11px]">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <tr>
                      <th className="px-4 py-2.5 print:px-2 print:py-1.5">Room</th>
                      <th className="px-4 py-2.5 print:px-2 print:py-1.5">Guest Name</th>
                      <th className="px-4 py-2.5 print:px-2 print:py-1.5">Role</th>
                      <th className="px-4 py-2.5 print:px-2 print:py-1.5">Nationality</th>
                      <th className="px-4 py-2.5 print:px-2 print:py-1.5">ID Type</th>
                      <th className="px-4 py-2.5 print:px-2 print:py-1.5">ID Number</th>
                      <th className="px-4 py-2.5 print:px-2 print:py-1.5">Arrival</th>
                      <th className="px-4 py-2.5 print:px-2 print:py-1.5">Departure</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visitorRegisterQuery.data.entries.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                          No registered stays overlapping the selected dates.
                        </td>
                      </tr>
                    ) : (
                      visitorRegisterQuery.data.entries.map((entry) => (
                        <tr
                          key={`${entry.reservationId}-${entry.guestId}`}
                          className="hover:bg-slate-50/70"
                        >
                          <td className="px-4 py-2.5 print:px-2 print:py-1.5 font-semibold text-slate-900">
                            {entry.roomNumber ? `Rm ${entry.roomNumber}` : 'Unassigned'}
                          </td>
                          <td className="px-4 py-2.5 print:px-2 print:py-1.5 font-medium">
                            {entry.fullName}
                          </td>
                          <td className="px-4 py-2.5 print:px-2 print:py-1.5">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                                entry.isPrimary
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-slate-100 text-slate-700'
                              }`}
                            >
                              {entry.guestRole}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 print:px-2 print:py-1.5">
                            {entry.nationality ?? '—'}
                          </td>
                          <td className="px-4 py-2.5 print:px-2 print:py-1.5">
                            {entry.idType ?? '—'}
                          </td>
                          <td className="px-4 py-2.5 print:px-2 print:py-1.5 font-mono text-slate-800">
                            {entry.idNumber ?? '—'}
                          </td>
                          <td className="px-4 py-2.5 print:px-2 print:py-1.5">{entry.arrivalDate}</td>
                          <td className="px-4 py-2.5 print:px-2 print:py-1.5">
                            {entry.departureDate}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* 4. CASHIER SHIFTS (CASH COUNTS) TAB */}
      {activeTab === 'cashier-shifts' && (
        <div className="space-y-5">
          {cashCountsQuery.isLoading ? (
            <div className="h-48 rounded-2xl bg-white border border-slate-200 animate-pulse" />
          ) : cashCountsQuery.data ? (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard
                  label="Total Expected Cash"
                  value={formatEtb(cashCountsQuery.data.summary.totalExpectedCash)}
                  sub={`${cashCountsQuery.data.summary.totalShifts} shift(s)`}
                />
                <StatCard
                  label="Total Counted Cash"
                  value={formatEtb(cashCountsQuery.data.summary.totalCountedCash)}
                  sub={`${cashCountsQuery.data.summary.closedShiftsCount} closed / ${cashCountsQuery.data.summary.openShiftsCount} open`}
                />
                <StatCard
                  label="Net Cash Variance"
                  value={formatEtb(cashCountsQuery.data.summary.totalVariance)}
                  sub={`${cashCountsQuery.data.summary.shiftsWithVarianceCount} shift(s) with variance`}
                />
                <StatCard
                  label="Net Cash Activity"
                  value={formatEtb(
                    cashCountsQuery.data.summary.totalCashPayments -
                      cashCountsQuery.data.summary.totalCashRefunds
                  )}
                  sub={`Float ${formatEtb(cashCountsQuery.data.summary.totalOpeningFloat)}`}
                />
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
                <div className="px-4 py-3 border-b border-slate-100 font-bold text-sm text-slate-900">
                  Cash Counts Reconciliation by Shift
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <tr>
                      <th className="px-4 py-2.5">Cashier</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Opened</th>
                      <th className="px-4 py-2.5 text-right">Opening Float</th>
                      <th className="px-4 py-2.5 text-right">Cash In</th>
                      <th className="px-4 py-2.5 text-right">Cash Refunds</th>
                      <th className="px-4 py-2.5 text-right">Expected Cash</th>
                      <th className="px-4 py-2.5 text-right">Counted Cash</th>
                      <th className="px-4 py-2.5 text-right">Variance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {cashCountsQuery.data.shifts.length === 0 ? (
                      <tr>
                        <td colSpan={9} className="px-4 py-6 text-center text-slate-500">
                          No cashier shifts found in the selected period.
                        </td>
                      </tr>
                    ) : (
                      cashCountsQuery.data.shifts.map((s) => (
                        <tr key={s.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5">
                            <div className="font-semibold text-slate-900">{s.cashierName}</div>
                            <div className="text-[11px] text-slate-500">{s.cashierEmail}</div>
                          </td>
                          <td className="px-4 py-2.5">
                            <StatusPill status={s.status} size="sm" />
                          </td>
                          <td className="px-4 py-2.5 text-slate-600">
                            {new Date(s.openedAt).toLocaleString()}
                          </td>
                          <td className="px-4 py-2.5 text-right">{formatEtb(s.openingFloat)}</td>
                          <td className="px-4 py-2.5 text-right text-emerald-700">
                            {formatEtb(s.cashPayments)}
                          </td>
                          <td className="px-4 py-2.5 text-right text-rose-600">
                            {formatEtb(s.cashRefunds)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold">
                            {formatEtb(s.expectedCash)}
                          </td>
                          <td className="px-4 py-2.5 text-right">{formatEtb(s.countedCash)}</td>
                          <td
                            className={`px-4 py-2.5 text-right font-bold ${
                              s.variance === null
                                ? 'text-slate-400'
                                : s.variance === 0
                                ? 'text-emerald-700'
                                : 'text-amber-700'
                            }`}
                          >
                            {formatEtb(s.variance)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* 5. BALANCES TAB */}
      {activeTab === 'balances' && (
        <div className="space-y-5">
          {balancesQuery.isLoading ? (
            <div className="h-48 rounded-2xl bg-white border border-slate-200 animate-pulse" />
          ) : balancesQuery.data ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <StatCard
                  label="In-House Open Balances"
                  value={formatEtb(balancesQuery.data.summary.inHouseTotalBalance)}
                  sub={`${balancesQuery.data.summary.inHouseCount} folio(s)`}
                />
                <StatCard
                  label="Post-Checkout Balances"
                  value={formatEtb(balancesQuery.data.summary.postCheckoutTotalBalance)}
                  sub={`${balancesQuery.data.summary.postCheckoutCount} folio(s)`}
                />
                <StatCard
                  label="Combined Outstanding"
                  value={formatEtb(balancesQuery.data.summary.combinedTotalBalance)}
                  sub="Charges − Completed Payments + Refunds"
                />
              </div>

              <BalanceTable
                title="In-House Guests With Open Balance"
                emptyMessage="All currently checked-in folios have a zero balance."
                rows={balancesQuery.data.inHouseBalances}
              />

              <BalanceTable
                title="Folios With Remaining Balance After Check-Out"
                emptyMessage="No checked-out folios have an outstanding balance or credit."
                rows={balancesQuery.data.postCheckoutBalances}
              />
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="text-lg font-bold text-slate-900 mt-1">{value}</div>
      {sub && <div className="text-[11px] text-slate-500 mt-0.5">{sub}</div>}
    </div>
  );
}

function BalanceTable({
  title,
  emptyMessage,
  rows,
}: {
  title: string;
  emptyMessage: string;
  rows: Array<{
    folioId: string;
    folioNumber: string;
    folioStatus: string;
    confirmationNumber: string;
    roomNumber: string | null;
    guestName: string;
    checkInDate: string;
    checkOutDate: string;
    totalCharges: number;
    totalPayments: number;
    totalRefunds: number;
    balance: number;
  }>;
}) {
  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
      <div className="px-4 py-3 border-b border-slate-100 font-bold text-sm text-slate-900">
        {title}
      </div>
      <table className="w-full text-left text-xs">
        <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
          <tr>
            <th className="px-4 py-2.5">Folio</th>
            <th className="px-4 py-2.5">Guest</th>
            <th className="px-4 py-2.5">Room / Conf</th>
            <th className="px-4 py-2.5">Dates</th>
            <th className="px-4 py-2.5">Folio Status</th>
            <th className="px-4 py-2.5 text-right">Charges</th>
            <th className="px-4 py-2.5 text-right">Payments</th>
            <th className="px-4 py-2.5 text-right">Balance</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.length === 0 ? (
            <tr>
              <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                {emptyMessage}
              </td>
            </tr>
          ) : (
            rows.map((r) => (
              <tr key={r.folioId} className="hover:bg-slate-50/70">
                <td className="px-4 py-2.5 font-semibold text-slate-900">{r.folioNumber}</td>
                <td className="px-4 py-2.5 font-medium">{r.guestName}</td>
                <td className="px-4 py-2.5 text-slate-600">
                  {r.roomNumber ? `Rm ${r.roomNumber}` : 'Unassigned'} · {r.confirmationNumber}
                </td>
                <td className="px-4 py-2.5 text-slate-500">
                  {r.checkInDate} → {r.checkOutDate}
                </td>
                <td className="px-4 py-2.5">
                  <StatusPill status={r.folioStatus} size="sm" />
                </td>
                <td className="px-4 py-2.5 text-right">{formatEtb(r.totalCharges)}</td>
                <td className="px-4 py-2.5 text-right text-emerald-700">
                  {formatEtb(r.totalPayments - r.totalRefunds)}
                </td>
                <td
                  className={`px-4 py-2.5 text-right font-bold ${
                    r.balance > 0 ? 'text-rose-700' : 'text-amber-700'
                  }`}
                >
                  {formatEtb(r.balance)}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
