'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/auth.store';
import { StatusPill, DataTable, Column, SlideOverDrawer, Button, useToast } from '@ehms/ui';
import type { NightAuditLogItem } from '@ehms/api-client';
import { api, isApiClientError } from '@/lib/api-client';
import {
  BedDouble,
  Users,
  Sparkles,
  CalendarCheck,
  TrendingUp,
  Eye,
  AlertTriangle,
  MoonStar,
  Play,
} from 'lucide-react';

function formatEtb(value: number | string | undefined | null): string {
  const num = Number(value ?? 0);
  if (Number.isNaN(num)) return '0.00 ETB';
  return `${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ETB`;
}

interface RoomPreview {
  id: string;
  roomNumber: string;
  roomType: string;
  floor: number;
  status: string;
  rate: string;
}

const SAMPLE_ROOMS: RoomPreview[] = [
  { id: '1', roomNumber: '101', roomType: 'Standard Single', floor: 1, status: 'AVAILABLE', rate: 'ETB 1,800' },
  { id: '2', roomNumber: '102', roomType: 'Standard Single', floor: 1, status: 'OCCUPIED', rate: 'ETB 1,800' },
  { id: '3', roomNumber: '103', roomType: 'Standard Double', floor: 1, status: 'DIRTY', rate: 'ETB 2,500' },
  { id: '4', roomNumber: '201', roomType: 'Standard Double', floor: 2, status: 'CLEANING', rate: 'ETB 2,500' },
  { id: '5', roomNumber: '202', roomType: 'Standard Double', floor: 2, status: 'RESERVED', rate: 'ETB 2,500' },
  { id: '6', roomNumber: '301', roomType: 'Deluxe Suite', floor: 3, status: 'MAINTENANCE', rate: 'ETB 5,200' },
  { id: '7', roomNumber: '302', roomType: 'Deluxe Suite', floor: 3, status: 'OUT_OF_SERVICE', rate: 'ETB 5,200' },
];

export default function DashboardPage() {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [selectedRoom, setSelectedRoom] = useState<RoomPreview | null>(null);
  const [search, setSearch] = useState('');
  const [lastRunResult, setLastRunResult] = useState<NightAuditLogItem | null>(null);

  const isSuperAdmin = user?.role === 'Super Admin' || user?.role === 'SUPER_ADMIN';
  const canReadNightAudit =
    isSuperAdmin || Boolean(user?.permissions?.includes('night_audit:read'));
  const canRunNightAudit =
    isSuperAdmin || Boolean(user?.permissions?.includes('night_audit:create'));
  const canReadFrontDesk =
    isSuperAdmin || Boolean(user?.permissions?.includes('front_desk:read'));

  const { data: nightAuditStatus } = useQuery({
    queryKey: ['night-audit', 'status'],
    queryFn: () => api.nightAudit.getStatus(),
    enabled: canReadNightAudit,
  });

  const { data: frontDeskSummary } = useQuery({
    queryKey: ['front-desk', 'summary'],
    queryFn: () => api.frontDesk.getSummary(),
    enabled: canReadFrontDesk,
  });

  const pendingAuditDate =
    nightAuditStatus?.nextPendingAuditDate ?? frontDeskSummary?.oldestUnauditedNightDate ?? null;
  const auditPending =
    Boolean(nightAuditStatus?.auditPending) || Boolean(pendingAuditDate);

  const runNightAuditMutation = useMutation({
    mutationFn: (auditDate?: string) => api.nightAudit.run(auditDate),
    onSuccess: (result) => {
      setLastRunResult(result);
      queryClient.invalidateQueries({ queryKey: ['night-audit'] });
      queryClient.invalidateQueries({ queryKey: ['front-desk', 'summary'] });
      if (result.status === 'COMPLETED_WITH_ERRORS') {
        toast.warning(
          `Audit ${result.auditDate} finished with ${result.details?.errors?.length ?? 1} reservation error(s). Retry once resolved.`,
          'Night Audit Completed With Errors'
        );
      } else {
        toast.success(`Night audit for ${result.auditDate} completed.`, 'Night Audit Complete');
      }
    },
    onError: (err) => {
      const msg = isApiClientError(err) ? err.message : 'Unable to run night audit.';
      toast.error(msg, 'Night Audit Failed');
    },
  });

  const activeAuditSummary =
    lastRunResult ??
    (nightAuditStatus?.nextAuditLog?.status === 'COMPLETED_WITH_ERRORS'
      ? nightAuditStatus.nextAuditLog
      : nightAuditStatus?.lastCompletedAudit) ??
    null;

  const filteredRooms = SAMPLE_ROOMS.filter(
    (r) =>
      r.roomNumber.toLowerCase().includes(search.toLowerCase()) ||
      r.roomType.toLowerCase().includes(search.toLowerCase()) ||
      r.status.toLowerCase().includes(search.toLowerCase())
  );

  const columns: Column<RoomPreview>[] = [
    {
      key: 'roomNumber',
      header: 'Room',
      render: (r) => (
        <span className="font-bold text-slate-900 flex items-center gap-2">
          <BedDouble className="w-4 h-4 text-slate-400" />
          Room {r.roomNumber}
        </span>
      ),
    },
    {
      key: 'roomType',
      header: 'Category',
      render: (r) => <span className="text-slate-600">{r.roomType}</span>,
    },
    {
      key: 'floor',
      header: 'Floor',
      render: (r) => <span className="text-slate-500">Floor {r.floor}</span>,
    },
    {
      key: 'rate',
      header: 'Base Rate',
      render: (r) => <span className="font-medium text-slate-700">{r.rate}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => <StatusPill status={r.status} size="sm" />,
    },
    {
      key: 'actions',
      header: 'Action',
      render: (r) => (
        <button
          onClick={(e) => {
            e.stopPropagation();
            setSelectedRoom(r);
          }}
          className="p-1.5 rounded-lg text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 transition"
          title="Inspect Room Details"
        >
          <Eye className="w-4 h-4" />
        </button>
      ),
    },
  ];

  const srsStatuses = [
    'AVAILABLE',
    'RESERVED',
    'OCCUPIED',
    'CLEANING',
    'DIRTY',
    'MAINTENANCE',
    'OUT_OF_SERVICE',
  ];

  return (
    <div className="space-y-8">
      {/* Welcome Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-2 border-b border-slate-200">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Operations Dashboard
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Welcome back,{' '}
            <span className="font-semibold text-slate-800">
              {user?.firstName ? `${user.firstName} ${user.lastName}` : (user?.name || user?.email)}
            </span>
            . Hotel live status overview in Addis Ababa (EAT).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            Live Property System
          </span>
        </div>
      </div>

      {/* Night Audit Pending Banner & Manual Trigger */}
      {(canReadNightAudit || canReadFrontDesk) && (auditPending || activeAuditSummary) && (
        <div
          className={`rounded-2xl border p-5 shadow-sm space-y-4 ${
            auditPending
              ? 'bg-amber-50/90 border-amber-200'
              : 'bg-white border-slate-200'
          }`}
          data-testid="night-audit-banner"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div
                className={`p-2.5 rounded-xl border ${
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
                <h2 className="text-sm font-bold text-slate-900">
                  {auditPending && pendingAuditDate
                    ? `Audit pending for ${pendingAuditDate}`
                    : `Night audits up to date${
                        nightAuditStatus?.lastCompletedAuditDate
                          ? ` (last completed: ${nightAuditStatus.lastCompletedAuditDate})`
                          : ''
                      }`}
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Manual trigger only: posts scheduled room nights, taxes, and marks arrived un-checked-in bookings as no-show.
                </p>
              </div>
            </div>

            {canRunNightAudit && auditPending && pendingAuditDate && (
              <Button
                variant="primary"
                size="sm"
                disabled={runNightAuditMutation.isPending}
                onClick={() => runNightAuditMutation.mutate(pendingAuditDate)}
              >
                <Play className="w-3.5 h-3.5 mr-1.5" />
                {runNightAuditMutation.isPending
                  ? `Running (${pendingAuditDate})...`
                  : `Run Night Audit (${pendingAuditDate})`}
              </Button>
            )}
          </div>

          {canReadNightAudit && activeAuditSummary?.details && (
            <div className="space-y-3 pt-3 border-t border-slate-200/70">
              <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
                <div className="bg-white/90 rounded-xl border border-slate-200 p-3">
                  <div className="text-slate-500">Audit Date ({activeAuditSummary.status})</div>
                  <div className="font-bold text-slate-900 mt-0.5">
                    {activeAuditSummary.auditDate}
                  </div>
                </div>
                <div className="bg-white/90 rounded-xl border border-slate-200 p-3">
                  <div className="text-slate-500">Rooms Occupied</div>
                  <div className="font-bold text-slate-900 mt-0.5">
                    {activeAuditSummary.details.roomsOccupied ??
                      activeAuditSummary.totalRoomsOccupied}
                  </div>
                </div>
                <div className="bg-white/90 rounded-xl border border-slate-200 p-3">
                  <div className="text-slate-500">Room Revenue (Net)</div>
                  <div className="font-bold text-slate-900 mt-0.5">
                    {formatEtb(activeAuditSummary.details.roomRevenueNet)}
                  </div>
                </div>
                <div className="bg-white/90 rounded-xl border border-slate-200 p-3">
                  <div className="text-slate-500">Taxes Posted</div>
                  <div className="font-bold text-slate-900 mt-0.5">
                    {formatEtb(activeAuditSummary.details.taxes)}
                  </div>
                </div>
                <div className="bg-white/90 rounded-xl border border-slate-200 p-3">
                  <div className="text-slate-500">No-Shows / Overstays</div>
                  <div className="font-bold text-slate-900 mt-0.5">
                    {activeAuditSummary.details.noShows?.count ?? 0} /{' '}
                    {activeAuditSummary.details.overstays?.count ?? 0}
                  </div>
                </div>
              </div>

              {activeAuditSummary.details.openShiftsWarning && (
                <div className="rounded-xl bg-amber-100/80 border border-amber-300 px-3.5 py-2 text-xs font-medium text-amber-900">
                  Warning: {activeAuditSummary.details.openShiftsWarning}
                </div>
              )}

              {activeAuditSummary.details.errors &&
                activeAuditSummary.details.errors.length > 0 && (
                  <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2 text-xs text-rose-800 space-y-1">
                    <div className="font-bold">Reservation Errors (retry after fixing):</div>
                    {activeAuditSummary.details.errors.map((err, idx) => (
                      <div key={`${err.reservationId}-${idx}`}>
                        {err.confirmationNumber || err.reservationId} ({err.step}): {err.reason}
                      </div>
                    ))}
                  </div>
                )}
            </div>
          )}
        </div>
      )}

      {/* Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Occupancy
            </span>
            <div className="p-2 bg-emerald-50 text-emerald-600 rounded-xl">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          <div>
            <div className="text-2xl font-black text-slate-900">72.4%</div>
            <p className="text-xs text-slate-500 mt-0.5">48 of 66 Rooms In-House</p>
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Arrivals Today
            </span>
            <div className="p-2 bg-blue-50 text-blue-600 rounded-xl">
              <CalendarCheck className="w-4 h-4" />
            </div>
          </div>
          <div>
            <div className="text-2xl font-black text-slate-900">14</div>
            <p className="text-xs text-slate-500 mt-0.5">8 Checked-In • 6 Pending</p>
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Housekeeping
            </span>
            <div className="p-2 bg-amber-50 text-amber-600 rounded-xl">
              <Sparkles className="w-4 h-4" />
            </div>
          </div>
          <div>
            <div className="text-2xl font-black text-slate-900">6</div>
            <p className="text-xs text-slate-500 mt-0.5">4 Dirty • 2 In Progress</p>
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              In-House Guests
            </span>
            <div className="p-2 bg-indigo-50 text-indigo-600 rounded-xl">
              <Users className="w-4 h-4" />
            </div>
          </div>
          <div>
            <div className="text-2xl font-black text-slate-900">83</div>
            <p className="text-xs text-slate-500 mt-0.5">Active Guest Profiles</p>
          </div>
        </div>
      </div>

      {/* 7 SRS Room Status Tokens Showcase */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Design System: 7 SRS Room Status Tokens
            </h2>
            <p className="text-xs text-slate-500">
              Canonical color tokens adhering to Ethiopian Hospitality Requirements (SRS).
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          {srsStatuses.map((s) => (
            <StatusPill key={s} status={s} size="md" />
          ))}
        </div>
      </div>

      {/* Live Room Rack Data Table */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900">Room Status Overview</h2>
            <p className="text-xs text-slate-500">
              Click any room row to open the SlideOverDrawer inspector.
            </p>
          </div>
        </div>

        <DataTable
          columns={columns}
          data={filteredRooms}
          searchable
          searchQuery={search}
          onSearchChange={setSearch}
          searchPlaceholder="Search rooms, category, or status..."
          onRowClick={(r) => setSelectedRoom(r)}
        />
      </div>

      {/* SlideOverDrawer for Room Details Inspection */}
      <SlideOverDrawer
        isOpen={Boolean(selectedRoom)}
        onClose={() => setSelectedRoom(null)}
        title={selectedRoom ? `Room ${selectedRoom.roomNumber} Inspection` : 'Room Details'}
        description="View and update room status, housekeeping notes, and rate configuration."
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            <button
              onClick={() => setSelectedRoom(null)}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition"
            >
              Close
            </button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => setSelectedRoom(null)}
            >
              Save Changes
            </Button>
          </div>
        }
      >
        {selectedRoom && (
          <div className="space-y-6">
            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between">
              <div>
                <div className="text-xs text-slate-500 font-medium">Room Number</div>
                <div className="text-xl font-bold text-slate-900">
                  Room {selectedRoom.roomNumber}
                </div>
              </div>
              <StatusPill status={selectedRoom.status} size="lg" />
            </div>

            <div className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-slate-700">Category</label>
                <input
                  type="text"
                  readOnly
                  value={selectedRoom.roomType}
                  className="w-full mt-1.5 px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-800"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700">Floor Location</label>
                <input
                  type="text"
                  readOnly
                  value={`Floor ${selectedRoom.floor}`}
                  className="w-full mt-1.5 px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-800"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700">Base Rate (ETB)</label>
                <input
                  type="text"
                  readOnly
                  value={selectedRoom.rate}
                  className="w-full mt-1.5 px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-800"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700">Housekeeping Transition</label>
                <p className="text-xs text-slate-500 mt-0.5">
                  Per ADR 2.5: Room cleaning completion transitions status directly to AVAILABLE (no supervisor inspection gate).
                </p>
              </div>
            </div>
          </div>
        )}
      </SlideOverDrawer>
    </div>
  );
}
