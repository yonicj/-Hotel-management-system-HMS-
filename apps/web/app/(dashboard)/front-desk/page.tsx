'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BedDouble,
  CalendarCheck,
  CalendarClock,
  CheckCircle2,
  DoorOpen,
  Layers,
  LogIn,
  LogOut,
  RefreshCw,
  Search,
  Sparkles,
  UserPlus,
  Users,
  Wifi,
  WifiOff,
  Wrench,
} from 'lucide-react';
import { Column, DataTable, StatusPill } from '@ehms/ui';
import { ActionButton as Button } from '@/features/front-desk/components/ActionButton';
import { api } from '@/lib/api-client';
import { useRoomStatusSocket } from '@/hooks/use-room-status-socket';
import { CheckInDrawer } from '@/features/front-desk/components/CheckInDrawer';
import { WalkInDrawer } from '@/features/front-desk/components/WalkInDrawer';
import { RoomStayDrawer } from '@/features/front-desk/components/RoomStayDrawer';
import type {
  FloorRoomRackGroup,
  FrontDeskArrivalItem,
  FrontDeskDepartureItem,
  FrontDeskInHouseItem,
  FrontDeskPaginatedResponse,
  FrontDeskSummary,
  RoomDrawerSelection,
  RoomRackRoomItem,
} from '@/features/front-desk/types';
import { formatDisplayDate, formatETB } from '@/features/front-desk/utils';

type FrontDeskTab = 'arrivals' | 'departures' | 'in-house' | 'room-rack';

const RACK_STATUS_FILTERS = [
  'ALL',
  'AVAILABLE',
  'RESERVED',
  'OCCUPIED',
  'CLEANING',
  'DIRTY',
  'MAINTENANCE',
  'OUT_OF_SERVICE',
] as const;

export default function FrontDeskPage() {
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<FrontDeskTab>('arrivals');
  const [arrivalsDate, setArrivalsDate] = useState<string>('');
  const [departuresDate, setDeparturesDate] = useState<string>('');
  const [arrivalsPage, setArrivalsPage] = useState(1);
  const [departuresPage, setDeparturesPage] = useState(1);
  const [inHousePage, setInHousePage] = useState(1);

  const [arrivalsSearch, setArrivalsSearch] = useState('');
  const [departuresSearch, setDeparturesSearch] = useState('');
  const [inHouseSearch, setInHouseSearch] = useState('');

  const [rackFloorFilter, setRackFloorFilter] = useState<string>('ALL');
  const [rackStatusFilter, setRackStatusFilter] = useState<string>('ALL');
  const [rackSearch, setRackSearch] = useState('');

  // Drawers
  const [isWalkInOpen, setIsWalkInOpen] = useState(false);
  const [walkInInitialRoom, setWalkInInitialRoom] = useState<{
    id: string;
    roomTypeId: string;
    roomNumber: string;
  } | null>(null);
  const [checkInTarget, setCheckInTarget] = useState<{
    arrival: FrontDeskArrivalItem | null;
    reservationId: string | null;
  }>({ arrival: null, reservationId: null });
  const [roomDrawerSelection, setRoomDrawerSelection] = useState<RoomDrawerSelection | null>(null);

  // Authenticated Socket.IO listener for live Room Rack & cache updates
  const { connectionState } = useRoomStatusSocket({
    onRoomStatusChanged: (payload) => {
      if (roomDrawerSelection && roomDrawerSelection.roomId === payload.roomId) {
        queryClient.invalidateQueries({ queryKey: ['front-desk', 'stay-detail'] });
        queryClient.invalidateQueries({ queryKey: ['front-desk', 'stay-folios'] });
      }
    },
  });

  // 1. Summary KPIs
  const { data: summary, isLoading: isLoadingSummary } = useQuery<FrontDeskSummary>({
    queryKey: ['front-desk', 'summary'],
    queryFn: () => api.frontDesk.getSummary(),
  });

  const hotelToday = summary?.date || new Date().toISOString().slice(0, 10);

  // 2. Arrivals
  const {
    data: arrivalsRes,
    isLoading: isLoadingArrivals,
    isFetching: isFetchingArrivals,
  } = useQuery<FrontDeskPaginatedResponse<FrontDeskArrivalItem>>({
    queryKey: ['front-desk', 'arrivals', arrivalsDate || 'today', arrivalsPage],
    queryFn: () =>
      api.frontDesk.getArrivals({
        date: arrivalsDate || undefined,
        page: arrivalsPage,
        limit: 20,
      }),
  });

  // 3. Departures
  const {
    data: departuresRes,
    isLoading: isLoadingDepartures,
    isFetching: isFetchingDepartures,
  } = useQuery<FrontDeskPaginatedResponse<FrontDeskDepartureItem>>({
    queryKey: ['front-desk', 'departures', departuresDate || 'today', departuresPage],
    queryFn: () =>
      api.frontDesk.getDepartures({
        date: departuresDate || undefined,
        page: departuresPage,
        limit: 20,
      }),
  });

  // 4. In-House
  const {
    data: inHouseRes,
    isLoading: isLoadingInHouse,
    isFetching: isFetchingInHouse,
  } = useQuery<FrontDeskPaginatedResponse<FrontDeskInHouseItem>>({
    queryKey: ['front-desk', 'in-house', inHousePage],
    queryFn: () => api.frontDesk.getInHouse({ page: inHousePage, limit: 20 }),
  });

  // 5. Room Rack
  const {
    data: roomRackFloors = [],
    isLoading: isLoadingRack,
    isFetching: isFetchingRack,
  } = useQuery<FloorRoomRackGroup[]>({
    queryKey: ['front-desk', 'room-rack'],
    queryFn: () => api.frontDesk.getRoomRack(),
  });

  // Deep-link support (?tab=room-rack&roomId=...) from /maintenance occupied alerts
  const appliedDeepLinkRef = useRef(false);
  useEffect(() => {
    if (appliedDeepLinkRef.current || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get('tab') as FrontDeskTab | null;
    const roomIdParam = params.get('roomId');

    if (
      tabParam &&
      (tabParam === 'arrivals' ||
        tabParam === 'departures' ||
        tabParam === 'in-house' ||
        tabParam === 'room-rack')
    ) {
      setActiveTab(tabParam);
    }

    if (roomIdParam && roomRackFloors.length > 0) {
      const targetRoom = roomRackFloors
        .flatMap((f) => f.rooms)
        .find((r) => r.id === roomIdParam);
      if (targetRoom) {
        appliedDeepLinkRef.current = true;
        setActiveTab('room-rack');
        setRoomDrawerSelection({
          roomId: targetRoom.id,
          roomNumber: targetRoom.roomNumber,
          reservationId: targetRoom.currentReservationId,
          initialTab: targetRoom.status === 'OCCUPIED' ? 'move' : 'folio',
          rackRoom: targetRoom,
        });
      }
    } else if (tabParam) {
      appliedDeepLinkRef.current = true;
    }
  }, [roomRackFloors]);

  const arrivals = useMemo(() => {
    const items = arrivalsRes?.data || [];
    const q = arrivalsSearch.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (a) =>
        a.confirmationNumber.toLowerCase().includes(q) ||
        (a.guestName || '').toLowerCase().includes(q) ||
        (a.guestPhone || '').toLowerCase().includes(q) ||
        (a.room?.roomNumber || '').toLowerCase().includes(q)
    );
  }, [arrivalsRes, arrivalsSearch]);

  const departures = useMemo(() => {
    const items = departuresRes?.data || [];
    const q = departuresSearch.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (d) =>
        d.confirmationNumber.toLowerCase().includes(q) ||
        (d.guestName || '').toLowerCase().includes(q) ||
        (d.guestPhone || '').toLowerCase().includes(q) ||
        (d.room?.roomNumber || '').toLowerCase().includes(q)
    );
  }, [departuresRes, departuresSearch]);

  const inHouseItems = useMemo(() => {
    const items = inHouseRes?.data || [];
    const q = inHouseSearch.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (s) =>
        s.confirmationNumber.toLowerCase().includes(q) ||
        (s.guestName || '').toLowerCase().includes(q) ||
        (s.guestPhone || '').toLowerCase().includes(q) ||
        (s.room?.roomNumber || '').toLowerCase().includes(q)
    );
  }, [inHouseRes, inHouseSearch]);

  const filteredRackFloors = useMemo(() => {
    const q = rackSearch.trim().toLowerCase();
    return roomRackFloors
      .filter((floor) => rackFloorFilter === 'ALL' || floor.floorId === rackFloorFilter)
      .map((floor) => ({
        ...floor,
        rooms: floor.rooms.filter((room) => {
          const matchesStatus =
            rackStatusFilter === 'ALL' || room.effectiveStatus === rackStatusFilter;
          const matchesSearch =
            !q ||
            room.roomNumber.toLowerCase().includes(q) ||
            room.roomType.name.toLowerCase().includes(q) ||
            (room.currentGuest?.fullName || '').toLowerCase().includes(q);
          return matchesStatus && matchesSearch;
        }),
      }))
      .filter((floor) => floor.rooms.length > 0);
  }, [roomRackFloors, rackFloorFilter, rackStatusFilter, rackSearch]);

  const totalRackRooms = useMemo(
    () => roomRackFloors.reduce((acc, f) => acc + f.rooms.length, 0),
    [roomRackFloors]
  );

  const handleRefreshAll = () => {
    queryClient.invalidateQueries({ queryKey: ['front-desk'] });
  };

  // Columns
  const arrivalsColumns: Column<FrontDeskArrivalItem>[] = [
    {
      key: 'confirmation',
      header: 'Confirmation',
      render: (row) => (
        <div>
          <div className="font-mono text-xs font-bold text-slate-900">
            {row.confirmationNumber}
          </div>
          <div className="mt-1">
            <StatusPill status={row.status} size="sm" />
          </div>
        </div>
      ),
    },
    {
      key: 'guest',
      header: 'Guest',
      render: (row) => (
        <div>
          <div className="font-semibold text-slate-900">{row.guestName || 'Guest'}</div>
          <div className="text-xs text-slate-500">{row.guestPhone || '—'}</div>
        </div>
      ),
    },
    {
      key: 'room',
      header: 'Room / Type',
      render: (row) => (
        <div>
          <div className="font-medium text-slate-800">
            {row.room ? `Room ${row.room.roomNumber}` : 'Unassigned'}
          </div>
          <div className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5">
            <span>{row.roomType?.name || '—'}</span>
            {row.room && <StatusPill status={row.room.effectiveStatus || row.room.status} size="sm" />}
          </div>
        </div>
      ),
    },
    {
      key: 'dates',
      header: 'Stay',
      render: (row) => (
        <div className="text-xs">
          <div className="font-medium text-slate-800">
            {formatDisplayDate(row.checkInDate)} → {formatDisplayDate(row.checkOutDate)}
          </div>
          <div className="text-slate-500">
            {row.nights} night{row.nights === 1 ? '' : 's'}
          </div>
        </div>
      ),
    },
    {
      key: 'financials',
      header: 'Deposit / Balance',
      render: (row) => (
        <div className="text-xs">
          <div className="font-semibold text-slate-900">{formatETB(row.balance)}</div>
          <div className="text-emerald-700">Paid: {formatETB(row.depositPaid)}</div>
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Action',
      render: (row) => (
        <Button
          size="sm"
          variant="primary"
          onClick={(e) => {
            e.stopPropagation();
            setCheckInTarget({ arrival: row, reservationId: row.id });
          }}
        >
          <LogIn className="w-3.5 h-3.5 mr-1" />
          Check In
        </Button>
      ),
    },
  ];

  const departuresColumns: Column<FrontDeskDepartureItem>[] = [
    {
      key: 'room',
      header: 'Room',
      render: (row) => (
        <div>
          <div className="font-bold text-slate-900">
            {row.room ? `Room ${row.room.roomNumber}` : 'Unassigned'}
          </div>
          <div className="text-xs text-slate-500">{row.roomType?.name || '—'}</div>
        </div>
      ),
    },
    {
      key: 'guest',
      header: 'Guest',
      render: (row) => (
        <div>
          <div className="font-semibold text-slate-900">{row.guestName || 'Guest'}</div>
          <div className="text-xs text-slate-500">
            <span className="font-mono">{row.confirmationNumber}</span>
            {row.guestPhone ? ` · ${row.guestPhone}` : ''}
          </div>
        </div>
      ),
    },
    {
      key: 'stay',
      header: 'Stay Dates',
      render: (row) => (
        <div className="text-xs">
          <div className="font-medium text-slate-800">
            {formatDisplayDate(row.checkInDate)} → {formatDisplayDate(row.departureDate)}
          </div>
          <div className="text-slate-500">
            {row.nights} night{row.nights === 1 ? '' : 's'}
          </div>
        </div>
      ),
    },
    {
      key: 'balance',
      header: 'Open Folios Balance',
      render: (row) => {
        const bal = Number(row.balance || 0);
        return (
          <div className="text-xs">
            <div
              className={`font-bold ${
                Math.abs(bal) > 0.001 ? 'text-rose-700' : 'text-emerald-700'
              }`}
            >
              {formatETB(bal)}
            </div>
            <div className="text-slate-500">
              {row.openFoliosCount} open folio{row.openFoliosCount === 1 ? '' : 's'} · Charges{' '}
              {formatETB(row.totalCharges)}
            </div>
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: 'Action',
      render: (row) => (
        <Button
          size="sm"
          variant={Math.abs(Number(row.balance || 0)) > 0.001 ? 'secondary' : 'primary'}
          onClick={(e) => {
            e.stopPropagation();
            setRoomDrawerSelection({
              roomId: row.room?.id,
              roomNumber: row.room?.roomNumber,
              reservationId: row.id,
              initialTab: 'checkout',
            });
          }}
        >
          <LogOut className="w-3.5 h-3.5 mr-1" />
          Check Out
        </Button>
      ),
    },
  ];

  const inHouseColumns: Column<FrontDeskInHouseItem>[] = [
    {
      key: 'room',
      header: 'Room',
      render: (row) => (
        <div>
          <div className="font-bold text-slate-900 flex items-center gap-1.5">
            <span>{row.room ? `Room ${row.room.roomNumber}` : 'Unassigned'}</span>
            {row.hasOpenMaintenance && (
              <span
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-semibold"
                title="Open Maintenance Report"
              >
                <Wrench className="w-3 h-3" /> Maint
              </span>
            )}
          </div>
          <div className="text-xs text-slate-500">{row.roomType?.name || '—'}</div>
        </div>
      ),
    },
    {
      key: 'guest',
      header: 'Guest',
      render: (row) => (
        <div>
          <div className="font-semibold text-slate-900">{row.guestName || 'Guest'}</div>
          <div className="text-xs text-slate-500">
            <span className="font-mono">{row.confirmationNumber}</span>
            {row.guestPhone ? ` · ${row.guestPhone}` : ''}
          </div>
        </div>
      ),
    },
    {
      key: 'departure',
      header: 'Departure',
      render: (row) => (
        <div className="text-xs">
          <div className="font-medium text-slate-800">{formatDisplayDate(row.departureDate)}</div>
          <div className="text-slate-500">
            In: {formatDisplayDate(row.checkInDate)} ({row.nights}n)
          </div>
        </div>
      ),
    },
    {
      key: 'balance',
      header: 'Folio Balance',
      render: (row) => {
        const bal = Number(row.balance || 0);
        return (
          <div className="text-xs">
            <div
              className={`font-bold ${
                Math.abs(bal) > 0.001 ? 'text-rose-700' : 'text-emerald-700'
              }`}
            >
              {formatETB(bal)}
            </div>
            <div className="text-slate-500">
              {row.openFoliosCount} open folio{row.openFoliosCount === 1 ? '' : 's'}
            </div>
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: 'Action',
      render: (row) => (
        <Button
          size="sm"
          variant="outline"
          onClick={(e) => {
            e.stopPropagation();
            setRoomDrawerSelection({
              roomId: row.room?.id,
              roomNumber: row.room?.roomNumber,
              reservationId: row.id,
              initialTab: 'folio',
            });
          }}
        >
          Manage Stay
        </Button>
      ),
    },
  ];

  const isAnyRefreshing =
    isFetchingArrivals || isFetchingDepartures || isFetchingInHouse || isFetchingRack;

  const openRoomFromRack = (room: RoomRackRoomItem) => {
    setRoomDrawerSelection({
      roomId: room.id,
      roomNumber: room.roomNumber,
      reservationId: room.currentReservationId ?? room.currentStay?.reservationId ?? null,
      rackRoom: room,
      initialTab: 'folio',
    });
  };

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Front Desk Operations
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Check-ins, walk-ins, live room rack, in-house stay changes, and settlement for{' '}
            <span className="font-semibold text-slate-800">{formatDisplayDate(hotelToday)}</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Live Socket Indicator */}
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border ${
              connectionState === 'connected'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : connectionState === 'reconnecting' || connectionState === 'connecting'
                ? 'bg-amber-50 text-amber-700 border-amber-200'
                : 'bg-slate-100 text-slate-600 border-slate-200'
            }`}
          >
            {connectionState === 'connected' ? (
              <>
                <Wifi className="w-3.5 h-3.5" />
                Live Room Sync
              </>
            ) : connectionState === 'reconnecting' || connectionState === 'connecting' ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                {connectionState === 'reconnecting' ? 'Reconnecting...' : 'Connecting...'}
              </>
            ) : (
              <>
                <WifiOff className="w-3.5 h-3.5" />
                Offline Sync
              </>
            )}
          </span>

          <Button variant="outline" size="sm" onClick={handleRefreshAll}>
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${isAnyRefreshing ? 'animate-spin' : ''}`} />
            Refresh
          </Button>

          <Button
            variant="primary"
            onClick={() => {
              setWalkInInitialRoom(null);
              setIsWalkInOpen(true);
            }}
          >
            <UserPlus className="w-4 h-4 mr-1.5" />
            Walk-In Check-In
          </Button>
        </div>
      </div>

      {/* Summary KPI Strip — Fixed minimum height prevents layout jump */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {isLoadingSummary ? (
          Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={`kpi-skel-${idx}`}
              className="h-[108px] bg-white p-5 rounded-2xl border border-slate-200 shadow-sm animate-pulse space-y-3"
            >
              <div className="h-3 bg-slate-200 rounded w-1/2" />
              <div className="h-7 bg-slate-200 rounded w-1/3" />
              <div className="h-3 bg-slate-100 rounded w-2/3" />
            </div>
          ))
        ) : (
          <>
            <div className="min-h-[108px] bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Arrivals Today
                </span>
                <div className="p-2 bg-blue-50 text-blue-600 rounded-xl">
                  <CalendarCheck className="w-4 h-4" />
                </div>
              </div>
              <div>
                <div className="text-2xl font-black text-slate-900">{summary?.arrivals ?? 0}</div>
                <p className="text-xs text-slate-500 mt-0.5">Pending & confirmed arrivals</p>
              </div>
            </div>

            <div className="min-h-[108px] bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Departures Today
                </span>
                <div className="p-2 bg-amber-50 text-amber-600 rounded-xl">
                  <CalendarClock className="w-4 h-4" />
                </div>
              </div>
              <div>
                <div className="text-2xl font-black text-slate-900">{summary?.departures ?? 0}</div>
                <p className="text-xs text-slate-500 mt-0.5">Checked-in guests due out</p>
              </div>
            </div>

            <div className="min-h-[108px] bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  In-House Stays
                </span>
                <div className="p-2 bg-indigo-50 text-indigo-600 rounded-xl">
                  <Users className="w-4 h-4" />
                </div>
              </div>
              <div>
                <div className="text-2xl font-black text-slate-900">{summary?.inHouse ?? 0}</div>
                <p className="text-xs text-slate-500 mt-0.5">Active occupied reservations</p>
              </div>
            </div>

            <div className="min-h-[108px] bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Ready / To Clean
                </span>
                <div className="p-2 bg-emerald-50 text-emerald-600 rounded-xl">
                  <DoorOpen className="w-4 h-4" />
                </div>
              </div>
              <div>
                <div className="text-2xl font-black text-slate-900">
                  {summary?.roomsByEffectiveStatus?.AVAILABLE ?? 0}{' '}
                  <span className="text-sm font-semibold text-amber-700">
                    / {summary?.roomsToClean ?? 0} dirty
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  {summary?.oldestUnauditedNightDate
                    ? `Unaudited night: ${formatDisplayDate(summary.oldestUnauditedNightDate)}`
                    : 'All past nights audited'}
                </p>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Primary Front-Desk Tab Bar — non-wrapping single row with border-b shape + aria-selected */}
      <div
        role="tablist"
        aria-label="Front desk workspaces"
        className="flex overflow-x-auto border-b border-slate-200 bg-white rounded-t-xl px-2"
      >
        {(
          [
            { id: 'arrivals', label: 'Arrivals', count: summary?.arrivals ?? arrivalsRes?.pagination?.total },
            { id: 'departures', label: 'Departures', count: summary?.departures ?? departuresRes?.pagination?.total },
            { id: 'in-house', label: 'In-house', count: summary?.inHouse ?? inHouseRes?.pagination?.total },
            { id: 'room-rack', label: 'Room rack', count: totalRackRooms },
          ] as const
        ).map((tab) => {
          const isSelected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`front-desk-tab-${tab.id}`}
              aria-selected={isSelected}
              onClick={() => setActiveTab(tab.id)}
              className={`relative shrink-0 h-12 px-5 text-sm font-semibold flex items-center gap-2 transition-colors ${
                isSelected ? 'text-emerald-700' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span
                  className={`px-2 py-0.5 rounded-full text-xs ${
                    isSelected
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {tab.count}
                </span>
              )}
              {isSelected && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 border-b-[3px] border-emerald-600"
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Panel 1: Arrivals */}
      <div
        role="tabpanel"
        aria-labelledby="front-desk-tab-arrivals"
        hidden={activeTab !== 'arrivals'}
      >
        {activeTab === 'arrivals' && (
          <DataTable
            columns={arrivalsColumns}
            data={arrivals}
            isLoading={isLoadingArrivals}
            searchable
            searchQuery={arrivalsSearch}
            onSearchChange={setArrivalsSearch}
            searchPlaceholder="Search confirmation #, guest name, phone, or room..."
            rowKey={(r) => r.id}
            onRowClick={(row) => setCheckInTarget({ arrival: row, reservationId: row.id })}
            actions={
              <div className="flex items-center gap-2">
                <label className="text-xs font-medium text-slate-500">Arrival Date:</label>
                <input
                  type="date"
                  value={arrivalsDate || hotelToday}
                  onChange={(e) => {
                    setArrivalsDate(e.target.value);
                    setArrivalsPage(1);
                  }}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg"
                />
              </div>
            }
            pagination={
              arrivalsRes?.pagination
                ? {
                    currentPage: arrivalsRes.pagination.page,
                    totalPages: arrivalsRes.pagination.totalPages,
                    totalItems: arrivalsRes.pagination.total,
                    onPageChange: setArrivalsPage,
                  }
                : undefined
            }
            emptyState={
              <div className="flex flex-col items-center justify-center py-4 space-y-2">
                <CalendarCheck className="w-8 h-8 text-slate-300" />
                <p className="font-semibold text-slate-700">No arrivals found for this date</p>
                <p className="text-xs text-slate-500 max-w-md">
                  Select a different arrival date above, or register an immediate Walk-In guest
                  check-in.
                </p>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    setWalkInInitialRoom(null);
                    setIsWalkInOpen(true);
                  }}
                >
                  <UserPlus className="w-3.5 h-3.5 mr-1.5" />
                  New Walk-In Check-In
                </Button>
              </div>
            }
          />
        )}
      </div>

      {/* Panel 2: Departures */}
      <div
        role="tabpanel"
        aria-labelledby="front-desk-tab-departures"
        hidden={activeTab !== 'departures'}
      >
        {activeTab === 'departures' && (
          <DataTable
            columns={departuresColumns}
            data={departures}
            isLoading={isLoadingDepartures}
            searchable
            searchQuery={departuresSearch}
            onSearchChange={setDeparturesSearch}
            searchPlaceholder="Search confirmation #, guest, or room..."
            rowKey={(r) => r.id}
            onRowClick={(row) =>
              setRoomDrawerSelection({
                roomId: row.room?.id,
                roomNumber: row.room?.roomNumber,
                reservationId: row.id,
                initialTab: 'checkout',
              })
            }
            actions={
              <div className="flex items-center gap-2">
                <label className="text-xs font-medium text-slate-500">Departure Date:</label>
                <input
                  type="date"
                  value={departuresDate || hotelToday}
                  onChange={(e) => {
                    setDeparturesDate(e.target.value);
                    setDeparturesPage(1);
                  }}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg"
                />
              </div>
            }
            pagination={
              departuresRes?.pagination
                ? {
                    currentPage: departuresRes.pagination.page,
                    totalPages: departuresRes.pagination.totalPages,
                    totalItems: departuresRes.pagination.total,
                    onPageChange: setDeparturesPage,
                  }
                : undefined
            }
            emptyState={
              <div className="flex flex-col items-center justify-center py-4 space-y-2">
                <CalendarClock className="w-8 h-8 text-slate-300" />
                <p className="font-semibold text-slate-700">No departures scheduled for this date</p>
                <p className="text-xs text-slate-500 max-w-md">
                  Switch the departure date filter above, or open the In-house tab to view active
                  stays and process an early check-out.
                </p>
                <Button size="sm" variant="outline" onClick={() => setActiveTab('in-house')}>
                  View In-House Stays
                </Button>
              </div>
            }
          />
        )}
      </div>

      {/* Panel 3: In-House */}
      <div
        role="tabpanel"
        aria-labelledby="front-desk-tab-in-house"
        hidden={activeTab !== 'in-house'}
      >
        {activeTab === 'in-house' && (
          <DataTable
            columns={inHouseColumns}
            data={inHouseItems}
            isLoading={isLoadingInHouse}
            searchable
            searchQuery={inHouseSearch}
            onSearchChange={setInHouseSearch}
            searchPlaceholder="Search room #, confirmation #, or guest..."
            rowKey={(r) => r.id}
            onRowClick={(row) =>
              setRoomDrawerSelection({
                roomId: row.room?.id,
                roomNumber: row.room?.roomNumber,
                reservationId: row.id,
                initialTab: 'folio',
              })
            }
            pagination={
              inHouseRes?.pagination
                ? {
                    currentPage: inHouseRes.pagination.page,
                    totalPages: inHouseRes.pagination.totalPages,
                    totalItems: inHouseRes.pagination.total,
                    onPageChange: setInHousePage,
                  }
                : undefined
            }
            emptyState={
              <div className="flex flex-col items-center justify-center py-4 space-y-2">
                <Users className="w-8 h-8 text-slate-300" />
                <p className="font-semibold text-slate-700">No guests currently in-house</p>
                <p className="text-xs text-slate-500 max-w-md">
                  Check in an arriving guest from the Arrivals tab or register a Walk-In check-in.
                </p>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="outline" onClick={() => setActiveTab('arrivals')}>
                    Go to Arrivals
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      setWalkInInitialRoom(null);
                      setIsWalkInOpen(true);
                    }}
                  >
                    Walk-In Check-In
                  </Button>
                </div>
              </div>
            }
          />
        )}
      </div>

      {/* Panel 4: Room Rack */}
      <div
        role="tabpanel"
        aria-labelledby="front-desk-tab-room-rack"
        hidden={activeTab !== 'room-rack'}
      >
        {activeTab === 'room-rack' && (
          <div className="space-y-5">
            {/* Rack Controls */}
            <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative w-64">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={rackSearch}
                    onChange={(e) => setRackSearch(e.target.value)}
                    placeholder="Filter room #, type, or guest..."
                    className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                  />
                </div>

                <select
                  value={rackFloorFilter}
                  onChange={(e) => setRackFloorFilter(e.target.value)}
                  className="px-3 py-1.5 text-sm bg-white border border-slate-200 rounded-lg"
                  aria-label="Filter by floor"
                >
                  <option value="ALL">All Floors</option>
                  {roomRackFloors.map((f) => (
                    <option key={f.floorId} value={f.floorId}>
                      Floor {f.floorNumber}
                      {f.floorName ? ` — ${f.floorName}` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {RACK_STATUS_FILTERS.map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setRackStatusFilter(st)}
                    className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition ${
                      rackStatusFilter === st
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {st === 'ALL' ? 'All Statuses' : st.replace(/_/g, ' ')}
                  </button>
                ))}
              </div>
            </div>

            {/* Loading Skeletons (fixed tile height -> no layout jump) */}
            {isLoadingRack ? (
              <div className="space-y-6">
                {[1, 2].map((f) => (
                  <div
                    key={`rack-skel-floor-${f}`}
                    className="bg-white p-5 rounded-2xl border border-slate-200 space-y-4 animate-pulse"
                  >
                    <div className="h-5 w-44 bg-slate-200 rounded" />
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      {Array.from({ length: 4 }).map((_, i) => (
                        <div
                          key={`rack-skel-room-${f}-${i}`}
                          className="min-h-[164px] rounded-xl bg-slate-100 border border-slate-200"
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : filteredRackFloors.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-2.5">
                <BedDouble className="w-8 h-8 text-slate-300 mx-auto" />
                <p className="font-semibold text-slate-700">
                  No rooms match your current floor or status filter
                </p>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Reset the filters below to inspect all rooms on the property, or add rooms in
                  Rooms & Status.
                </p>
                {(rackFloorFilter !== 'ALL' || rackStatusFilter !== 'ALL' || rackSearch) && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setRackFloorFilter('ALL');
                      setRackStatusFilter('ALL');
                      setRackSearch('');
                    }}
                  >
                    Clear Room Rack Filters
                  </Button>
                )}
              </div>
            ) : (
              <div className="space-y-6">
                {filteredRackFloors.map((floor) => {
                  const availOnFloor = floor.rooms.filter(
                    (r) => r.effectiveStatus === 'AVAILABLE'
                  ).length;

                  return (
                    <section
                      key={floor.floorId}
                      className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4"
                    >
                      <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                          <Layers className="w-4 h-4 text-emerald-600" />
                          <h2 className="text-sm font-bold text-slate-900">
                            Floor {floor.floorNumber}
                            {floor.floorName ? ` — ${floor.floorName}` : ''}
                          </h2>
                        </div>
                        <div className="text-xs text-slate-500">
                          <span className="font-semibold text-emerald-700">{availOnFloor}</span> /{' '}
                          {floor.rooms.length} available
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                        {floor.rooms.map((room) => (
                          <button
                            key={room.id}
                            type="button"
                            onClick={() => openRoomFromRack(room)}
                            className="min-h-[164px] text-left rounded-xl border border-slate-200 bg-slate-50/40 hover:bg-white hover:border-emerald-300 hover:shadow-md p-4 transition flex flex-col justify-between gap-2.5"
                          >
                            <div className="space-y-2 w-full">
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <div className="text-base font-black text-slate-900">
                                    Room {room.roomNumber}
                                  </div>
                                  <div className="text-xs text-slate-500">
                                    {room.roomType.name} · {formatETB(room.roomType.baseRate)}
                                  </div>
                                </div>
                                <StatusPill status={room.effectiveStatus} size="sm" />
                              </div>

                              {/* Occupied guest + departure date OR next arrival */}
                              {room.currentGuest ? (
                                <div className="rounded-lg bg-indigo-50/70 border border-indigo-100 px-2.5 py-2 text-xs">
                                  <div className="font-semibold text-indigo-950 truncate">
                                    {room.currentGuest.fullName}
                                  </div>
                                  <div className="text-indigo-700 text-[11px] mt-0.5">
                                    Dep: {formatDisplayDate(room.departureDate)}
                                  </div>
                                </div>
                              ) : room.nextArrival ? (
                                <div className="rounded-lg bg-blue-50/70 border border-blue-100 px-2.5 py-2 text-xs">
                                  <div className="font-semibold text-blue-950 truncate">
                                    Next: {room.nextArrival.guestName || room.nextArrival.confirmationNumber}
                                  </div>
                                  <div className="text-blue-700 text-[11px] mt-0.5">
                                    Arr: {formatDisplayDate(room.nextArrival.arrivalDate)}
                                  </div>
                                </div>
                              ) : (
                                <div className="text-xs text-slate-400 italic py-1">
                                  No active stay or arrival today
                                </div>
                              )}
                            </div>

                            {/* Maintenance flag & cleaning status badges */}
                            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-100 w-full">
                              {room.hasOpenMaintenance && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 text-[11px] font-semibold">
                                  <Wrench className="w-3 h-3" />
                                  Maintenance Open
                                </span>
                              )}
                              {room.openHousekeepingTaskStatus && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 text-[11px] font-semibold">
                                  <Sparkles className="w-3 h-3" />
                                  Clean: {room.openHousekeepingTaskStatus}
                                </span>
                              )}
                              {!room.hasOpenMaintenance && !room.openHousekeepingTaskStatus && (
                                <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 font-medium">
                                  <CheckCircle2 className="w-3 h-3" />
                                  {room.status !== room.effectiveStatus
                                    ? `Stored: ${room.status}`
                                    : 'No open flags'}
                                </span>
                              )}
                            </div>
                          </button>
                        ))}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Drawers */}
      <WalkInDrawer
        isOpen={isWalkInOpen}
        hotelToday={hotelToday}
        initialRoom={walkInInitialRoom}
        onClose={() => {
          setIsWalkInOpen(false);
          setWalkInInitialRoom(null);
        }}
      />

      <CheckInDrawer
        arrival={checkInTarget.arrival}
        reservationId={checkInTarget.reservationId}
        hotelToday={hotelToday}
        onClose={() => setCheckInTarget({ arrival: null, reservationId: null })}
      />

      <RoomStayDrawer
        selection={roomDrawerSelection}
        hotelToday={hotelToday}
        onClose={() => setRoomDrawerSelection(null)}
        onOpenCheckIn={(resId) => setCheckInTarget({ arrival: null, reservationId: resId })}
        onStartWalkIn={(room) => {
          setWalkInInitialRoom(room);
          setIsWalkInOpen(true);
        }}
      />
    </div>
  );
}
