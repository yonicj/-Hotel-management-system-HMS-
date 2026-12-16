'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CheckCircle2,
  Plus,
  RefreshCw,
  Search,
  Wrench,
  X,
} from 'lucide-react';
import { SlideOverDrawer, StatusPill, useToast } from '@ehms/ui';
import type {
  AffectedReservationItem,
  MaintenancePriority,
  MaintenanceReportItem,
  MaintenanceReportStatus,
  RoomItem,
} from '@ehms/api-client';
import { api, isApiClientError } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';
import { useRoomStatusSocket } from '@/hooks/use-room-status-socket';
import { ReportFaultDrawer } from '@/features/maintenance/components/ReportFaultDrawer';

const PRIORITY_STYLES: Record<MaintenancePriority, string> = {
  URGENT: 'bg-rose-100 text-rose-800 border-rose-200',
  HIGH: 'bg-amber-100 text-amber-800 border-amber-200',
  NORMAL: 'bg-blue-50 text-blue-700 border-blue-200',
  LOW: 'bg-slate-100 text-slate-600 border-slate-200',
};

function formatShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const datePart = iso.split('T')[0];
  try {
    return new Date(`${datePart}T00:00:00Z`).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
  } catch {
    return datePart;
  }
}

export default function MaintenancePage() {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const toast = useToast();

  const isHousekeeper = user?.role === 'Housekeeper';
  const isManagerOrAdmin =
    user?.role === 'Hotel Manager' ||
    user?.role === 'Super Admin' ||
    user?.role === 'SUPER_ADMIN';

  useRoomStatusSocket({
    onRoomStatusChanged: () => {
      queryClient.invalidateQueries({ queryKey: ['maintenance'] });
      queryClient.invalidateQueries({ queryKey: ['rooms'] });
    },
  });

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [priorityFilter, setPriorityFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  // Drawers & Modals
  const [isReportDrawerOpen, setIsReportDrawerOpen] = useState(false);

  const [resolveTarget, setResolveTarget] = useState<MaintenanceReportItem | null>(null);
  const [resolveNotes, setResolveNotes] = useState('');
  const [resolveRoomStatus, setResolveRoomStatus] = useState<'DIRTY' | 'AVAILABLE'>('DIRTY');

  const [isOosDrawerOpen, setIsOosDrawerOpen] = useState(false);
  const [oosRoomId, setOosRoomId] = useState('');
  const [oosReason, setOosReason] = useState('');
  const [oosExpectedBackDate, setOosExpectedBackDate] = useState('');
  const [oosAffectedResult, setOosAffectedResult] = useState<{
    roomNumber: string;
    affectedReservations: AffectedReservationItem[];
  } | null>(null);

  const {
    data: reports = [],
    isLoading,
    isFetching,
  } = useQuery<MaintenanceReportItem[]>({
    queryKey: ['maintenance', 'reports', statusFilter, priorityFilter],
    queryFn: () =>
      api.maintenance.getAll({
        ...(statusFilter !== 'ALL'
          ? { status: statusFilter as MaintenanceReportStatus | 'OPEN' }
          : {}),
        ...(priorityFilter !== 'ALL'
          ? { priority: priorityFilter as MaintenancePriority }
          : {}),
      }),
  });

  const { data: rooms = [] } = useQuery<RoomItem[]>({
    queryKey: ['rooms'],
    queryFn: () => api.rooms.getAll(),
  });

  const filteredReports = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return reports;
    return reports.filter((r) => {
      const roomNum = (r.room?.roomNumber || '').toLowerCase();
      const issue = (r.issueType || '').toLowerCase();
      const desc = (r.description || '').toLowerCase();
      return roomNum.includes(q) || issue.includes(q) || desc.includes(q);
    });
  }, [reports, searchQuery]);

  const openReportCountByRoom = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of reports) {
      if (r.status === 'REPORTED' || r.status === 'IN_PROGRESS') {
        map.set(r.roomId, (map.get(r.roomId) ?? 0) + 1);
      }
    }
    return map;
  }, [reports]);

  const stats = useMemo(() => {
    const open = reports.filter((r) => r.status === 'REPORTED' || r.status === 'IN_PROGRESS');
    return {
      total: reports.length,
      openBlocking: open.filter((r) => r.blocksRoom).length,
      occupiedAlerts: open.filter((r) => !r.blocksRoom || r.room?.status === 'OCCUPIED').length,
      urgentOrHigh: open.filter((r) => r.priority === 'URGENT' || r.priority === 'HIGH').length,
      resolved: reports.filter((r) => r.status === 'RESOLVED').length,
    };
  }, [reports]);

  const refreshAll = () => {
    queryClient.invalidateQueries({ queryKey: ['maintenance'] });
    queryClient.invalidateQueries({ queryKey: ['rooms'] });
    queryClient.invalidateQueries({ queryKey: ['housekeeping'] });
    queryClient.invalidateQueries({ queryKey: ['front-desk'] });
  };

  const startWorkMutation = useMutation({
    mutationFn: (id: string) => api.maintenance.updateStatus(id, 'IN_PROGRESS'),
    onSuccess: (updated) => {
      refreshAll();
      toast.success(`Report marked In Progress.`, 'Status Updated');
      void updated;
    },
    onError: (err: unknown) => {
      toast.error(isApiClientError(err) ? err.message : 'Unable to update report.', 'Update Failed');
    },
  });

  const resolveMutation = useMutation({
    mutationFn: (params: {
      id: string;
      notes: string;
      roomStatus?: 'DIRTY' | 'AVAILABLE';
    }) =>
      api.maintenance.resolve(params.id, {
        notes: params.notes,
        ...(params.roomStatus ? { roomStatus: params.roomStatus } : {}),
      }),
    onSuccess: (updated) => {
      refreshAll();
      const remaining = updated.remainingOpenReportsCount ?? 0;
      const roomNum = updated.room?.roomNumber || '';
      const msg =
        remaining > 0
          ? `Report resolved. ${remaining} other open report(s) remain, so Room ${roomNum} stays in MAINTENANCE.`
          : `Report resolved. Room ${roomNum} is now ${updated.room?.status || 'updated'}.`;
      toast.success(msg, 'Maintenance Resolved');
      setResolveTarget(null);
      setResolveNotes('');
      setResolveRoomStatus('DIRTY');
    },
    onError: (err: unknown) => {
      toast.error(
        isApiClientError(err) ? err.message : 'Unable to resolve maintenance report.',
        'Resolve Failed'
      );
    },
  });

  const oosMutation = useMutation({
    mutationFn: (params: { roomId: string; reason: string; expectedBackDate: string }) =>
      api.rooms.markOutOfService(params.roomId, {
        reason: params.reason,
        expectedBackDate: params.expectedBackDate,
      }),
    onSuccess: (updated) => {
      refreshAll();
      const affected = (updated.affectedReservations || []) as AffectedReservationItem[];
      toast.success(
        affected.length > 0
          ? `Room ${updated.roomNumber} marked OUT_OF_SERVICE. ${affected.length} reservation(s) in the next 14 days need moving.`
          : `Room ${updated.roomNumber} marked OUT_OF_SERVICE.`,
        'Out of Service Updated'
      );
      if (affected.length > 0) {
        setOosAffectedResult({
          roomNumber: updated.roomNumber,
          affectedReservations: affected,
        });
      } else {
        setIsOosDrawerOpen(false);
      }
      setOosReason('');
    },
    onError: (err: unknown) => {
      toast.error(
        isApiClientError(err) ? err.message : 'Unable to mark room out of service.',
        'Out of Service Failed'
      );
    },
  });

  const openResolveModal = (report: MaintenanceReportItem) => {
    setResolveTarget(report);
    setResolveNotes('');
    setResolveRoomStatus('DIRTY');
  };

  const handleResolveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolveTarget || !resolveNotes.trim()) return;
    const isOccupiedRoom = resolveTarget.room?.status === 'OCCUPIED';
    resolveMutation.mutate({
      id: resolveTarget.id,
      notes: resolveNotes.trim(),
      roomStatus: isOccupiedRoom ? undefined : resolveRoomStatus,
    });
  };

  const handleOpenOosDrawer = () => {
    const firstNonOccupied = rooms.find((r) => r.status !== 'OCCUPIED');
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 3);
    setOosRoomId(firstNonOccupied?.id || rooms[0]?.id || '');
    setOosReason('');
    setOosExpectedBackDate(tomorrow.toISOString().slice(0, 10));
    setOosAffectedResult(null);
    setIsOosDrawerOpen(true);
  };

  const handleOosSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!oosRoomId || !oosReason.trim() || !oosExpectedBackDate) return;
    oosMutation.mutate({
      roomId: oosRoomId,
      reason: oosReason.trim(),
      expectedBackDate: oosExpectedBackDate,
    });
  };

  const resolveOtherOpenCount = resolveTarget
    ? Math.max(0, (openReportCountByRoom.get(resolveTarget.roomId) ?? 1) - 1)
    : 0;
  const resolveRoomIsOccupied = resolveTarget?.room?.status === 'OCCUPIED';

  return (
    <div className="space-y-5 max-w-full overflow-x-hidden">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Wrench className="w-6 h-6 text-rose-600 shrink-0" />
            <span>Maintenance &amp; Engineering</span>
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Track room faults, resolve engineering tickets, and reassign affected arrivals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={refreshAll}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition"
            aria-label="Refresh maintenance reports"
          >
            <RefreshCw className={`w-4 h-4 ${isFetching ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          {isManagerOrAdmin && (
            <button
              type="button"
              onClick={handleOpenOosDrawer}
              className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition"
            >
              <Ban className="w-4 h-4 text-slate-600" />
              <span>Mark Out of Service</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsReportDrawerOpen(true)}
            className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 text-sm font-semibold text-white hover:bg-rose-700 transition shadow-sm"
          >
            <Plus className="w-4 h-4" />
            <span>Report Fault</span>
          </button>
        </div>
      </div>

      {/* KPI Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Shown Reports</div>
          <div className="text-2xl font-bold text-slate-900 mt-1">{stats.total}</div>
        </div>
        <div className="rounded-2xl border border-rose-200 bg-rose-50/70 p-4">
          <div className="text-xs font-medium text-rose-700">Open Blocking</div>
          <div className="text-2xl font-bold text-rose-800 mt-1">{stats.openBlocking}</div>
        </div>
        <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
          <div className="text-xs font-medium text-amber-700">In-House Alerts</div>
          <div className="text-2xl font-bold text-amber-800 mt-1">{stats.occupiedAlerts}</div>
        </div>
        <div className="rounded-2xl border border-orange-200 bg-orange-50/70 p-4">
          <div className="text-xs font-medium text-orange-700">Urgent / High</div>
          <div className="text-2xl font-bold text-orange-800 mt-1">{stats.urgentOrHigh}</div>
        </div>
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4 col-span-2 sm:col-span-1">
          <div className="text-xs font-medium text-emerald-700">Resolved</div>
          <div className="text-2xl font-bold text-emerald-800 mt-1">{stats.resolved}</div>
        </div>
      </div>

      {/* Filter Controls */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">
            Status Filter
          </label>
          <select
            aria-label="Filter by Status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
          >
            <option value="ALL">Open &amp; Resolved (All)</option>
            <option value="OPEN">Open Only (Reported + In Progress)</option>
            <option value="REPORTED">Reported</option>
            <option value="IN_PROGRESS">In Progress</option>
            <option value="RESOLVED">Resolved</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">
            Priority Filter
          </label>
          <select
            aria-label="Filter by Priority"
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
          >
            <option value="ALL">All Priorities</option>
            <option value="URGENT">URGENT</option>
            <option value="HIGH">HIGH</option>
            <option value="NORMAL">NORMAL</option>
            <option value="LOW">LOW</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">
            Search Room or Issue
          </label>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Room #, plumbing, AC..."
              className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Reports List */}
      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-36 rounded-2xl bg-slate-200/70 animate-pulse" />
          ))}
        </div>
      ) : filteredReports.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto mb-2" />
          <p className="text-sm font-semibold text-slate-900">No maintenance reports found</p>
          <p className="text-xs text-slate-500 mt-1">
            Adjust status/priority filters or report a new room issue above.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredReports.map((report) => {
            const isOpen = report.status === 'REPORTED' || report.status === 'IN_PROGRESS';
            const affectedReservations = !isHousekeeper ? report.affectedReservations || [] : [];
            const isOccupiedRoom = report.room?.status === 'OCCUPIED';

            return (
              <article
                key={report.id}
                data-testid={`maintenance-report-${report.id}`}
                className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm space-y-4"
              >
                <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
                  <div className="space-y-2 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-lg font-bold text-slate-900">
                        Room {report.room?.roomNumber ?? '—'}
                      </span>
                      {report.room?.floor?.floorNumber !== undefined && (
                        <span className="text-xs font-medium text-slate-500">
                          Floor {report.room.floor.floorNumber}
                        </span>
                      )}
                      {report.room?.status && <StatusPill status={report.room.status} size="sm" />}
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full border text-xs font-bold ${
                          PRIORITY_STYLES[report.priority] || PRIORITY_STYLES.NORMAL
                        }`}
                      >
                        {report.priority}
                      </span>
                      <StatusPill status={report.status} size="sm" />
                      {isOpen && (
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                            report.blocksRoom
                              ? 'bg-rose-50 text-rose-700 border-rose-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {report.blocksRoom ? 'Blocks Room' : 'Occupied Alert'}
                        </span>
                      )}
                    </div>

                    <div>
                      <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                        {report.issueType}
                      </div>
                      <p className="text-sm text-slate-800 mt-0.5">{report.description}</p>
                    </div>

                    <div className="text-xs text-slate-500 flex flex-wrap gap-x-4 gap-y-1">
                      <span>
                        Reported by{' '}
                        <strong className="text-slate-700">
                          {report.reportedByUser
                            ? `${report.reportedByUser.firstName} ${report.reportedByUser.lastName}`
                            : 'Staff'}
                        </strong>{' '}
                        on {formatShortDate(report.reportedAt)}
                      </span>
                      {report.resolvedAt && report.resolvedByUser && (
                        <span>
                          Resolved by{' '}
                          <strong className="text-emerald-700">
                            {report.resolvedByUser.firstName} {report.resolvedByUser.lastName}
                          </strong>{' '}
                          on {formatShortDate(report.resolvedAt)}
                        </span>
                      )}
                    </div>

                    {report.resolutionNotes && (
                      <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 px-3 py-2 text-xs text-emerald-900">
                        <span className="font-semibold">Resolution notes: </span>
                        {report.resolutionNotes}
                      </div>
                    )}
                  </div>

                  {/* Manager-only Action Controls */}
                  {isManagerOrAdmin && isOpen && (
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
                      {report.status === 'REPORTED' && (
                        <button
                          type="button"
                          onClick={() => startWorkMutation.mutate(report.id)}
                          disabled={startWorkMutation.isPending}
                          className="min-h-[44px] px-4 rounded-xl border border-sky-300 bg-sky-50 text-xs font-semibold text-sky-800 hover:bg-sky-100 transition"
                        >
                          Start Work
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openResolveModal(report)}
                        className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 rounded-xl bg-emerald-600 text-sm font-semibold text-white hover:bg-emerald-700 transition shadow-sm"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Resolve</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Occupied Room Move Prompt + Upcoming 14-Day Affected Reservations (NEVER shown to Housekeeper) */}
                {!isHousekeeper && isOpen && (isOccupiedRoom || affectedReservations.length > 0) && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 space-y-2.5">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-amber-900">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                        <span>
                          {isOccupiedRoom && affectedReservations.length === 0
                            ? 'Room is currently OCCUPIED — decide whether to move the in-house guest.'
                            : `Affected Reservations (Next 14 Days): ${affectedReservations.length}`}
                        </span>
                      </div>

                      {isOccupiedRoom && (
                        <Link
                          href={`/front-desk?tab=room-rack&roomId=${report.roomId}`}
                          className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-600 px-3 text-xs font-semibold text-white hover:bg-amber-700 transition"
                        >
                          <span>Move In-House Guest</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </Link>
                      )}
                    </div>

                    {affectedReservations.length > 0 && (
                      <ul className="divide-y divide-amber-200/70 bg-white/80 rounded-xl border border-amber-200/70">
                        {affectedReservations.map((res) => (
                          <li
                            key={res.id}
                            className="p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                          >
                            <div className="text-xs space-y-0.5">
                              <div className="font-semibold text-slate-900">
                                {res.confirmationNumber} •{' '}
                                <span>{res.guest?.fullName || 'Assigned Guest'}</span>
                              </div>
                              <div className="text-slate-600">
                                {formatShortDate(res.checkInDate)} →{' '}
                                {formatShortDate(res.checkOutDate)} ({res.status})
                              </div>
                            </div>

                            <Link
                              href={`/reservations?reservationId=${res.id}`}
                              className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-white px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100 transition shrink-0"
                            >
                              <span>Move Reservation</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </Link>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Resolve Maintenance Modal (Hotel Manager & Super Admin only) */}
      {resolveTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="resolve-modal-title"
        >
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm"
            onClick={() => !resolveMutation.isPending && setResolveTarget(null)}
          />
          <div className="relative z-10 w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="resolve-modal-title" className="text-lg font-bold text-slate-900">
                  Resolve Maintenance — Room {resolveTarget.room?.roomNumber ?? ''}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {resolveTarget.issueType}: {resolveTarget.description}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setResolveTarget(null)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                aria-label="Close resolve modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {resolveOtherOpenCount > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <strong>Note:</strong> This room has {resolveOtherOpenCount} other open maintenance
                report(s), so it will stay in <strong>MAINTENANCE</strong> until all open reports
                are resolved.
              </div>
            )}

            {resolveRoomIsOccupied && (
              <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900">
                Room is currently <strong>OCCUPIED</strong> and will remain OCCUPIED after
                resolution.
              </div>
            )}

            <form onSubmit={handleResolveSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
                  Resolution Notes (Required)
                </label>
                <textarea
                  value={resolveNotes}
                  onChange={(e) => setResolveNotes(e.target.value)}
                  required
                  rows={3}
                  placeholder="Describe the repair completed and verification checks..."
                  className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
                />
              </div>

              {!resolveRoomIsOccupied && resolveOtherOpenCount === 0 && (
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
                    Room Status After Resolution
                  </label>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setResolveRoomStatus('DIRTY')}
                      className={`min-h-[44px] p-3 rounded-xl border text-left transition ${
                        resolveRoomStatus === 'DIRTY'
                          ? 'border-amber-500 bg-amber-50 ring-2 ring-amber-500/20'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-sm font-bold text-slate-900">DIRTY</div>
                      <div className="text-[11px] text-slate-500">
                        Needs cleaning before sale (Default)
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setResolveRoomStatus('AVAILABLE')}
                      className={`min-h-[44px] p-3 rounded-xl border text-left transition ${
                        resolveRoomStatus === 'AVAILABLE'
                          ? 'border-emerald-600 bg-emerald-50 ring-2 ring-emerald-600/20'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-sm font-bold text-slate-900">AVAILABLE</div>
                      <div className="text-[11px] text-slate-500">
                        Clean and ready for check-in
                      </div>
                    </button>
                  </div>
                </div>
              )}

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setResolveTarget(null)}
                  disabled={resolveMutation.isPending}
                  className="min-h-[44px] flex-1 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!resolveNotes.trim() || resolveMutation.isPending}
                  className="min-h-[44px] flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{resolveMutation.isPending ? 'Resolving...' : 'Confirm Resolution'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Report Fault Drawer */}
      <ReportFaultDrawer
        isOpen={isReportDrawerOpen}
        onClose={() => setIsReportDrawerOpen(false)}
        rooms={rooms}
        isHousekeeper={isHousekeeper}
      />

      {/* Manager Mark Out-of-Service Drawer */}
      {isManagerOrAdmin && (
        <SlideOverDrawer
          isOpen={isOosDrawerOpen}
          onClose={() => setIsOosDrawerOpen(false)}
          title="Mark Room Out of Service"
          description="Block a room for refurbishment or extended downtime and review affected reservations."
          size="md"
        >
          <form onSubmit={handleOosSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
                Room
              </label>
              <select
                value={oosRoomId}
                onChange={(e) => setOosRoomId(e.target.value)}
                required
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
              >
                <option value="">Select room...</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id} disabled={r.status === 'OCCUPIED'}>
                    Room {r.roomNumber} — {r.status}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
                Expected Back Date
              </label>
              <input
                type="date"
                value={oosExpectedBackDate}
                onChange={(e) => setOosExpectedBackDate(e.target.value)}
                required
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
                Reason
              </label>
              <textarea
                value={oosReason}
                onChange={(e) => setOosReason(e.target.value)}
                required
                rows={3}
                placeholder="Reason for taking room out of service..."
                className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900"
              />
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setIsOosDrawerOpen(false)}
                className="min-h-[44px] flex-1 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={!oosRoomId || !oosReason.trim() || !oosExpectedBackDate || oosMutation.isPending}
                className="min-h-[44px] flex-1 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {oosMutation.isPending ? 'Saving...' : 'Mark Out of Service'}
              </button>
            </div>
          </form>

          {oosAffectedResult && oosAffectedResult.affectedReservations.length > 0 && (
            <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 space-y-2">
              <div className="text-xs font-bold text-amber-900">
                Room {oosAffectedResult.roomNumber} has {oosAffectedResult.affectedReservations.length}{' '}
                affected reservation(s) in the next 14 days:
              </div>
              <ul className="space-y-2">
                {oosAffectedResult.affectedReservations.map((res) => (
                  <li
                    key={res.id}
                    className="rounded-lg bg-white border border-amber-200 p-2.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-slate-900">
                        {res.confirmationNumber} • {res.guest?.fullName || 'Guest'}
                      </div>
                      <div className="text-slate-600">
                        {formatShortDate(res.checkInDate)} → {formatShortDate(res.checkOutDate)}
                      </div>
                    </div>
                    <Link
                      href={`/reservations?reservationId=${res.id}`}
                      className="min-h-[44px] inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 text-xs font-semibold text-white hover:bg-amber-700 shrink-0"
                    >
                      <span>Move</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </SlideOverDrawer>
      )}
    </div>
  );
}
