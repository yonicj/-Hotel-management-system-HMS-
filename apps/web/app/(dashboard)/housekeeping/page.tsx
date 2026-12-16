'use client';

import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Hand,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  UserCheck,
  Wand2,
  Wifi,
  WifiOff,
  Wrench,
} from 'lucide-react';
import { SlideOverDrawer, StatusPill, useToast } from '@ehms/ui';
import type {
  CreateHousekeepingTaskPayload,
  FloorItem,
  HousekeepingTaskItem,
  HousekeepingTaskPriority,
  HousekeepingTaskStatus,
  HousekeepingTaskType,
  RoomItem,
  StaffUserItem,
} from '@ehms/api-client';
import { api, isApiClientError } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';
import { useRoomStatusSocket } from '@/hooks/use-room-status-socket';
import { ReportFaultDrawer } from '@/features/maintenance/components/ReportFaultDrawer';

const PRIORITY_STYLES: Record<HousekeepingTaskPriority, string> = {
  URGENT: 'bg-rose-100 text-rose-800 border-rose-200',
  HIGH: 'bg-amber-100 text-amber-800 border-amber-200',
  NORMAL: 'bg-blue-50 text-blue-700 border-blue-200',
  LOW: 'bg-slate-100 text-slate-600 border-slate-200',
};

const PRIORITY_ORDER: Record<HousekeepingTaskPriority, number> = {
  URGENT: 4,
  HIGH: 3,
  NORMAL: 2,
  LOW: 1,
};

const TASK_TYPE_LABELS: Record<HousekeepingTaskType, string> = {
  CHECKOUT_CLEAN: 'Checkout Clean',
  STAYOVER_CLEAN: 'Stayover Clean',
  TURNDOWN: 'Turndown',
  INSPECTION: 'Inspection',
  MAINTENANCE: 'Maintenance',
};

const HOUSEKEEPER_FILTER_TABS = [
  { id: 'ALL', label: 'All Tasks' },
  { id: 'UNASSIGNED', label: 'Unassigned' },
  { id: 'MINE', label: 'My Tasks' },
  { id: 'DONE', label: 'Completed' },
] as const;

type HousekeeperFilter = (typeof HOUSEKEEPER_FILTER_TABS)[number]['id'];

const BOARD_COLUMNS: Array<{
  key: 'PENDING' | 'IN_PROGRESS' | 'DONE';
  title: string;
  statuses: HousekeepingTaskStatus[];
  accent: string;
}> = [
  {
    key: 'PENDING',
    title: 'Pending',
    statuses: ['PENDING'],
    accent: 'border-t-amber-500',
  },
  {
    key: 'IN_PROGRESS',
    title: 'In Progress',
    statuses: ['IN_PROGRESS'],
    accent: 'border-t-sky-500',
  },
  {
    key: 'DONE',
    title: 'Completed',
    statuses: ['COMPLETED', 'VERIFIED'],
    accent: 'border-t-emerald-500',
  },
];

function formatFloorLabel(floor?: { floorNumber: number; name?: string | null }): string {
  if (!floor) return 'Floor —';
  return floor.name ? `Floor ${floor.floorNumber} • ${floor.name}` : `Floor ${floor.floorNumber}`;
}

export default function HousekeepingPage() {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const toast = useToast();

  const isHousekeeper = user?.role === 'Housekeeper';
  const isManagerOrAdmin =
    user?.role === 'Hotel Manager' ||
    user?.role === 'Super Admin' ||
    user?.role === 'SUPER_ADMIN';

  const { connectionState } = useRoomStatusSocket({
    onRoomStatusChanged: () => {
      queryClient.invalidateQueries({ queryKey: ['housekeeping'] });
      queryClient.invalidateQueries({ queryKey: ['rooms'] });
    },
  });

  // Housekeeper mobile state
  const [hkFilter, setHkFilter] = useState<HousekeeperFilter>('ALL');

  // Manager board filters
  const [housekeeperFilter, setHousekeeperFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [floorFilter, setFloorFilter] = useState<string>('ALL');

  // Drawers
  const [faultRoomId, setFaultRoomId] = useState<string>('');
  const [isFaultDrawerOpen, setIsFaultDrawerOpen] = useState(false);

  const [isCreateTaskOpen, setIsCreateTaskOpen] = useState(false);
  const [newTaskRoomId, setNewTaskRoomId] = useState('');
  const [newTaskType, setNewTaskType] = useState<HousekeepingTaskType>('STAYOVER_CLEAN');
  const [newTaskPriority, setNewTaskPriority] = useState<HousekeepingTaskPriority>('NORMAL');
  const [newTaskAssignee, setNewTaskAssignee] = useState('');
  const [newTaskNotes, setNewTaskNotes] = useState('');

  // Queries — NEVER fetch guests, reservations, folios, or money!
  const {
    data: tasks = [],
    isLoading: isLoadingTasks,
    isFetching: isFetchingTasks,
  } = useQuery<HousekeepingTaskItem[]>({
    queryKey: ['housekeeping', 'tasks'],
    queryFn: () => api.housekeeping.getTasks(),
  });

  const { data: rooms = [] } = useQuery<RoomItem[]>({
    queryKey: ['rooms'],
    queryFn: () => api.rooms.getAll(),
  });

  const { data: floors = [] } = useQuery<FloorItem[]>({
    queryKey: ['floors'],
    queryFn: () => api.floors.getAll(),
    enabled: !isHousekeeper,
  });

  const { data: staffResult } = useQuery({
    queryKey: ['users', 'housekeepers'],
    queryFn: () => api.users.list({ limit: 100 }),
    enabled: isManagerOrAdmin,
  });

  const housekeepers: StaffUserItem[] = useMemo(() => {
    const allUsers = staffResult?.users ?? [];
    return allUsers.filter((u) => u.isActive && u.role?.name === 'Housekeeper');
  }, [staffResult]);

  // Visible tasks — defensive scoping for Housekeeper (only own + unassigned)
  const scopedTasks = useMemo(() => {
    const base = isHousekeeper
      ? tasks.filter((t) => t.assignedTo === user?.id || t.assignedTo === null)
      : tasks;

    return [...base].sort((a, b) => {
      const pDiff = (PRIORITY_ORDER[b.priority] ?? 0) - (PRIORITY_ORDER[a.priority] ?? 0);
      if (pDiff !== 0) return pDiff;
      return (a.room?.roomNumber || '').localeCompare(b.room?.roomNumber || '');
    });
  }, [tasks, isHousekeeper, user?.id]);

  // Housekeeper mobile filtered cards
  const housekeeperCards = useMemo(() => {
    switch (hkFilter) {
      case 'UNASSIGNED':
        return scopedTasks.filter(
          (t) => t.assignedTo === null && t.status !== 'COMPLETED' && t.status !== 'VERIFIED'
        );
      case 'MINE':
        return scopedTasks.filter(
          (t) => t.assignedTo === user?.id && t.status !== 'COMPLETED' && t.status !== 'VERIFIED'
        );
      case 'DONE':
        return scopedTasks.filter((t) => t.status === 'COMPLETED' || t.status === 'VERIFIED');
      default:
        return scopedTasks;
    }
  }, [scopedTasks, hkFilter, user?.id]);

  // Manager filtered tasks
  const managerFilteredTasks = useMemo(() => {
    return scopedTasks.filter((task) => {
      if (housekeeperFilter === 'UNASSIGNED' && task.assignedTo !== null) return false;
      if (
        housekeeperFilter !== 'ALL' &&
        housekeeperFilter !== 'UNASSIGNED' &&
        task.assignedTo !== housekeeperFilter
      ) {
        return false;
      }
      if (statusFilter !== 'ALL' && task.status !== statusFilter) return false;
      if (floorFilter !== 'ALL' && task.room?.floorId !== floorFilter) return false;
      return true;
    });
  }, [scopedTasks, housekeeperFilter, statusFilter, floorFilter]);

  const floorSections = useMemo(() => {
    const map = new Map<
      string,
      { floorId: string; floorNumber: number; floorName: string | null; tasks: HousekeepingTaskItem[] }
    >();

    for (const f of floors) {
      if (floorFilter !== 'ALL' && f.id !== floorFilter) continue;
      map.set(f.id, {
        floorId: f.id,
        floorNumber: f.floorNumber,
        floorName: f.name ?? null,
        tasks: [],
      });
    }

    for (const t of managerFilteredTasks) {
      const fId = t.room?.floor?.id || t.room?.floorId || 'unassigned-floor';
      const fNum = t.room?.floor?.floorNumber ?? 999;
      const fName = t.room?.floor?.name ?? null;
      if (!map.has(fId)) {
        map.set(fId, { floorId: fId, floorNumber: fNum, floorName: fName, tasks: [] });
      }
      map.get(fId)!.tasks.push(t);
    }

    return Array.from(map.values()).sort((a, b) => a.floorNumber - b.floorNumber);
  }, [floors, floorFilter, managerFilteredTasks]);

  const refreshAll = () => {
    queryClient.invalidateQueries({ queryKey: ['housekeeping'] });
    queryClient.invalidateQueries({ queryKey: ['rooms'] });
    queryClient.invalidateQueries({ queryKey: ['front-desk'] });
  };

  // Mutations
  const claimMutation = useMutation({
    mutationFn: (taskId: string) => api.housekeeping.claimTask(taskId),
    onSuccess: (updated) => {
      refreshAll();
      toast.success(`Room ${updated.room?.roomNumber ?? ''} claimed.`, 'Task Claimed');
    },
    onError: (err: unknown) => {
      toast.error(isApiClientError(err) ? err.message : 'Unable to claim task.', 'Claim Failed');
    },
  });

  const startMutation = useMutation({
    mutationFn: (taskId: string) => api.housekeeping.startTask(taskId),
    onSuccess: (updated) => {
      refreshAll();
      toast.success(`Cleaning started for Room ${updated.room?.roomNumber ?? ''}.`, 'In Progress');
    },
    onError: (err: unknown) => {
      toast.error(isApiClientError(err) ? err.message : 'Unable to start cleaning.', 'Start Failed');
    },
  });

  const completeMutation = useMutation({
    mutationFn: (taskId: string) => api.housekeeping.completeTask(taskId),
    onSuccess: (updated) => {
      refreshAll();
      toast.success(`Room ${updated.room?.roomNumber ?? ''} marked clean.`, 'Completed');
    },
    onError: (err: unknown) => {
      toast.error(
        isApiClientError(err) ? err.message : 'Unable to mark room clean.',
        'Completion Blocked'
      );
    },
  });

  const assignMutation = useMutation({
    mutationFn: ({ taskId, assignedTo }: { taskId: string; assignedTo: string | null }) =>
      api.housekeeping.assignTask(taskId, assignedTo),
    onSuccess: (updated) => {
      refreshAll();
      toast.success(
        updated.assignedUser
          ? `Room ${updated.room?.roomNumber ?? ''} assigned to ${updated.assignedUser.firstName} ${updated.assignedUser.lastName}.`
          : `Room ${updated.room?.roomNumber ?? ''} unassigned.`,
        'Assignment Updated'
      );
    },
    onError: (err: unknown) => {
      toast.error(isApiClientError(err) ? err.message : 'Unable to assign task.', 'Assign Failed');
    },
  });

  const autoAssignMutation = useMutation({
    mutationFn: () => api.housekeeping.autoAssign(),
    onSuccess: (res) => {
      refreshAll();
      if (res.assignedCount === 0) {
        toast.info('All open housekeeping tasks are already assigned.', 'Auto-Assign');
      } else {
        toast.success(
          `Assigned ${res.assignedCount} task(s) evenly across active housekeepers.`,
          'Auto-Assign Complete'
        );
      }
    },
    onError: (err: unknown) => {
      toast.error(
        isApiClientError(err) ? err.message : 'Unable to auto-assign tasks.',
        'Auto-Assign Failed'
      );
    },
  });

  const createTaskMutation = useMutation({
    mutationFn: (payload: CreateHousekeepingTaskPayload) => api.housekeeping.createTask(payload),
    onSuccess: (created) => {
      refreshAll();
      toast.success(
        `${TASK_TYPE_LABELS[created.taskType]} created for Room ${created.room?.roomNumber ?? ''}.`,
        'Task Created'
      );
      setIsCreateTaskOpen(false);
      setNewTaskNotes('');
      setNewTaskAssignee('');
    },
    onError: (err: unknown) => {
      toast.error(isApiClientError(err) ? err.message : 'Unable to create task.', 'Create Failed');
    },
  });

  const openFaultForm = (roomId?: string) => {
    setFaultRoomId(roomId || '');
    setIsFaultDrawerOpen(true);
  };

  const handleCreateTaskSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskRoomId) return;
    const todayStr = new Date().toISOString().slice(0, 10);
    createTaskMutation.mutate({
      roomId: newTaskRoomId,
      taskType: newTaskType,
      priority: newTaskPriority,
      assignedTo: newTaskAssignee || null,
      notes: newTaskNotes.trim() || undefined,
      scheduledDate: todayStr,
    });
  };

  const stats = useMemo(() => {
    return {
      total: scopedTasks.length,
      unassigned: scopedTasks.filter(
        (t) => t.assignedTo === null && t.status !== 'COMPLETED' && t.status !== 'VERIFIED'
      ).length,
      pending: scopedTasks.filter((t) => t.status === 'PENDING').length,
      inProgress: scopedTasks.filter((t) => t.status === 'IN_PROGRESS').length,
      completed: scopedTasks.filter((t) => t.status === 'COMPLETED' || t.status === 'VERIFIED')
        .length,
    };
  }, [scopedTasks]);

  const busyTaskId =
    (claimMutation.isPending ? claimMutation.variables : null) ||
    (startMutation.isPending ? startMutation.variables : null) ||
    (completeMutation.isPending ? completeMutation.variables : null);

  return (
    <div className="space-y-5 max-w-full overflow-x-hidden">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
              <Sparkles className="w-6 h-6 text-emerald-600 shrink-0" />
              <span>Housekeeping</span>
            </h1>
            <span
              className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full border ${
                connectionState === 'connected'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-amber-50 text-amber-700 border-amber-200'
              }`}
            >
              {connectionState === 'connected' ? (
                <Wifi className="w-3.5 h-3.5" />
              ) : (
                <WifiOff className="w-3.5 h-3.5" />
              )}
              <span>{connectionState === 'connected' ? 'Live' : 'Syncing'}</span>
            </span>
          </div>
          <p className="text-sm text-slate-500 mt-1">
            {isHousekeeper
              ? 'Claim open turnarounds, start cleaning, and mark rooms ready.'
              : 'Monitor room turnarounds by floor and balance staff assignments.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={refreshAll}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition"
            aria-label="Refresh housekeeping tasks"
          >
            <RefreshCw className={`w-4 h-4 ${isFetchingTasks ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          <button
            type="button"
            onClick={() => openFaultForm()}
            className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-rose-300 bg-rose-50 px-4 text-sm font-semibold text-rose-700 hover:bg-rose-100 transition"
          >
            <Wrench className="w-4 h-4 shrink-0" />
            <span>Report fault</span>
          </button>

          {isManagerOrAdmin && (
            <>
              <button
                type="button"
                onClick={() => autoAssignMutation.mutate()}
                disabled={autoAssignMutation.isPending}
                className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 text-sm font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 transition"
              >
                <Wand2 className="w-4 h-4 shrink-0" />
                <span>{autoAssignMutation.isPending ? 'Assigning...' : 'Auto-assign'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setNewTaskRoomId(rooms[0]?.id || '');
                  setIsCreateTaskOpen(true);
                }}
                className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700 transition shadow-sm"
              >
                <Plus className="w-4 h-4 shrink-0" />
                <span>New Task</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════
          HOUSEKEEPER MOBILE-FIRST CARD VIEW (tested cleanly at 375px wide)
         ═══════════════════════════════════════════════════════════════════════ */}
      {isHousekeeper ? (
        <div className="space-y-4">
          {/* Quick Mobile Filter Tabs (>=44px touch targets) */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {HOUSEKEEPER_FILTER_TABS.map((tab) => {
              const active = hkFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setHkFilter(tab.id)}
                  className={`min-h-[44px] px-3 rounded-xl border text-xs font-semibold transition ${
                    active
                      ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {isLoadingTasks ? (
            <div className="space-y-3">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-44 rounded-2xl bg-slate-200/70 animate-pulse" />
              ))}
            </div>
          ) : housekeeperCards.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
              <Sparkles className="w-8 h-8 text-emerald-500 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-900">No housekeeping tasks here</p>
              <p className="text-xs text-slate-500 mt-1">
                New checkout and unassigned cleaning tasks will appear automatically.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {housekeeperCards.map((task) => {
                const isUnassigned = task.assignedTo === null;
                const isMine = task.assignedTo === user?.id;
                const isDone = task.status === 'COMPLETED' || task.status === 'VERIFIED';
                const isBusy = busyTaskId === task.id;
                const roomStatus = task.room?.effectiveStatus || task.room?.status || 'DIRTY';

                return (
                  <article
                    key={task.id}
                    data-testid={`hk-task-card-${task.id}`}
                    className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3 flex flex-col justify-between"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-lg font-bold text-slate-900 leading-tight">
                            Room {task.room?.roomNumber ?? '—'}
                          </div>
                          <div className="text-xs font-medium text-slate-500 mt-0.5 flex items-center gap-1">
                            <Layers className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="truncate">{formatFloorLabel(task.room?.floor)}</span>
                          </div>
                        </div>
                        <StatusPill status={roomStatus} size="sm" />
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center px-2.5 py-1 rounded-full border text-xs font-bold ${
                            PRIORITY_STYLES[task.priority] || PRIORITY_STYLES.NORMAL
                          }`}
                        >
                          {task.priority}
                        </span>
                        <span className="inline-flex items-center px-2.5 py-1 rounded-full border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700">
                          {TASK_TYPE_LABELS[task.taskType] || task.taskType}
                        </span>
                        <StatusPill status={task.status} size="sm" />
                      </div>

                      <div className="text-xs font-medium text-slate-600 flex items-center gap-1.5">
                        <UserCheck className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>{isUnassigned ? 'Unassigned — ready to claim' : 'Assigned to you'}</span>
                      </div>

                      {task.notes && (
                        <p className="text-xs text-slate-600 bg-slate-50 rounded-xl px-3 py-2 border border-slate-100">
                          {task.notes}
                        </p>
                      )}
                    </div>

                    {/* One-tap Action Row (>=44px touch targets) */}
                    <div className="flex flex-col gap-2 pt-1">
                      {!isDone && isUnassigned && (
                        <button
                          type="button"
                          onClick={() => claimMutation.mutate(task.id)}
                          disabled={isBusy}
                          className="min-h-[44px] w-full inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 transition"
                        >
                          <Hand className="w-4 h-4 shrink-0" />
                          <span>{isBusy ? 'Claiming...' : 'Claim'}</span>
                        </button>
                      )}

                      {!isDone && isMine && task.status === 'PENDING' && (
                        <button
                          type="button"
                          onClick={() => startMutation.mutate(task.id)}
                          disabled={isBusy}
                          className="min-h-[44px] w-full inline-flex items-center justify-center gap-2 rounded-xl bg-amber-600 px-4 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-50 transition"
                        >
                          <Play className="w-4 h-4 shrink-0" />
                          <span>{isBusy ? 'Starting...' : 'Start cleaning'}</span>
                        </button>
                      )}

                      {!isDone && isMine && task.status === 'IN_PROGRESS' && (
                        <button
                          type="button"
                          onClick={() => completeMutation.mutate(task.id)}
                          disabled={isBusy}
                          className="min-h-[44px] w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition"
                        >
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                          <span>{isBusy ? 'Saving...' : 'Mark clean'}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => openFaultForm(task.roomId)}
                        className="min-h-[44px] w-full inline-flex items-center justify-center gap-2 rounded-xl border border-rose-300 bg-rose-50 px-4 text-sm font-semibold text-rose-700 hover:bg-rose-100 transition"
                      >
                        <Wrench className="w-4 h-4 shrink-0" />
                        <span>Report fault</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* ═══════════════════════════════════════════════════════════════════════
           MANAGER / SUPERVISOR BOARD VIEW (Grouped by Floor & Status)
           ═══════════════════════════════════════════════════════════════════════ */
        <div className="space-y-5">
          {/* KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">Total Tasks</div>
              <div className="text-2xl font-bold text-slate-900 mt-1">{stats.total}</div>
            </div>
            <div className="rounded-2xl border border-rose-200 bg-rose-50/60 p-4">
              <div className="text-xs font-medium text-rose-700">Unassigned</div>
              <div className="text-2xl font-bold text-rose-800 mt-1">{stats.unassigned}</div>
            </div>
            <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
              <div className="text-xs font-medium text-amber-700">Pending</div>
              <div className="text-2xl font-bold text-amber-800 mt-1">{stats.pending}</div>
            </div>
            <div className="rounded-2xl border border-sky-200 bg-sky-50/60 p-4">
              <div className="text-xs font-medium text-sky-700">In Progress</div>
              <div className="text-2xl font-bold text-sky-800 mt-1">{stats.inProgress}</div>
            </div>
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 col-span-2 sm:col-span-1">
              <div className="text-xs font-medium text-emerald-700">Completed</div>
              <div className="text-2xl font-bold text-emerald-800 mt-1">{stats.completed}</div>
            </div>
          </div>

          {/* Filter Bar */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">
                Filter by Housekeeper
              </label>
              <select
                aria-label="Filter by Housekeeper"
                value={housekeeperFilter}
                onChange={(e) => setHousekeeperFilter(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              >
                <option value="ALL">All Housekeepers</option>
                <option value="UNASSIGNED">Unassigned Only</option>
                {housekeepers.map((hk) => (
                  <option key={hk.id} value={hk.id}>
                    {hk.firstName} {hk.lastName}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">
                Filter by Status
              </label>
              <select
                aria-label="Filter by Status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              >
                <option value="ALL">All Statuses</option>
                <option value="PENDING">Pending</option>
                <option value="IN_PROGRESS">In Progress</option>
                <option value="COMPLETED">Completed</option>
                <option value="VERIFIED">Verified</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">
                Filter by Floor
              </label>
              <select
                aria-label="Filter by Floor"
                value={floorFilter}
                onChange={(e) => setFloorFilter(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              >
                <option value="ALL">All Floors</option>
                {floors
                  .slice()
                  .sort((a, b) => a.floorNumber - b.floorNumber)
                  .map((f) => (
                    <option key={f.id} value={f.id}>
                      Floor {f.floorNumber}
                      {f.name ? ` — ${f.name}` : ''}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          {/* Floor-by-Status Board */}
          {isLoadingTasks ? (
            <div className="space-y-4">
              {[1, 2].map((n) => (
                <div key={n} className="h-56 rounded-2xl bg-slate-200/70 animate-pulse" />
              ))}
            </div>
          ) : floorSections.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
              <Sparkles className="w-8 h-8 text-emerald-500 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-900">No housekeeping tasks match the filters</p>
              <p className="text-xs text-slate-500 mt-1">
                Create a stayover or checkout clean task, or clear the filters above.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {floorSections.map((floor) => (
                <section
                  key={floor.floorId}
                  className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm space-y-4"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
                    <div className="flex items-center gap-2">
                      <Layers className="w-5 h-5 text-emerald-600" />
                      <h2 className="text-base font-bold text-slate-900">
                        {formatFloorLabel({ floorNumber: floor.floorNumber, name: floor.floorName })}
                      </h2>
                    </div>
                    <span className="text-xs font-semibold text-slate-500 bg-slate-100 px-2.5 py-1 rounded-full">
                      {floor.tasks.length} task(s)
                    </span>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    {BOARD_COLUMNS.map((col) => {
                      const colTasks = floor.tasks.filter((t) => col.statuses.includes(t.status));
                      return (
                        <div
                          key={col.key}
                          className={`rounded-xl border border-slate-200 border-t-4 ${col.accent} bg-slate-50/70 p-3 space-y-3`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                              {col.title}
                            </span>
                            <span className="text-xs font-bold text-slate-500">
                              {colTasks.length}
                            </span>
                          </div>

                          {colTasks.length === 0 ? (
                            <p className="text-xs text-slate-400 italic py-4 text-center">
                              No {col.title.toLowerCase()} tasks
                            </p>
                          ) : (
                            <div className="space-y-2.5">
                              {colTasks.map((task) => {
                                const isDone =
                                  task.status === 'COMPLETED' || task.status === 'VERIFIED';
                                const roomStatus =
                                  task.room?.effectiveStatus || task.room?.status || 'DIRTY';

                                return (
                                  <div
                                    key={task.id}
                                    data-testid={`manager-task-card-${task.id}`}
                                    className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm space-y-2.5"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="font-bold text-slate-900 text-sm">
                                        Room {task.room?.roomNumber ?? '—'}
                                      </span>
                                      <StatusPill status={roomStatus} size="sm" />
                                    </div>

                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span
                                        className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[11px] font-bold ${
                                          PRIORITY_STYLES[task.priority] || PRIORITY_STYLES.NORMAL
                                        }`}
                                      >
                                        {task.priority}
                                      </span>
                                      <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-700">
                                        {TASK_TYPE_LABELS[task.taskType] || task.taskType}
                                      </span>
                                    </div>

                                    {isManagerOrAdmin && !isDone && (
                                      <div>
                                        <label className="sr-only">Assign housekeeper</label>
                                        <select
                                          aria-label={`Assign Room ${task.room?.roomNumber ?? ''}`}
                                          value={task.assignedTo || ''}
                                          disabled={assignMutation.isPending}
                                          onChange={(e) =>
                                            assignMutation.mutate({
                                              taskId: task.id,
                                              assignedTo: e.target.value || null,
                                            })
                                          }
                                          className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-800 focus:border-emerald-600 focus:outline-none"
                                        >
                                          <option value="">Unassigned</option>
                                          {housekeepers.map((hk) => (
                                            <option key={hk.id} value={hk.id}>
                                              {hk.firstName} {hk.lastName}
                                            </option>
                                          ))}
                                        </select>
                                      </div>
                                    )}

                                    {!isManagerOrAdmin && (
                                      <div className="text-xs text-slate-500">
                                        Assignee:{' '}
                                        <span className="font-semibold text-slate-700">
                                          {task.assignedUser
                                            ? `${task.assignedUser.firstName} ${task.assignedUser.lastName}`
                                            : 'Unassigned'}
                                        </span>
                                      </div>
                                    )}

                                    {!isDone && (
                                      <div className="flex gap-2">
                                        {task.status === 'PENDING' && (
                                          <button
                                            type="button"
                                            onClick={() => startMutation.mutate(task.id)}
                                            className="min-h-[44px] flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-600 px-3 text-xs font-semibold text-white hover:bg-amber-700 transition"
                                          >
                                            <Play className="w-3.5 h-3.5" />
                                            <span>Start</span>
                                          </button>
                                        )}
                                        {task.status === 'IN_PROGRESS' && (
                                          <button
                                            type="button"
                                            onClick={() => completeMutation.mutate(task.id)}
                                            className="min-h-[44px] flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 transition"
                                          >
                                            <CheckCircle2 className="w-3.5 h-3.5" />
                                            <span>Mark clean</span>
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => openFaultForm(task.roomId)}
                                          className="min-h-[44px] inline-flex items-center justify-center rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-100 transition"
                                          title="Report fault"
                                          aria-label={`Report fault for Room ${task.room?.roomNumber ?? ''}`}
                                        >
                                          <Wrench className="w-3.5 h-3.5" />
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Report Fault Drawer */}
      <ReportFaultDrawer
        isOpen={isFaultDrawerOpen}
        onClose={() => setIsFaultDrawerOpen(false)}
        rooms={rooms}
        initialRoomId={faultRoomId}
        isHousekeeper={isHousekeeper}
      />

      {/* Manager New Housekeeping Task Drawer */}
      {isManagerOrAdmin && (
        <SlideOverDrawer
          isOpen={isCreateTaskOpen}
          onClose={() => setIsCreateTaskOpen(false)}
          title="Create Housekeeping Task"
          description="Schedule a stayover, checkout clean, turndown, or inspection task."
          size="md"
        >
          <form onSubmit={handleCreateTaskSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
                Room
              </label>
              <select
                value={newTaskRoomId}
                onChange={(e) => setNewTaskRoomId(e.target.value)}
                required
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
              >
                <option value="">Select room...</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    Room {r.roomNumber} — {r.status}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
                Task Type
              </label>
              <select
                value={newTaskType}
                onChange={(e) => setNewTaskType(e.target.value as HousekeepingTaskType)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
              >
                <option value="STAYOVER_CLEAN">Stayover Clean</option>
                <option value="CHECKOUT_CLEAN">Checkout Clean</option>
                <option value="TURNDOWN">Turndown</option>
                <option value="INSPECTION">Inspection</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
                Priority
              </label>
              <select
                value={newTaskPriority}
                onChange={(e) => setNewTaskPriority(e.target.value as HousekeepingTaskPriority)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
              >
                <option value="LOW">LOW</option>
                <option value="NORMAL">NORMAL</option>
                <option value="HIGH">HIGH</option>
                <option value="URGENT">URGENT</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
                Assign Housekeeper (Optional)
              </label>
              <select
                value={newTaskAssignee}
                onChange={(e) => setNewTaskAssignee(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
              >
                <option value="">Leave Unassigned</option>
                {housekeepers.map((hk) => (
                  <option key={hk.id} value={hk.id}>
                    {hk.firstName} {hk.lastName}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
                Notes (Optional)
              </label>
              <textarea
                value={newTaskNotes}
                onChange={(e) => setNewTaskNotes(e.target.value)}
                rows={3}
                placeholder="Instructions for housekeeping staff..."
                className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900"
              />
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsCreateTaskOpen(false)}
                className="min-h-[44px] flex-1 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!newTaskRoomId || createTaskMutation.isPending}
                className="min-h-[44px] flex-1 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {createTaskMutation.isPending ? 'Creating...' : 'Create Task'}
              </button>
            </div>
          </form>
        </SlideOverDrawer>
      )}
    </div>
  );
}
