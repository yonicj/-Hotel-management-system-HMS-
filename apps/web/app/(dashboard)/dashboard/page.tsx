'use client';

import React, { useMemo } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowRight,
  BedDouble,
  CalendarCheck,
  ClipboardCheck,
  Coins,
  DoorClosed,
  DoorOpen,
  MoonStar,
  Play,
  Receipt,
  Sparkles,
  Users,
  Wallet,
  Wrench,
} from 'lucide-react';
import { Button, StatusPill, useToast } from '@ehms/ui';
import { useAuthStore } from '@/stores/auth.store';
import { api, isApiClientError } from '@/lib/api-client';

function formatEtb(value: number | string | undefined | null): string {
  const num = Number(value ?? 0);
  if (Number.isNaN(num)) return '0.00 ETB';
  return `${num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ETB`;
}

const ROOM_STATUS_ORDER = [
  'AVAILABLE',
  'RESERVED',
  'OCCUPIED',
  'CLEANING',
  'DIRTY',
  'MAINTENANCE',
  'OUT_OF_SERVICE',
] as const;

interface QuickLinkItem {
  label: string;
  description: string;
  href: string;
  icon: React.ReactNode;
}

export default function DashboardPage() {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const toast = useToast();

  const role = user?.role ?? '';
  const permissions = useMemo(() => user?.permissions ?? [], [user?.permissions]);
  const isSuperAdmin = role === 'Super Admin' || role === 'SUPER_ADMIN';
  const isHousekeeper = role === 'Housekeeper';
  const isAccountant = role === 'Accountant';

  const canReadFrontDesk =
    !isHousekeeper &&
    (isSuperAdmin || permissions.includes('front_desk:read'));
  const canReadNightAudit =
    !isHousekeeper &&
    (isSuperAdmin || permissions.includes('night_audit:read'));
  const canRunNightAudit =
    !isHousekeeper &&
    (isSuperAdmin || permissions.includes('night_audit:create'));
  const canReadReports =
    !isHousekeeper &&
    (isSuperAdmin || permissions.includes('reports:read'));
  const canReadMyHousekeeping =
    isHousekeeper || permissions.includes('housekeeping:read');

  // ── Queries (strictly gated by role so Housekeepers never fetch guest/money data) ──
  const frontDeskQuery = useQuery({
    queryKey: ['front-desk', 'summary'],
    queryFn: () => api.frontDesk.getSummary(),
    enabled: canReadFrontDesk,
  });

  const nightAuditQuery = useQuery({
    queryKey: ['night-audit', 'status'],
    queryFn: () => api.nightAudit.getStatus(),
    enabled: canReadNightAudit,
  });

  const accountantBalancesQuery = useQuery({
    queryKey: ['reports', 'balances', 'dashboard'],
    queryFn: () => api.reports.getBalances(),
    enabled: (isAccountant || isSuperAdmin || role === 'Hotel Manager') && canReadReports,
  });

  const accountantOpenShiftsQuery = useQuery({
    queryKey: ['reports', 'cashier-shifts', 'open-dashboard'],
    queryFn: () => api.reports.getCashierShifts({ status: 'OPEN' }),
    enabled: (isAccountant || isSuperAdmin || role === 'Hotel Manager') && canReadReports,
  });

  const housekeeperTasksQuery = useQuery({
    queryKey: ['housekeeping', 'tasks', 'dashboard-my', user?.id],
    queryFn: () => api.housekeeping.getTasks(),
    enabled: canReadMyHousekeeping && isHousekeeper,
  });

  const runNightAuditMutation = useMutation({
    mutationFn: (auditDate?: string) => api.nightAudit.run(auditDate),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['night-audit'] });
      queryClient.invalidateQueries({ queryKey: ['front-desk', 'summary'] });
      if (result.status === 'COMPLETED_WITH_ERRORS') {
        toast.warning(
          `Audit ${result.auditDate} finished with ${result.details?.errors?.length ?? 1} reservation error(s). Review on the Night Audit screen.`,
          'Night Audit Completed With Errors'
        );
      } else {
        toast.success(`Night audit for ${result.auditDate} completed.`, 'Night Audit Complete');
      }
    },
    onError: (err) => {
      toast.error(
        isApiClientError(err) ? err.message : 'Unable to run night audit.',
        'Night Audit Failed'
      );
    },
  });

  const pendingAuditDate =
    nightAuditQuery.data?.nextPendingAuditDate ??
    frontDeskQuery.data?.oldestUnauditedNightDate ??
    null;
  const auditPending =
    Boolean(nightAuditQuery.data?.auditPending) || Boolean(pendingAuditDate);

  const myHousekeeperTasks = useMemo(() => {
    const all = housekeeperTasksQuery.data ?? [];
    if (!user?.id) return [];
    return all.filter((t) => t.assignedTo === user.id);
  }, [housekeeperTasksQuery.data, user?.id]);

  const quickLinks = useMemo<QuickLinkItem[]>(() => {
    if (isHousekeeper) {
      return [
        {
          label: 'Housekeeping Board',
          description: 'Claim, start, and mark assigned rooms clean',
          href: '/housekeeping',
          icon: <Sparkles className="w-5 h-5 text-emerald-600" />,
        },
        {
          label: 'Report Maintenance',
          description: 'Log room faults for engineering review',
          href: '/maintenance',
          icon: <Wrench className="w-5 h-5 text-amber-600" />,
        },
      ];
    }

    if (isAccountant) {
      return [
        {
          label: 'Night Audit',
          description: 'Review pre-checks and post overnight charges',
          href: '/night-audit',
          icon: <MoonStar className="w-5 h-5 text-emerald-600" />,
        },
        {
          label: 'Financial Reports',
          description: 'Occupancy, revenue, tax, cash counts & balances',
          href: '/reports',
          icon: <Receipt className="w-5 h-5 text-blue-600" />,
        },
        {
          label: 'Cashier Shifts',
          description: 'Open or close cash drawers & variances',
          href: '/cashier',
          icon: <Coins className="w-5 h-5 text-amber-600" />,
        },
        {
          label: 'Guest Folios',
          description: 'Review open balances, invoices & credit notes',
          href: '/folios',
          icon: <Wallet className="w-5 h-5 text-purple-600" />,
        },
      ];
    }

    const links: QuickLinkItem[] = [];
    if (isSuperAdmin || permissions.includes('front_desk:read')) {
      links.push({
        label: 'Front Desk & Room Rack',
        description: 'Arrivals, departures, check-ins & room moves',
        href: '/front-desk',
        icon: <BedDouble className="w-5 h-5 text-emerald-600" />,
      });
    }
    if (isSuperAdmin || permissions.includes('reservations:read')) {
      links.push({
        label: 'Reservations',
        description: 'Search availability & manage bookings',
        href: '/reservations',
        icon: <CalendarCheck className="w-5 h-5 text-blue-600" />,
      });
    }
    if (isSuperAdmin || permissions.includes('housekeeping:read')) {
      links.push({
        label: 'Housekeeping',
        description: 'Track dirty/cleaning rooms and task queue',
        href: '/housekeeping',
        icon: <Sparkles className="w-5 h-5 text-purple-600" />,
      });
    }
    if (isSuperAdmin || permissions.includes('maintenance:read')) {
      links.push({
        label: 'Maintenance',
        description: 'Inspect open room faults & resolve blocks',
        href: '/maintenance',
        icon: <Wrench className="w-5 h-5 text-amber-600" />,
      });
    }
    if (canReadNightAudit) {
      links.push({
        label: 'Night Audit',
        description: 'Pre-checks & sequential daily ledger rollover',
        href: '/night-audit',
        icon: <MoonStar className="w-5 h-5 text-indigo-600" />,
      });
    }
    if (canReadReports) {
      links.push({
        label: 'Reports & CSV',
        description: 'Occupancy, ADR, RevPAR, Tax & Visitor Register',
        href: '/reports',
        icon: <Receipt className="w-5 h-5 text-emerald-700" />,
      });
    }
    if (isSuperAdmin) {
      links.push({
        label: 'Audit Logs',
        description: 'Super Admin before/after diff log viewer',
        href: '/audit-logs',
        icon: <ClipboardCheck className="w-5 h-5 text-slate-700" />,
      });
    }
    return links;
  }, [
    isHousekeeper,
    isAccountant,
    isSuperAdmin,
    permissions,
    canReadNightAudit,
    canReadReports,
  ]);

  const greetingName = user?.firstName
    ? `${user.firstName} ${user.lastName}`
    : user?.name || user?.email;

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-3 border-b border-slate-200">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {isHousekeeper
              ? 'Housekeeper Workspace'
              : isAccountant
              ? 'Accounting & Reconciliation Dashboard'
              : 'Hotel Operations Dashboard'}
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Signed in as <span className="font-semibold text-slate-800">{greetingName}</span> (
            {role}). Addis Ababa Property Time (EAT).
          </p>
        </div>

        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 self-start md:self-auto">
          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
          Live Property System
        </span>
      </div>

      {/* HOUSEKEEPER DASHBOARD (Strictly own tasks only, zero guest/money info) */}
      {isHousekeeper && (
        <div className="space-y-5">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  My Assigned Housekeeping Tasks ({myHousekeeperTasks.length})
                </h2>
                <p className="text-xs text-slate-500">
                  Open tasks assigned to you. Tap Housekeeping Board to claim unassigned rooms.
                </p>
              </div>
              <Link
                href="/housekeeping"
                className="text-xs font-semibold text-emerald-700 hover:underline inline-flex items-center gap-1"
              >
                Open Housekeeping Board <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>

            {housekeeperTasksQuery.isLoading ? (
              <div className="h-24 bg-slate-100 rounded-xl animate-pulse" />
            ) : myHousekeeperTasks.length === 0 ? (
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-6 text-center text-xs text-slate-600">
                You currently have no tasks assigned directly to you. Open the{' '}
                <Link href="/housekeeping" className="font-semibold text-emerald-700 underline">
                  Housekeeping Board
                </Link>{' '}
                to claim an unassigned dirty room.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {myHousekeeperTasks.map((task) => (
                  <div
                    key={task.id}
                    className="rounded-xl border border-slate-200 p-4 space-y-2 bg-slate-50/60"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-900 text-sm">
                        Room {task.room?.roomNumber ?? '—'}
                      </span>
                      <StatusPill status={task.status} size="sm" />
                    </div>
                    <div className="text-xs text-slate-600 flex items-center justify-between">
                      <span>{task.taskType}</span>
                      <span className="font-semibold">{task.priority}</span>
                    </div>
                    {task.room?.floor && (
                      <div className="text-[11px] text-slate-500">
                        Floor {task.room.floor.floorNumber}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* AUDIT PENDING BANNER (Hidden from Housekeepers) */}
      {!isHousekeeper && (canReadNightAudit || canReadFrontDesk) && (
        <div
          className={`rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
            auditPending
              ? 'bg-amber-50/90 border-amber-200'
              : 'bg-white border-slate-200'
          }`}
          data-testid="night-audit-banner"
        >
          <div className="flex items-start gap-3">
            <div
              className={`p-2 rounded-xl border ${
                auditPending
                  ? 'bg-amber-100 text-amber-700 border-amber-200'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200'
              }`}
            >
              {auditPending ? (
                <AlertTriangle className="w-5 h-5" />
              ) : (
                <MoonStar className="w-5 h-5" />
              )}
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900">
                {auditPending && pendingAuditDate
                  ? `Audit pending for ${pendingAuditDate}`
                  : `Night audits up to date${
                      nightAuditQuery.data?.lastCompletedAuditDate
                        ? ` (last completed: ${nightAuditQuery.data.lastCompletedAuditDate})`
                        : ''
                    }`}
              </div>
              <div className="text-xs text-slate-600 mt-0.5">
                {canReadNightAudit
                  ? 'Review pre-checks and trigger manual sequential rollover from Night Audit.'
                  : 'Notify an Accountant or Hotel Manager if prior nights remain unaudited.'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {canReadNightAudit && (
              <Link href="/night-audit">
                <Button variant="secondary" size="sm">
                  Open Night Audit
                </Button>
              </Link>
            )}
            {canRunNightAudit && auditPending && pendingAuditDate && (
              <Button
                variant="primary"
                size="sm"
                disabled={runNightAuditMutation.isPending}
                onClick={() => runNightAuditMutation.mutate(pendingAuditDate)}
              >
                <Play className="w-3.5 h-3.5 mr-1.5" />
                {runNightAuditMutation.isPending
                  ? `Running...`
                  : `Run (${pendingAuditDate})`}
              </Button>
            )}
          </div>
        </div>
      )}

      {/* FRONT DESK / MANAGER / SUPER ADMIN OPERATIONAL KPIs */}
      {!isHousekeeper && canReadFrontDesk && frontDeskQuery.data && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
            <KpiCard
              label="Arrivals Today"
              value={String(frontDeskQuery.data.arrivals)}
              icon={<DoorOpen className="w-4 h-4 text-blue-600" />}
              href="/front-desk"
            />
            <KpiCard
              label="Departures Today"
              value={String(frontDeskQuery.data.departures)}
              icon={<DoorClosed className="w-4 h-4 text-amber-600" />}
              href="/front-desk"
            />
            <KpiCard
              label="In-House Stays"
              value={String(frontDeskQuery.data.inHouse)}
              icon={<Users className="w-4 h-4 text-emerald-600" />}
              href="/front-desk"
            />
            <KpiCard
              label="Rooms To Clean"
              value={String(frontDeskQuery.data.roomsToClean)}
              icon={<Sparkles className="w-4 h-4 text-purple-600" />}
              href="/housekeeping"
            />
            <KpiCard
              label="Open Maintenance"
              value={String(frontDeskQuery.data.openMaintenanceCount)}
              icon={<Wrench className="w-4 h-4 text-rose-600" />}
              href="/maintenance"
            />
            <KpiCard
              label="Audit Pending"
              value={pendingAuditDate ?? 'Up to date'}
              icon={<MoonStar className="w-4 h-4 text-indigo-600" />}
              href={canReadNightAudit ? '/night-audit' : '/front-desk'}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Rooms by Effective Status */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">Rooms by Status</h2>
                <Link
                  href="/front-desk"
                  className="text-xs font-semibold text-emerald-700 hover:underline"
                >
                  Open Room Rack →
                </Link>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {ROOM_STATUS_ORDER.map((status) => (
                  <div
                    key={status}
                    className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 flex items-center justify-between"
                  >
                    <StatusPill status={status} size="sm" />
                    <span className="text-base font-bold text-slate-900">
                      {frontDeskQuery.data.roomsByEffectiveStatus?.[status] ?? 0}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Open Maintenance Alerts */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">
                  Open Maintenance ({frontDeskQuery.data.openMaintenanceCount})
                </h2>
                <Link
                  href="/maintenance"
                  className="text-xs font-semibold text-emerald-700 hover:underline"
                >
                  Manage Maintenance →
                </Link>
              </div>
              {frontDeskQuery.data.openMaintenanceReports.length === 0 ? (
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-6 text-center text-xs text-slate-500">
                  No open maintenance reports across the property.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
                  {frontDeskQuery.data.openMaintenanceReports.slice(0, 6).map((m: any) => (
                    <div key={m.reportId} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                      <div>
                        <span className="font-bold text-slate-900">Room {m.roomNumber}</span>
                        <span className="text-slate-600 ml-2">{m.issueType}</span>
                        {m.guestName && (
                          <span className="text-amber-700 ml-2">(Occupied by {m.guestName})</span>
                        )}
                      </div>
                      <StatusPill status={m.priority} size="sm" />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ACCOUNTANT (AND MANAGER/ADMIN FINANCIAL OVERSIGHT): OPEN BALANCES & OPEN CASHIER SHIFTS */}
      {!isHousekeeper &&
        (isAccountant || isSuperAdmin || role === 'Hotel Manager') &&
        canReadReports && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Open Balances */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">Open Guest & Post-Checkout Balances</h2>
                  <p className="text-xs text-slate-500">
                    Ledger balance due across in-house and checked-out folios
                  </p>
                </div>
                <Link
                  href="/reports"
                  className="text-xs font-semibold text-emerald-700 hover:underline"
                >
                  Full Balances Report →
                </Link>
              </div>

              {accountantBalancesQuery.isLoading ? (
                <div className="h-32 bg-slate-100 rounded-xl animate-pulse" />
              ) : accountantBalancesQuery.data ? (
                <>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                      <div className="text-slate-500">
                        In-House ({accountantBalancesQuery.data.summary.inHouseCount})
                      </div>
                      <div className="text-base font-bold text-slate-900 mt-0.5">
                        {formatEtb(accountantBalancesQuery.data.summary.inHouseTotalBalance)}
                      </div>
                    </div>
                    <div className="rounded-xl bg-amber-50 border border-amber-200 p-3">
                      <div className="text-amber-800">
                        Post-Checkout ({accountantBalancesQuery.data.summary.postCheckoutCount})
                      </div>
                      <div className="text-base font-bold text-amber-950 mt-0.5">
                        {formatEtb(accountantBalancesQuery.data.summary.postCheckoutTotalBalance)}
                      </div>
                    </div>
                  </div>

                  <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto text-xs">
                    {[
                      ...accountantBalancesQuery.data.inHouseBalances,
                      ...accountantBalancesQuery.data.postCheckoutBalances,
                    ]
                      .slice(0, 6)
                      .map((item) => (
                        <div key={item.folioId} className="py-2 flex items-center justify-between">
                          <div>
                            <Link
                              href={`/folios/${item.folioId}`}
                              className="font-semibold text-slate-900 hover:text-emerald-700"
                            >
                              {item.folioNumber}
                            </Link>
                            <span className="text-slate-600 ml-2">{item.guestName}</span>
                          </div>
                          <span className="font-bold text-rose-700">{formatEtb(item.balance)}</span>
                        </div>
                      ))}
                    {accountantBalancesQuery.data.summary.inHouseCount +
                      accountantBalancesQuery.data.summary.postCheckoutCount ===
                      0 && (
                      <div className="py-4 text-center text-slate-500">
                        No open guest or post-checkout balances.
                      </div>
                    )}
                  </div>
                </>
              ) : null}
            </div>

            {/* Open Cashier Shifts */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">Open Cashier Shifts</h2>
                  <p className="text-xs text-slate-500">
                    Active cash drawers requiring reconciliation before Night Audit
                  </p>
                </div>
                <Link
                  href="/cashier"
                  className="text-xs font-semibold text-emerald-700 hover:underline"
                >
                  Open Cashier Desk →
                </Link>
              </div>

              {accountantOpenShiftsQuery.isLoading ? (
                <div className="h-32 bg-slate-100 rounded-xl animate-pulse" />
              ) : accountantOpenShiftsQuery.data ? (
                <>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                      <div className="text-slate-500">Open Shifts</div>
                      <div className="text-base font-bold text-slate-900 mt-0.5">
                        {accountantOpenShiftsQuery.data.summary.openShiftsCount}
                      </div>
                    </div>
                    <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3">
                      <div className="text-emerald-800">Total Expected Cash</div>
                      <div className="text-base font-bold text-emerald-950 mt-0.5">
                        {formatEtb(accountantOpenShiftsQuery.data.summary.totalExpectedCash)}
                      </div>
                    </div>
                  </div>

                  <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto text-xs">
                    {accountantOpenShiftsQuery.data.shifts.length === 0 ? (
                      <div className="py-4 text-center text-slate-500">
                        All cashier shifts are closed.
                      </div>
                    ) : (
                      accountantOpenShiftsQuery.data.shifts.map((shift) => (
                        <div key={shift.id} className="py-2 flex items-center justify-between">
                          <div>
                            <div className="font-semibold text-slate-900">{shift.cashierName}</div>
                            <div className="text-[11px] text-slate-500">
                              Opened {new Date(shift.openedAt).toLocaleString()} · Float{' '}
                              {formatEtb(shift.openingFloat)}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="font-bold text-slate-900">
                              {formatEtb(shift.expectedCash)}
                            </div>
                            <StatusPill status={shift.status} size="sm" />
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        )}

      {/* QUICK LINKS */}
      <div className="space-y-3">
        <h2 className="text-sm font-bold text-slate-900">Quick Links</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {quickLinks.map((q) => (
            <Link
              key={q.href}
              href={q.href}
              className="group bg-white rounded-2xl border border-slate-200 p-4 shadow-sm hover:border-emerald-300 hover:shadow transition flex items-start gap-3"
            >
              <div className="p-2 rounded-xl bg-slate-50 border border-slate-100 group-hover:bg-emerald-50">
                {q.icon}
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold text-slate-900 group-hover:text-emerald-700">
                  {q.label}
                </div>
                <div className="text-xs text-slate-500 mt-0.5">{q.description}</div>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  icon,
  href,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
  href: string;
}) {
  return (
    <Link
      href={href}
      className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm hover:border-emerald-300 transition block"
    >
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>{label}</span>
        {icon}
      </div>
      <div className="text-xl font-bold text-slate-900 mt-2 truncate">{value}</div>
    </Link>
  );
}
