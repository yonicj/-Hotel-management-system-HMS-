'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Coins,
  MoonStar,
  Play,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { Button, StatusPill, useToast } from '@ehms/ui';
import type { NightAuditLogItem } from '@ehms/api-client';
import { useAuthStore } from '@/stores/auth.store';
import { api, isApiClientError } from '@/lib/api-client';

function formatEtb(value: number | string | null | undefined): string {
  const num = Number(value ?? 0);
  if (Number.isNaN(num)) return '0.00 ETB';
  return `${num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ETB`;
}

export default function NightAuditPage() {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const toast = useToast();

  const [overrideDate, setOverrideDate] = useState('');
  const [latestResult, setLatestResult] = useState<NightAuditLogItem | null>(null);

  const permissions = user?.permissions ?? [];
  const isSuperAdmin = user?.role === 'Super Admin' || user?.role === 'SUPER_ADMIN';
  const canRead =
    isSuperAdmin ||
    permissions.includes('night_audit:read') ||
    permissions.includes('night_audit:create');
  const canRun = isSuperAdmin || permissions.includes('night_audit:create');

  const statusQuery = useQuery({
    queryKey: ['night-audit', 'status'],
    queryFn: () => api.nightAudit.getStatus(),
    enabled: canRead,
  });

  const historyQuery = useQuery({
    queryKey: ['night-audit', 'history'],
    queryFn: () => api.nightAudit.getHistory(),
    enabled: canRead,
  });

  const runMutation = useMutation({
    mutationFn: (auditDate?: string) => api.nightAudit.run(auditDate),
    onSuccess: (res) => {
      setLatestResult(res);
      queryClient.invalidateQueries({ queryKey: ['night-audit'] });
      queryClient.invalidateQueries({ queryKey: ['front-desk', 'summary'] });
      if (res.status === 'COMPLETED_WITH_ERRORS') {
        toast.warning(
          `Night audit ${res.auditDate} completed with ${res.details?.errors?.length ?? 1} reservation error(s).`,
          'Completed With Errors'
        );
      } else {
        toast.success(`Night audit for ${res.auditDate} completed.`, 'Night Audit Complete');
      }
    },
    onError: (err) => {
      toast.error(
        isApiClientError(err) ? err.message : 'Unable to execute night audit.',
        'Night Audit Failed'
      );
    },
  });

  if (!canRead) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-2">
        <ShieldAlert className="w-8 h-8 text-amber-500 mx-auto" />
        <h1 className="text-lg font-bold text-slate-900">Night Audit Access Restricted</h1>
        <p className="text-sm text-slate-500 max-w-md mx-auto">
          Night Audit requires <code className="px-1.5 py-0.5 rounded bg-slate-100">night_audit:read</code> or{' '}
          <code className="px-1.5 py-0.5 rounded bg-slate-100">night_audit:create</code>.
        </p>
      </div>
    );
  }

  const status = statusQuery.data;
  const preChecks = status?.preChecks;
  const displaySummary =
    latestResult ??
    (status?.nextAuditLog?.status === 'COMPLETED_WITH_ERRORS'
      ? status.nextAuditLog
      : status?.lastCompletedAudit) ??
    null;

  const effectiveTargetDate =
    overrideDate.trim() || status?.nextPendingAuditDate || status?.hotelToday || undefined;

  return (
    <div className="space-y-6">
      {/* Header & Run Action */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-3 border-b border-slate-200">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700">
            <MoonStar className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Night Audit</h1>
            <p className="text-sm text-slate-500">
              Sequential daily room-night ledger posting, no-show settlement, and overstay verification.
            </p>
          </div>
        </div>

        {canRun && (
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-3 py-1.5">
              <span className="text-xs font-semibold text-slate-500">Target Date</span>
              <input
                type="date"
                aria-label="Override audit date"
                value={overrideDate || status?.nextPendingAuditDate || ''}
                onChange={(e) => setOverrideDate(e.target.value)}
                className="text-xs font-medium text-slate-800 bg-transparent focus:outline-none"
              />
            </div>

            <Button
              variant="primary"
              size="md"
              disabled={runMutation.isPending || !effectiveTargetDate}
              onClick={() => runMutation.mutate(effectiveTargetDate)}
            >
              <Play className="w-4 h-4 mr-1.5" />
              {runMutation.isPending
                ? 'Running Night Audit...'
                : !effectiveTargetDate
                ? 'Up to Date'
                : status?.auditPending
                ? `Run Night Audit (${effectiveTargetDate})`
                : `Re-Run / Verify (${effectiveTargetDate})`}
            </Button>
          </div>
        )}
      </div>

      {/* Status Strip */}
      {status && (
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 text-xs">
          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <div className="text-slate-500">Hotel Today (EAT)</div>
            <div className="text-base font-bold text-slate-900 mt-1">{status.hotelToday}</div>
          </div>
          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <div className="text-slate-500">Go-Live Date</div>
            <div className="text-base font-bold text-slate-900 mt-1">
              {status.goLiveDate ?? 'Not configured'}
            </div>
          </div>
          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <div className="text-slate-500">Last Completed Audit</div>
            <div className="text-base font-bold text-emerald-700 mt-1">
              {status.lastCompletedAuditDate ?? 'None yet'}
            </div>
          </div>
          <div
            className={`rounded-2xl border p-4 ${
              status.auditPending
                ? 'bg-amber-50 border-amber-200'
                : 'bg-emerald-50 border-emerald-200'
            }`}
          >
            <div className="text-slate-600">Audit Status</div>
            <div className="text-base font-bold text-slate-900 mt-1">
              {status.pendingMessage ?? 'All nights completed'}
            </div>
          </div>
        </div>
      )}

      {/* PRE-CHECKS SECTION */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">
            Pre-Audit Checks {preChecks ? `(For ${preChecks.targetAuditDate})` : ''}
          </h2>
        </div>

        {statusQuery.isLoading ? (
          <div className="h-40 bg-white rounded-2xl border border-slate-200 animate-pulse" />
        ) : preChecks ? (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* 1. Open Cashier Shifts */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-bold text-sm text-slate-900">
                  <Coins className="w-4 h-4 text-amber-600" />
                  Open Cashier Shifts ({preChecks.openShiftsCount})
                </div>
                <Link href="/cashier" className="text-xs font-semibold text-emerald-700 hover:underline">
                  Cashier →
                </Link>
              </div>
              {preChecks.openShiftsCount === 0 ? (
                <div className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  All cashier shifts are closed.
                </div>
              ) : (
                <div className="space-y-2 max-h-48 overflow-y-auto text-xs">
                  {preChecks.openShifts.map((s) => (
                    <div
                      key={s.id}
                      className="rounded-xl bg-amber-50/70 border border-amber-200 p-2.5 flex items-center justify-between"
                    >
                      <div>
                        <div className="font-semibold text-slate-900">{s.staffName}</div>
                        <div className="text-[11px] text-slate-500">
                          Opened {new Date(s.openedAt).toLocaleString()}
                        </div>
                      </div>
                      <span className="font-bold text-amber-900">{formatEtb(s.openingFloat)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 2. Overstays */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-bold text-sm text-slate-900">
                  <Clock className="w-4 h-4 text-rose-600" />
                  Overstays ({preChecks.overstaysCount})
                </div>
                <Link href="/front-desk" className="text-xs font-semibold text-emerald-700 hover:underline">
                  Front Desk →
                </Link>
              </div>
              {preChecks.overstaysCount === 0 ? (
                <div className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  No checked-in guests past departure date.
                </div>
              ) : (
                <div className="space-y-2 max-h-48 overflow-y-auto text-xs">
                  {preChecks.overstays.map((o) => (
                    <div
                      key={o.reservationId}
                      className="rounded-xl bg-rose-50/70 border border-rose-200 p-2.5 flex items-center justify-between"
                    >
                      <div>
                        <div className="font-semibold text-slate-900">
                          Rm {o.roomNumber ?? '—'} · {o.guestName ?? o.confirmationNumber}
                        </div>
                        <div className="text-[11px] text-rose-700">
                          Due out {o.checkOutDate} (will not auto-checkout)
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 3. Unconfirmed Arrivals */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-bold text-sm text-slate-900">
                  <Users className="w-4 h-4 text-blue-600" />
                  Unconfirmed Arrivals ({preChecks.unconfirmedArrivalsCount})
                </div>
                <Link href="/front-desk" className="text-xs font-semibold text-emerald-700 hover:underline">
                  Arrivals →
                </Link>
              </div>
              {preChecks.unconfirmedArrivalsCount === 0 ? (
                <div className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  No pending/confirmed arrivals overdue for check-in.
                </div>
              ) : (
                <div className="space-y-2 max-h-48 overflow-y-auto text-xs">
                  {preChecks.unconfirmedArrivals.map((u) => (
                    <div
                      key={u.reservationId}
                      className="rounded-xl bg-blue-50/70 border border-blue-200 p-2.5 flex items-center justify-between"
                    >
                      <div>
                        <div className="font-semibold text-slate-900">
                          {u.guestName ?? u.confirmationNumber}
                        </div>
                        <div className="text-[11px] text-slate-600">
                          {u.roomTypeName ?? ''} · Arriving {u.checkInDate} (marked NO_SHOW on run)
                        </div>
                      </div>
                      <StatusPill status={u.status} size="sm" />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </section>

      {/* RUN SUMMARY + RESERVATION ERRORS */}
      {displaySummary && (
        <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Audit Run Summary — {displaySummary.auditDate}
              </h2>
              <p className="text-xs text-slate-500">
                {displaySummary.completedAt
                  ? `Completed ${new Date(displaySummary.completedAt).toLocaleString()}`
                  : 'Run details'}
              </p>
            </div>
            <StatusPill status={displaySummary.status} size="sm" />
          </div>

          {displaySummary.details && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
                <SummaryCell
                  label="Rooms Occupied"
                  value={String(displaySummary.details.roomsOccupied ?? displaySummary.totalRoomsOccupied)}
                />
                <SummaryCell
                  label="Room Revenue (Net)"
                  value={formatEtb(displaySummary.details.roomRevenueNet)}
                />
                <SummaryCell label="Taxes Posted" value={formatEtb(displaySummary.details.taxes)} />
                <SummaryCell
                  label="No-Shows Marked"
                  value={String(displaySummary.details.noShows?.count ?? 0)}
                />
                <SummaryCell
                  label="Overstays Listed"
                  value={String(displaySummary.details.overstays?.count ?? 0)}
                />
              </div>

              {displaySummary.details.paymentsByMethod &&
                Object.keys(displaySummary.details.paymentsByMethod).length > 0 && (
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs space-y-1.5">
                    <div className="font-bold text-slate-800">Payments Collected by Method</div>
                    <div className="flex flex-wrap gap-3">
                      {Object.entries(displaySummary.details.paymentsByMethod).map(
                        ([method, stats]) => (
                          <span
                            key={method}
                            className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 font-medium"
                          >
                            {method}: {formatEtb(stats.total)} ({stats.count})
                          </span>
                        )
                      )}
                    </div>
                  </div>
                )}

              {displaySummary.details.openShiftsWarning && (
                <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs font-medium text-amber-900 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  {displaySummary.details.openShiftsWarning}
                </div>
              )}

              {/* Per-reservation errors (fault isolation) */}
              {displaySummary.details.errors && displaySummary.details.errors.length > 0 && (
                <div className="rounded-xl bg-rose-50 border border-rose-200 p-4 space-y-2">
                  <div className="text-xs font-bold text-rose-900 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4" />
                    Errors Per Reservation ({displaySummary.details.errors.length}) — Fix & Re-Run
                  </div>
                  <div className="overflow-x-auto bg-white rounded-lg border border-rose-200">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-rose-50/70 text-rose-900 font-semibold border-b border-rose-200">
                        <tr>
                          <th className="px-3 py-2">Confirmation / Reservation ID</th>
                          <th className="px-3 py-2">Step</th>
                          <th className="px-3 py-2">Error Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-rose-100">
                        {displaySummary.details.errors.map((err, idx) => (
                          <tr key={`${err.reservationId}-${idx}`}>
                            <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                              {err.confirmationNumber ?? err.reservationId}
                            </td>
                            <td className="px-3 py-2 font-medium text-rose-800">{err.step}</td>
                            <td className="px-3 py-2 text-rose-900">{err.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* HISTORY TABLE */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
        <div className="px-5 py-3 border-b border-slate-100 font-bold text-sm text-slate-900">
          Recent Night Audits
        </div>
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
            <tr>
              <th className="px-4 py-2.5">Audit Date</th>
              <th className="px-4 py-2.5">Status</th>
              <th className="px-4 py-2.5 text-right">Rooms Occupied</th>
              <th className="px-4 py-2.5 text-right">Room Revenue Net</th>
              <th className="px-4 py-2.5 text-right">Errors</th>
              <th className="px-4 py-2.5">Completed At</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {!historyQuery.data || historyQuery.data.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                  No night audit runs recorded yet.
                </td>
              </tr>
            ) : (
              historyQuery.data.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5 font-semibold text-slate-900">{log.auditDate}</td>
                  <td className="px-4 py-2.5">
                    <StatusPill status={log.status} size="sm" />
                  </td>
                  <td className="px-4 py-2.5 text-right">{log.totalRoomsOccupied}</td>
                  <td className="px-4 py-2.5 text-right font-medium">
                    {formatEtb(log.totalRevenue)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {log.details?.errors?.length ?? 0}
                  </td>
                  <td className="px-4 py-2.5 text-slate-500">
                    {log.completedAt ? new Date(log.completedAt).toLocaleString() : '—'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function SummaryCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
      <div className="text-slate-500">{label}</div>
      <div className="font-bold text-slate-900 mt-0.5">{value}</div>
    </div>
  );
}
