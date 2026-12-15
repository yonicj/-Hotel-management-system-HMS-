'use client';

import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Lock,
  PlayCircle,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import { Column, ConfirmDialog, DataTable, StatusPill, useToast } from '@ehms/ui';
import type { CashierShiftItem, CashierShiftStatus } from '@ehms/api-client';
import { api } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';
import {
  formatDateTime,
  formatETB,
  formatPaymentMethodLabel,
  getBillingCapabilities,
  parseBillingError,
} from '@/features/billing/utils';

export default function CashierPage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const user = useAuthStore((s) => s.user);
  const caps = getBillingCapabilities(user);

  // Open Shift Form State
  const [openingFloat, setOpeningFloat] = useState('0');
  const [openNotes, setOpenNotes] = useState('');

  // Close Shift Form State
  const [actualCash, setActualCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [isCloseConfirmOpen, setIsCloseConfirmOpen] = useState(false);

  // History Filter State
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'ALL' | CashierShiftStatus>('ALL');

  const {
    data: currentShift,
    isLoading: isLoadingCurrent,
    refetch: refetchCurrent,
  } = useQuery<CashierShiftItem | null>({
    queryKey: ['cashier-shifts', 'current'],
    queryFn: () => api.cashierShifts.getCurrent(),
  });

  const {
    data: shifts = [],
    isLoading: isLoadingShifts,
    isFetching: isFetchingShifts,
    refetch: refetchShifts,
  } = useQuery<CashierShiftItem[]>({
    queryKey: ['cashier-shifts', 'list', historyStatusFilter],
    queryFn: () =>
      api.cashierShifts.list(
        historyStatusFilter === 'ALL' ? undefined : { status: historyStatusFilter }
      ),
  });

  const openShiftMutation = useMutation({
    mutationFn: () =>
      api.cashierShifts.open({
        openingFloat: Number(openingFloat || 0),
        ...(openNotes.trim() ? { notes: openNotes.trim() } : {}),
      }),
    onSuccess: (shift) => {
      setOpeningFloat('0');
      setOpenNotes('');
      toast.success(
        `Cashier shift opened with ${formatETB(shift.openingFloat)} opening float.`,
        'Shift Opened'
      );
      queryClient.invalidateQueries({ queryKey: ['cashier-shifts'] });
    },
    onError: (err) => {
      const parsed = parseBillingError(err, 'Failed to open cashier shift');
      toast.error(parsed.message, parsed.title);
    },
  });

  const closeShiftMutation = useMutation({
    mutationFn: () =>
      api.cashierShifts.close(currentShift!.id, {
        actualCash: Number(actualCash),
        ...(closeNotes.trim() ? { notes: closeNotes.trim() } : {}),
      }),
    onSuccess: (closed) => {
      setIsCloseConfirmOpen(false);
      setActualCash('');
      setCloseNotes('');
      toast.success(
        `Shift closed cleanly. Final variance: ${formatETB(closed.variance ?? 0)}.`,
        'Shift Closed'
      );
      queryClient.invalidateQueries({ queryKey: ['cashier-shifts'] });
    },
    onError: (err) => {
      const parsed = parseBillingError(err, 'Failed to close cashier shift');
      toast.error(parsed.message, parsed.title);
    },
  });

  const expectedCash = Number(currentShift?.expectedCash ?? currentShift?.openingFloat ?? 0);
  const actualCashNum = actualCash === '' ? null : Number(actualCash);
  const liveVariance = useMemo(() => {
    if (actualCashNum === null || !Number.isFinite(actualCashNum)) return null;
    return Number((actualCashNum - expectedCash).toFixed(2));
  }, [actualCashNum, expectedCash]);

  const shiftColumns: Column<CashierShiftItem>[] = [
    {
      key: 'cashier',
      header: 'Cashier',
      render: (s) => (
        <div>
          <div className="text-xs font-semibold text-slate-900">
            {s.user ? `${s.user.firstName} ${s.user.lastName}` : s.userId.slice(0, 8)}
          </div>
          <div className="text-[11px] text-slate-500">{s.user?.email ?? ''}</div>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (s) => <StatusPill status={s.status} size="sm" />,
    },
    {
      key: 'openedAt',
      header: 'Opened / Closed',
      render: (s) => (
        <div className="text-[11px] text-slate-600">
          <div>In: {formatDateTime(s.openedAt)}</div>
          <div>Out: {s.closedAt ? formatDateTime(s.closedAt) : 'Active'}</div>
        </div>
      ),
    },
    {
      key: 'openingFloat',
      header: 'Opening Float',
      render: (s) => (
        <span className="text-xs font-medium tabular-nums">{formatETB(s.openingFloat)}</span>
      ),
    },
    {
      key: 'expectedCash',
      header: 'Expected Cash',
      render: (s) => (
        <span className="text-xs font-semibold tabular-nums">
          {s.expectedCash !== null && s.expectedCash !== undefined
            ? formatETB(s.expectedCash)
            : '—'}
        </span>
      ),
    },
    {
      key: 'actualCash',
      header: 'Actual Count',
      render: (s) => (
        <span className="text-xs font-semibold tabular-nums">
          {s.actualCash !== null && s.actualCash !== undefined ? formatETB(s.actualCash) : '—'}
        </span>
      ),
    },
    {
      key: 'variance',
      header: 'Variance',
      render: (s) => {
        if (s.variance === null || s.variance === undefined) {
          return <span className="text-xs text-slate-400">—</span>;
        }
        const v = Number(s.variance);
        return (
          <span
            className={`text-xs font-bold tabular-nums ${
              Math.abs(v) < 0.005
                ? 'text-emerald-700'
                : v < 0
                ? 'text-rose-700'
                : 'text-amber-700'
            }`}
          >
            {v > 0 ? `+${formatETB(v)}` : formatETB(v)}
          </span>
        );
      },
    },
    {
      key: 'notes',
      header: 'Notes',
      render: (s) => (
        <span className="text-[11px] text-slate-600 line-clamp-2 max-w-[200px]">
          {s.notes || '—'}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Cashier Shift & Reconciliation
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Open shifts with a starting cash float, track live totals by payment method, and reconcile
            cash counts on close.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            refetchCurrent();
            refetchShifts();
          }}
          className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 inline-flex items-center gap-2 shadow-sm"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isFetchingShifts ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Current Shift Workspace */}
      {isLoadingCurrent ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 h-52 animate-pulse" />
      ) : !currentShift ? (
        <div className="bg-white rounded-2xl border border-amber-200 shadow-sm p-6 space-y-5">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-700">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                No Active Cashier Shift Open
              </h2>
              <p className="text-xs text-slate-600 mt-1">
                CASH payments and CASH refunds are blocked with{' '}
                <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">SHIFT_REQUIRED</code>{' '}
                until you open your cashier drawer shift below.
              </p>
            </div>
          </div>

          {caps.canCreateBilling ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                openShiftMutation.mutate();
              }}
              className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end pt-2 border-t border-slate-100"
            >
              <div>
                <label
                  htmlFor="open-float"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Opening Cash Float (ETB) <span className="text-rose-500">*</span>
                </label>
                <input
                  id="open-float"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={openingFloat}
                  onChange={(e) => setOpeningFloat(e.target.value)}
                  placeholder="0.00"
                  className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl"
                />
              </div>

              <div>
                <label
                  htmlFor="open-notes"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Opening Note (Optional)
                </label>
                <input
                  id="open-notes"
                  type="text"
                  value={openNotes}
                  onChange={(e) => setOpenNotes(e.target.value)}
                  placeholder="e.g. Morning Front Desk Drawer #1"
                  className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl"
                />
              </div>

              <div>
                <button
                  type="submit"
                  disabled={openShiftMutation.isPending || Number(openingFloat) < 0}
                  className="w-full px-4 py-2.5 text-sm font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center justify-center gap-2 disabled:opacity-50 shadow-sm"
                >
                  <PlayCircle className="w-4 h-4" />
                  {openShiftMutation.isPending ? 'Opening Shift...' : 'Open Cashier Shift'}
                </button>
              </div>
            </form>
          ) : (
            <p className="text-xs text-slate-500">
              Your role has read-only billing access and cannot open cashier shifts.
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {/* Active Shift KPI Cards */}
          <div className="bg-white rounded-2xl border border-emerald-200 shadow-sm p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700">
                  <Wallet className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-bold text-slate-900">Active Cashier Shift</h2>
                    <StatusPill status={currentShift.status} size="sm" />
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    Opened {formatDateTime(currentShift.openedAt)}
                    {currentShift.notes ? ` · ${currentShift.notes}` : ''}
                  </div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-4 py-3">
                <div className="text-[11px] font-medium text-slate-500">Opening Float</div>
                <div className="text-base font-bold text-slate-900 mt-0.5 tabular-nums">
                  {formatETB(currentShift.openingFloat)}
                </div>
              </div>
              <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 px-4 py-3">
                <div className="text-[11px] font-medium text-emerald-700">Cash Collected (+)</div>
                <div className="text-base font-bold text-emerald-800 mt-0.5 tabular-nums">
                  {formatETB(currentShift.cashPaymentsTotal ?? 0)}
                </div>
              </div>
              <div className="rounded-xl bg-amber-50/70 border border-amber-200 px-4 py-3">
                <div className="text-[11px] font-medium text-amber-800">Cash Refunds (-)</div>
                <div className="text-base font-bold text-amber-900 mt-0.5 tabular-nums">
                  {formatETB(currentShift.cashRefundsTotal ?? 0)}
                </div>
              </div>
              <div className="rounded-xl bg-slate-900 text-white px-4 py-3">
                <div className="text-[11px] font-medium text-slate-300">Expected Cash in Drawer</div>
                <div className="text-base font-bold mt-0.5 tabular-nums">
                  {formatETB(expectedCash)}
                </div>
              </div>
            </div>

            {/* Running Totals By Method */}
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-800">
                Running Totals by Payment Method (This Shift)
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-50/50">
                      <th className="px-4 py-2">Method</th>
                      <th className="px-4 py-2 text-right">Payments</th>
                      <th className="px-4 py-2 text-right">Refunds</th>
                      <th className="px-4 py-2 text-right">Net Total (ETB)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(currentShift.totalsByMethod ?? []).map((row) => (
                      <tr key={row.method} className="hover:bg-slate-50/60">
                        <td className="px-4 py-2.5 font-semibold text-slate-900">
                          {formatPaymentMethodLabel(row.method)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-emerald-700">
                          {formatETB(row.paymentsTotal)}{' '}
                          <span className="text-[10px] text-slate-400">({row.paymentsCount})</span>
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-amber-800">
                          {formatETB(row.refundsTotal)}{' '}
                          <span className="text-[10px] text-slate-400">({row.refundsCount})</span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-bold tabular-nums text-slate-900">
                          {formatETB(row.netTotal)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Close Shift & Cash Count Reconciliation */}
            {caps.canCreateBilling && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setIsCloseConfirmOpen(true);
                }}
                className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Close Shift & Count Drawer Cash
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Once closed, a shift record is permanent and immutable.
                    </p>
                  </div>
                  {liveVariance !== null && (
                    <span
                      className={`px-3 py-1 rounded-full text-xs font-bold border tabular-nums ${
                        Math.abs(liveVariance) < 0.005
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : liveVariance < 0
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      Variance:{' '}
                      {liveVariance > 0 ? `+${formatETB(liveVariance)}` : formatETB(liveVariance)}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                  <div>
                    <label
                      htmlFor="close-actual-cash"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      Actual Counted Cash (ETB) <span className="text-rose-500">*</span>
                    </label>
                    <input
                      id="close-actual-cash"
                      type="number"
                      min="0"
                      step="0.01"
                      required
                      value={actualCash}
                      onChange={(e) => setActualCash(e.target.value)}
                      placeholder={expectedCash.toFixed(2)}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="close-notes"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      Variance / Handover Note
                    </label>
                    <input
                      id="close-notes"
                      type="text"
                      value={closeNotes}
                      onChange={(e) => setCloseNotes(e.target.value)}
                      placeholder="Explain any over/shortage or note..."
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl"
                    />
                  </div>

                  <div>
                    <button
                      type="submit"
                      disabled={actualCash === '' || Number(actualCash) < 0}
                      className="w-full px-4 py-2 text-sm font-semibold rounded-xl bg-slate-900 hover:bg-slate-800 text-white inline-flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      <Lock className="w-4 h-4" />
                      Close Cashier Shift
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Shift History Table */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Shift History{' '}
              {caps.canManageOverrides ? '(All Staff)' : '(Your Shifts)'}
            </h2>
            <p className="text-xs text-slate-500">
              Audit trail of opened and reconciled cashier shifts.
            </p>
          </div>

          <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl text-xs">
            {(['ALL', 'OPEN', 'CLOSED'] as const).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setHistoryStatusFilter(status)}
                className={`px-3 py-1 rounded-lg font-semibold transition ${
                  historyStatusFilter === status
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {status === 'ALL' ? 'All' : status === 'OPEN' ? 'Open' : 'Closed'}
              </button>
            ))}
          </div>
        </div>

        <DataTable
          data={shifts}
          columns={shiftColumns}
          isLoading={isLoadingShifts}
          emptyState={
            <div className="py-10 text-center text-xs text-slate-500">
              No cashier shifts recorded yet. Open your first shift above.
            </div>
          }
        />
      </section>

      {/* Close Confirmation Dialog */}
      <ConfirmDialog
        isOpen={isCloseConfirmOpen}
        onClose={() => setIsCloseConfirmOpen(false)}
        onConfirm={() => closeShiftMutation.mutate()}
        title="Confirm Close Cashier Shift"
        variant={liveVariance && Math.abs(liveVariance) > 0.005 ? 'warning' : 'primary'}
        confirmText={closeShiftMutation.isPending ? 'Closing...' : 'Confirm & Lock Shift'}
        isLoading={closeShiftMutation.isPending}
        message={
          <div className="space-y-2 text-xs">
            <p>
              Expected cash: <strong>{formatETB(expectedCash)}</strong>
              <br />
              Actual counted cash: <strong>{formatETB(actualCash || 0)}</strong>
              <br />
              Variance:{' '}
              <strong>
                {liveVariance !== null && liveVariance > 0
                  ? `+${formatETB(liveVariance)}`
                  : formatETB(liveVariance ?? 0)}
              </strong>
            </p>
            <div className="flex items-center gap-1.5 text-slate-600">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>Closed shifts cannot be reopened or modified.</span>
            </div>
          </div>
        }
      />
    </div>
  );
}
