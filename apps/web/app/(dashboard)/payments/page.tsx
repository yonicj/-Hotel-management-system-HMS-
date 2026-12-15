'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowRight,
  CreditCard,
  RefreshCw,
  RotateCcw,
  Search,
  Wallet,
} from 'lucide-react';
import { Column, DataTable, SlideOverDrawer, useToast } from '@ehms/ui';
import type {
  ListPaymentsResponse,
  PaymentLedgerItem,
  PaymentMethod,
  RefundLedgerItem,
} from '@ehms/api-client';
import { api } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';
import {
  ELECTRONIC_PAYMENT_METHODS,
  formatDateTime,
  formatETB,
  formatPaymentMethodLabel,
  getBillingCapabilities,
  parseBillingError,
  PAYMENT_METHOD_OPTIONS,
} from '@/features/billing/utils';

export default function PaymentsPage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const user = useAuthStore((s) => s.user);
  const caps = getBillingCapabilities(user);

  const [activeTab, setActiveTab] = useState<'payments' | 'refunds'>('payments');
  const [methodFilter, setMethodFilter] = useState<'ALL' | PaymentMethod>('ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [page, setPage] = useState(1);

  const [appliedFilters, setAppliedFilters] = useState<{
    method?: PaymentMethod;
    from?: string;
    to?: string;
    search?: string;
  }>({});

  // Quick Refund Drawer State
  const [refundTarget, setRefundTarget] = useState<PaymentLedgerItem | null>(null);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundMethod, setRefundMethod] = useState<string>('CASH');
  const [refundRef, setRefundRef] = useState('');
  const [refundReason, setRefundReason] = useState('');

  const { data: currentShift } = useQuery({
    queryKey: ['cashier-shifts', 'current'],
    queryFn: () => api.cashierShifts.getCurrent(),
  });

  const { data, isLoading, isFetching, refetch } = useQuery<ListPaymentsResponse>({
    queryKey: ['billing', 'payments', appliedFilters, page],
    queryFn: () =>
      api.billing.listPayments({
        ...appliedFilters,
        page,
        limit: 25,
      }),
  });

  const addRefundMutation = useMutation({
    mutationFn: () =>
      api.billing.addRefund(refundTarget!.folioId, {
        paymentId: refundTarget!.id,
        amount: Number(refundAmount),
        method: refundMethod,
        reason: refundReason.trim(),
        ...(ELECTRONIC_PAYMENT_METHODS.has(refundMethod) && refundRef.trim()
          ? { referenceNumber: refundRef.trim() }
          : {}),
      }),
    onSuccess: (ref) => {
      setRefundTarget(null);
      setRefundAmount('');
      setRefundRef('');
      setRefundReason('');
      toast.success(`Refund of ${formatETB(ref.amount)} recorded.`, 'Refund Recorded');
      queryClient.invalidateQueries({ queryKey: ['billing'] });
      queryClient.invalidateQueries({ queryKey: ['cashier-shifts'] });
    },
    onError: (err) => {
      const parsed = parseBillingError(err, 'Failed to process refund');
      toast.error(parsed.message, parsed.title);
    },
  });

  const handleApplyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedFilters({
      ...(methodFilter !== 'ALL' ? { method: methodFilter } : {}),
      ...(fromDate ? { from: fromDate } : {}),
      ...(toDate ? { to: toDate } : {}),
      ...(searchInput.trim() ? { search: searchInput.trim() } : {}),
    });
  };

  const handleResetFilters = () => {
    setMethodFilter('ALL');
    setFromDate('');
    setToDate('');
    setSearchInput('');
    setPage(1);
    setAppliedFilters({});
  };

  const paymentColumns: Column<PaymentLedgerItem>[] = [
    {
      key: 'guest',
      header: 'Guest & Stay',
      render: (p) => (
        <div>
          <div className="text-xs font-semibold text-slate-900">{p.guestName}</div>
          <div className="text-[11px] text-slate-500 font-mono">{p.confirmationNumber}</div>
        </div>
      ),
    },
    {
      key: 'folio',
      header: 'Folio',
      render: (p) => (
        <Link
          href={`/folios/${p.folioId}`}
          className="font-mono text-xs font-bold text-emerald-700 hover:underline"
        >
          {p.folioNumber}
        </Link>
      ),
    },
    {
      key: 'method',
      header: 'Method & Ref',
      render: (p) => (
        <div>
          <div className="text-xs font-semibold text-slate-800">
            {formatPaymentMethodLabel(p.method)}
          </div>
          <div className="text-[11px] text-slate-500 font-mono">
            {p.referenceNumber || 'No reference'}
          </div>
        </div>
      ),
    },
    {
      key: 'amount',
      header: 'Amount (ETB)',
      render: (p) => (
        <div>
          <div className="text-xs font-bold text-emerald-700 tabular-nums">
            {formatETB(p.amount)}
          </div>
          {p.refundedAmount > 0 && (
            <div className="text-[10px] text-amber-700 tabular-nums">
              Refunded: {formatETB(p.refundedAmount)}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (p) => (
        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
          {p.status}
        </span>
      ),
    },
    {
      key: 'processedAt',
      header: 'Processed',
      render: (p) => (
        <span className="text-xs text-slate-600">{formatDateTime(p.processedAt)}</span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (p) => (
        <div className="flex items-center gap-2">
          {caps.canRefundPayment &&
            p.folioStatus === 'OPEN' &&
            p.status === 'COMPLETED' &&
            p.remainingRefundable > 0 && (
              <button
                type="button"
                onClick={() => {
                  setRefundTarget(p);
                  setRefundAmount(p.remainingRefundable.toFixed(2));
                  setRefundMethod(p.method);
                  setRefundRef('');
                  setRefundReason('');
                }}
                className="px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-amber-300 text-amber-800 hover:bg-amber-50 inline-flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                Refund
              </button>
            )}
          <Link
            href={`/folios/${p.folioId}`}
            className="text-[11px] font-semibold text-slate-600 hover:text-slate-900"
          >
            Folio →
          </Link>
        </div>
      ),
    },
  ];

  const refundColumns: Column<RefundLedgerItem>[] = [
    {
      key: 'folio',
      header: 'Folio',
      render: (r) => (
        <Link
          href={`/folios/${r.folioId}`}
          className="font-mono text-xs font-bold text-emerald-700 hover:underline"
        >
          {r.folioNumber}
        </Link>
      ),
    },
    {
      key: 'method',
      header: 'Method & Ref',
      render: (r) => (
        <div>
          <div className="text-xs font-semibold text-slate-800">
            {formatPaymentMethodLabel(r.method)}
          </div>
          <div className="text-[11px] text-slate-500 font-mono">
            {r.referenceNumber || 'No reference'}
          </div>
        </div>
      ),
    },
    {
      key: 'reason',
      header: 'Refund Reason',
      render: (r) => <span className="text-xs text-slate-700">{r.reason}</span>,
    },
    {
      key: 'amount',
      header: 'Refunded (ETB)',
      render: (r) => (
        <span className="text-xs font-bold text-amber-800 tabular-nums">
          {formatETB(r.amount)}
        </span>
      ),
    },
    {
      key: 'processedAt',
      header: 'Processed',
      render: (r) => (
        <span className="text-xs text-slate-600">{formatDateTime(r.processedAt)}</span>
      ),
    },
  ];

  const payments = data?.items ?? [];
  const refunds = data?.refunds ?? [];
  const summaryByMethod = data?.summaryByMethod ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Payments & Refunds Ledger
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Track Cash, Telebirr, CBE Birr, Card, and Bank Transfer receipts in ETB across hotel folios.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/folios"
            className="px-3.5 py-2 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl hover:bg-emerald-100"
          >
            Record Payment on Folio →
          </Link>
          <button
            type="button"
            onClick={() => refetch()}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 inline-flex items-center gap-2 shadow-sm"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Shift Status Notice */}
      {!currentShift ? (
        <div className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              <strong>No Open Cashier Shift:</strong> Recording CASH payments or CASH refunds will
              return <code className="font-mono">SHIFT_REQUIRED</code> until you open a shift.
            </span>
          </div>
          <Link
            href="/cashier"
            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold inline-flex items-center gap-1"
          >
            Open Shift <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      ) : (
        <div className="rounded-2xl bg-emerald-50/70 border border-emerald-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-emerald-900">
          <div className="flex items-center gap-2.5">
            <Wallet className="w-4 h-4 text-emerald-700" />
            <span>
              Active cashier shift OPEN · Expected Drawer Cash:{' '}
              <strong>{formatETB(currentShift.expectedCash ?? 0)}</strong>
            </span>
          </div>
          <Link href="/cashier" className="font-semibold text-emerald-800 hover:underline">
            Reconcile / Close Shift →
          </Link>
        </div>
      )}

      {/* Totals by Method Cards */}
      {summaryByMethod.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
          {summaryByMethod.map((entry) => (
            <div
              key={entry.method}
              className="bg-white rounded-xl border border-slate-200 px-3.5 py-3 shadow-sm"
            >
              <div className="text-[11px] font-semibold text-slate-500 truncate">
                {formatPaymentMethodLabel(entry.method)}
              </div>
              <div className="text-sm font-bold text-slate-900 mt-0.5 tabular-nums">
                {formatETB(entry.total)}
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">
                {entry.count} payment{entry.count === 1 ? '' : 's'}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Filters */}
      <search>
        <form
          onSubmit={handleApplyFilters}
          className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end"
        >
          <div>
            <label htmlFor="pay-filter-method" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Method
            </label>
            <select
              id="pay-filter-method"
              value={methodFilter}
              onChange={(e) => setMethodFilter(e.target.value as 'ALL' | PaymentMethod)}
              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
            >
              <option value="ALL">All Methods</option>
              {PAYMENT_METHOD_OPTIONS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="pay-filter-from" className="block text-[11px] font-semibold text-slate-600 mb-1">
              From Date
            </label>
            <input
              id="pay-filter-from"
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>

          <div>
            <label htmlFor="pay-filter-to" className="block text-[11px] font-semibold text-slate-600 mb-1">
              To Date
            </label>
            <input
              id="pay-filter-to"
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>

          <div>
            <label htmlFor="pay-filter-search" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Reference / Guest / Folio
            </label>
            <input
              id="pay-filter-search"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Ref #, folio, guest..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>

          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="flex-1 px-3 py-2 text-xs font-semibold rounded-xl bg-slate-900 text-white hover:bg-slate-800 inline-flex items-center justify-center gap-1.5"
            >
              <Search className="w-3.5 h-3.5" />
              Filter
            </button>
            <button
              type="button"
              onClick={handleResetFilters}
              className="px-3 py-2 text-xs font-medium rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50"
            >
              Reset
            </button>
          </div>
        </form>
      </search>

      {/* Tabs + Table */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="inline-flex bg-slate-100 p-1 rounded-xl text-xs">
            <button
              type="button"
              onClick={() => setActiveTab('payments')}
              className={`px-4 py-1.5 rounded-lg font-semibold transition ${
                activeTab === 'payments'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Payments ({data?.pagination.total ?? payments.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('refunds')}
              className={`px-4 py-1.5 rounded-lg font-semibold transition ${
                activeTab === 'refunds'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Refunds ({refunds.length})
            </button>
          </div>

          {activeTab === 'payments' && data && data.pagination.totalPages > 1 && (
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1 rounded-lg border border-slate-200 bg-white disabled:opacity-40"
              >
                Previous
              </button>
              <span className="text-slate-600">
                Page {page} of {data.pagination.totalPages}
              </span>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-3 py-1 rounded-lg border border-slate-200 bg-white disabled:opacity-40"
              >
                Next
              </button>
            </div>
          )}
        </div>

        {activeTab === 'payments' ? (
          <DataTable
            data={payments}
            columns={paymentColumns}
            isLoading={isLoading}
            emptyState={
              <div className="py-12 text-center space-y-2">
                <CreditCard className="w-10 h-10 text-slate-300 mx-auto" />
                <div className="text-sm font-semibold text-slate-800">No payments recorded</div>
                <p className="text-xs text-slate-500">
                  Open a guest folio or check-in stay drawer to record a payment or deposit.
                </p>
              </div>
            }
          />
        ) : (
          <DataTable
            data={refunds}
            columns={refundColumns}
            isLoading={isLoading}
            emptyState={
              <div className="py-12 text-center space-y-2">
                <RotateCcw className="w-10 h-10 text-slate-300 mx-auto" />
                <div className="text-sm font-semibold text-slate-800">No refunds recorded</div>
                <p className="text-xs text-slate-500">
                  Refunds issued against completed payments appear here with their audit reasons.
                </p>
              </div>
            }
          />
        )}
      </div>

      {/* Role-gated Refund Drawer */}
      <SlideOverDrawer
        isOpen={Boolean(refundTarget)}
        onClose={() => setRefundTarget(null)}
        title="Refund Completed Payment"
        description="Total refunds against a single payment are capped at its paid amount."
        size="sm"
      >
        {refundTarget && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              addRefundMutation.mutate();
            }}
            className="space-y-4"
          >
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-xs space-y-1">
              <div className="font-bold text-slate-900">
                {refundTarget.guestName} · Folio {refundTarget.folioNumber}
              </div>
              <div className="text-slate-600">
                Original: {formatPaymentMethodLabel(refundTarget.method)} (
                {formatETB(refundTarget.amount)})
              </div>
              <div className="text-slate-700 font-semibold">
                Max refundable: {formatETB(refundTarget.remainingRefundable)}
              </div>
            </div>

            {refundMethod === 'CASH' && !currentShift && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
                <strong>SHIFT_REQUIRED:</strong> Open a cashier shift at{' '}
                <Link href="/cashier" className="underline font-semibold">
                  /cashier
                </Link>{' '}
                before issuing a CASH refund.
              </div>
            )}

            <div>
              <label htmlFor="ledger-ref-amt" className="block text-xs font-semibold text-slate-700 mb-1">
                Refund Amount (ETB) <span className="text-rose-500">*</span>
              </label>
              <input
                id="ledger-ref-amt"
                type="number"
                min="0.01"
                max={refundTarget.remainingRefundable}
                step="0.01"
                required
                value={refundAmount}
                onChange={(e) => setRefundAmount(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="ledger-ref-method" className="block text-xs font-semibold text-slate-700 mb-1">
                Refund Method <span className="text-rose-500">*</span>
              </label>
              <select
                id="ledger-ref-method"
                value={refundMethod}
                onChange={(e) => {
                  setRefundMethod(e.target.value);
                  if (!ELECTRONIC_PAYMENT_METHODS.has(e.target.value)) {
                    setRefundRef('');
                  }
                }}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
              >
                {PAYMENT_METHOD_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            {ELECTRONIC_PAYMENT_METHODS.has(refundMethod) && (
              <div>
                <label htmlFor="ledger-ref-num" className="block text-xs font-semibold text-slate-700 mb-1">
                  Reference Number ({formatPaymentMethodLabel(refundMethod)}){' '}
                  <span className="text-rose-500">*</span>
                </label>
                <input
                  id="ledger-ref-num"
                  type="text"
                  required
                  value={refundRef}
                  onChange={(e) => setRefundRef(e.target.value)}
                  placeholder="Transfer / refund reference"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
            )}

            <div>
              <label htmlFor="ledger-ref-reason" className="block text-xs font-semibold text-slate-700 mb-1">
                Reason <span className="text-rose-500">*</span>
              </label>
              <textarea
                id="ledger-ref-reason"
                rows={3}
                required
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="Reason for refund..."
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  addRefundMutation.isPending ||
                  !(Number(refundAmount) > 0) ||
                  Number(refundAmount) > refundTarget.remainingRefundable ||
                  !refundReason.trim() ||
                  (ELECTRONIC_PAYMENT_METHODS.has(refundMethod) && !refundRef.trim())
                }
                className="px-4 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-xl disabled:opacity-50"
              >
                {addRefundMutation.isPending ? 'Recording...' : 'Confirm Refund'}
              </button>
            </div>
          </form>
        )}
      </SlideOverDrawer>
    </div>
  );
}
