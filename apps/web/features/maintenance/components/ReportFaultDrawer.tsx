'use client';

import React, { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Wrench } from 'lucide-react';
import { SlideOverDrawer, useToast } from '@ehms/ui';
import type {
  MaintenancePriority,
  MaintenanceReportItem,
  RoomItem,
} from '@ehms/api-client';
import { api, isApiClientError } from '@/lib/api-client';

const ISSUE_TYPES = [
  'PLUMBING',
  'ELECTRICAL',
  'HVAC',
  'CARPENTRY',
  'APPLIANCE',
  'CLEANING_EQUIPMENT',
  'OTHER',
] as const;

const PRIORITIES: MaintenancePriority[] = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];

interface ReportFaultDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  rooms: RoomItem[];
  initialRoomId?: string;
  isHousekeeper?: boolean;
  onCreated?: (report: MaintenanceReportItem) => void;
}

export const ReportFaultDrawer: React.FC<ReportFaultDrawerProps> = ({
  isOpen,
  onClose,
  rooms,
  initialRoomId = '',
  isHousekeeper = false,
  onCreated,
}) => {
  const toast = useToast();
  const queryClient = useQueryClient();

  const [roomId, setRoomId] = useState(initialRoomId);
  const [issueType, setIssueType] = useState<string>('PLUMBING');
  const [priority, setPriority] = useState<MaintenancePriority>('NORMAL');
  const [description, setDescription] = useState('');

  useEffect(() => {
    if (isOpen) {
      setRoomId(initialRoomId || rooms[0]?.id || '');
      setIssueType('PLUMBING');
      setPriority('NORMAL');
      setDescription('');
    }
  }, [isOpen, initialRoomId, rooms]);

  const createMutation = useMutation({
    mutationFn: () =>
      api.maintenance.create({
        roomId,
        issueType,
        priority,
        description: description.trim(),
      }),
    onSuccess: (report) => {
      queryClient.invalidateQueries({ queryKey: ['maintenance'] });
      queryClient.invalidateQueries({ queryKey: ['housekeeping'] });
      queryClient.invalidateQueries({ queryKey: ['rooms'] });
      queryClient.invalidateQueries({ queryKey: ['front-desk'] });

      const roomNum =
        report.room?.roomNumber || rooms.find((r) => r.id === roomId)?.roomNumber || '';
      const affectedCount =
        !isHousekeeper && Array.isArray(report.affectedReservations)
          ? report.affectedReservations.length
          : 0;

      const msg =
        affectedCount > 0
          ? `Fault logged for Room ${roomNum}. ${affectedCount} upcoming reservation(s) in the next 14 days need reassignment.`
          : `Fault logged for Room ${roomNum}.`;

      toast.success(msg, 'Fault Reported');
      onCreated?.(report);
      onClose();
    },
    onError: (err: unknown) => {
      const msg = isApiClientError(err) ? err.message : 'Unable to submit maintenance fault.';
      toast.error(msg, 'Fault Report Failed');
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomId || !description.trim()) return;
    createMutation.mutate();
  };

  return (
    <SlideOverDrawer
      isOpen={isOpen}
      onClose={onClose}
      title="Report Room Fault"
      description="Log a maintenance issue so engineering can resolve it."
      size="md"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
            Room
          </label>
          <select
            value={roomId}
            onChange={(e) => setRoomId(e.target.value)}
            required
            aria-label="Room"
            className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
          >
            <option value="">Select room...</option>
            {rooms.map((room) => (
              <option key={room.id} value={room.id}>
                Room {room.roomNumber}
                {room.floor?.floorNumber !== undefined ? ` (Floor ${room.floor.floorNumber})` : ''} —{' '}
                {room.status}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
            Issue Type
          </label>
          <div className="grid grid-cols-2 gap-2">
            {ISSUE_TYPES.map((type) => {
              const active = issueType === type;
              return (
                <button
                  key={type}
                  type="button"
                  onClick={() => setIssueType(type)}
                  className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs font-semibold transition text-left ${
                    active
                      ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {type.replace('_', ' ')}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
            Priority
          </label>
          <div className="grid grid-cols-4 gap-2">
            {PRIORITIES.map((p) => {
              const active = priority === p;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPriority(p)}
                  className={`min-h-[44px] px-2 rounded-xl border text-xs font-semibold transition ${
                    active
                      ? p === 'URGENT'
                        ? 'bg-rose-600 text-white border-rose-600'
                        : p === 'HIGH'
                        ? 'bg-amber-600 text-white border-amber-600'
                        : 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {p}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
            Fault Description
          </label>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            required
            rows={4}
            placeholder="Describe the issue (e.g., shower tap leaking, AC unit rattling)..."
            className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
          />
        </div>

        <div className="flex flex-col sm:flex-row gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] flex-1 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!roomId || !description.trim() || createMutation.isPending}
            className="min-h-[44px] flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50 transition"
          >
            <Wrench className="w-4 h-4" />
            <span>{createMutation.isPending ? 'Submitting...' : 'Submit Fault'}</span>
          </button>
        </div>
      </form>
    </SlideOverDrawer>
  );
};
