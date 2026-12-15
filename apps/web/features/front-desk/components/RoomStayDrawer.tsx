'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowRightLeft,
  BedDouble,
  CalendarPlus,
  CheckCircle2,
  CreditCard,
  LogOut,
  PlusCircle,
  Receipt,
  RotateCcw,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { ConfirmDialog, SlideOverDrawer, StatusPill, useToast } from '@ehms/ui';
import { ActionButton as Button } from './ActionButton';
import type {
  ChargeType,
  FolioDetail,
  PaymentMethod,
  RoomItem,
  ServiceItem,
} from '@ehms/api-client';
import { api, isApiClientError } from '@/lib/api-client';
import { groupFolioCharges } from '@/features/billing/utils';
import { useAuthStore } from '@/stores/auth.store';
import type {
  RoomDrawerSelection,
  RoomDrawerTab,
  RoomRackRoomItem,
} from '@/features/front-desk/types';
import {
  addDaysToDateStr,
  calculateNightsBetween,
  formatDisplayDate,
  formatETB,
  formatFrontDeskError,
  isManagerOrAdminRole,
} from '@/features/front-desk/utils';

interface RoomStayDrawerProps {
  selection: RoomDrawerSelection | null;
  hotelToday: string;
  onClose: () => void;
  onOpenCheckIn: (reservationId: string) => void;
  onStartWalkIn: (room: { id: string; roomTypeId: string; roomNumber: string }) => void;
}

const REFERENCE_METHODS = new Set(['TELEBIRR', 'CBE_BIRR', 'BANK_TRANSFER']);

const CHARGE_TYPES: { value: ChargeType; label: string }[] = [
  { value: 'FNB', label: 'Food & Beverage' },
  { value: 'MINIBAR', label: 'Minibar' },
  { value: 'LAUNDRY', label: 'Laundry' },
  { value: 'SERVICE_CHARGE', label: 'Service Charge' },
  { value: 'TAX', label: 'Tax Adjustment' },
  { value: 'MISC', label: 'Miscellaneous' },
];

const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: 'CASH', label: 'Cash (ETB)' },
  { value: 'TELEBIRR', label: 'Telebirr' },
  { value: 'CBE_BIRR', label: 'CBE Birr' },
  { value: 'BANK_TRANSFER', label: 'Bank Transfer' },
  { value: 'CREDIT_CARD', label: 'Credit Card' },
  { value: 'DEBIT_CARD', label: 'Debit Card' },
  { value: 'VOUCHER', label: 'Voucher' },
];

export const RoomStayDrawer: React.FC<RoomStayDrawerProps> = ({
  selection,
  hotelToday,
  onClose,
  onOpenCheckIn,
  onStartWalkIn,
}) => {
  const isOpen = Boolean(selection);
  const toast = useToast();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const isManagerOrAdmin = isManagerOrAdminRole(user?.role);

  const [activeTab, setActiveTab] = useState<RoomDrawerTab>('folio');
  const [activeReservationId, setActiveReservationId] = useState<string | null>(null);
  const [drawerError, setDrawerError] = useState<{ title: string; message: string } | null>(null);

  // Post charge form
  const [chargeFolioId, setChargeFolioId] = useState('');
  const [chargeType, setChargeType] = useState<ChargeType>('FNB');
  const [chargeDescription, setChargeDescription] = useState('');
  const [chargeQty, setChargeQty] = useState(1);
  const [chargeUnitPrice, setChargeUnitPrice] = useState('');

  // Service-order picker form
  const [selectedServiceId, setSelectedServiceId] = useState('');
  const [serviceQty, setServiceQty] = useState(1);
  const [serviceNotes, setServiceNotes] = useState('');
  const [lastServiceOrderSummary, setLastServiceOrderSummary] = useState<{
    description: string;
    chargeAmount: number | string;
    taxLines: Array<{ id: string; description: string; amount: number | string }>;
  } | null>(null);

  // Take payment form
  const [paymentFolioId, setPaymentFolioId] = useState('');
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [paymentRef, setPaymentRef] = useState('');

  // Extend stay form
  const [newCheckOutDate, setNewCheckOutDate] = useState('');

  // Move room form
  const [toRoomId, setToRoomId] = useState('');
  const [moveReason, setMoveReason] = useState('');
  const [keepOldRate, setKeepOldRate] = useState(false);
  const [keepOldRateReason, setKeepOldRateReason] = useState('');

  // Check-out state
  const [balanceDueReported, setBalanceDueReported] = useState<number | null>(null);
  const [overrideBalance, setOverrideBalance] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');

  // Undo check-in confirm
  const [isUndoDialogOpen, setIsUndoDialogOpen] = useState(false);

  const rackRoom: RoomRackRoomItem | null = selection?.rackRoom ?? null;

  useEffect(() => {
    if (!selection) return;
    setActiveReservationId(
      selection.reservationId || selection.rackRoom?.currentReservationId || null
    );
    setActiveTab(selection.initialTab || 'folio');
    setDrawerError(null);
    setBalanceDueReported(null);
    setOverrideBalance(false);
    setOverrideReason('');
    setToRoomId('');
    setMoveReason('');
    setKeepOldRate(false);
    setKeepOldRateReason('');
  }, [selection]);

  const { data: reservation, isLoading: isLoadingStay, refetch: refetchReservation } = useQuery({
    queryKey: ['front-desk', 'stay-detail', activeReservationId],
    queryFn: () => api.reservations.getById(activeReservationId!),
    enabled: Boolean(isOpen && activeReservationId),
  });

  const folioRefs = useMemo(
    () => ((reservation as any)?.folios || []) as Array<{ id: string; folioNumber: string; status: string }>,
    [reservation]
  );

  const folioIdsKey = folioRefs.map((f) => f.id).join(',');

  const {
    data: folioDetails = [],
    isLoading: isLoadingFolios,
    refetch: refetchFolios,
  } = useQuery<FolioDetail[]>({
    queryKey: ['front-desk', 'stay-folios', activeReservationId, folioIdsKey],
    queryFn: () => Promise.all(folioRefs.map((f) => api.billing.getFolio(f.id))),
    enabled: Boolean(isOpen && activeReservationId && folioRefs.length > 0),
  });

  const openFolios = useMemo(
    () => folioDetails.filter((f) => f.status === 'OPEN'),
    [folioDetails]
  );

  const totalOpenBalance = useMemo(
    () => openFolios.reduce((sum, f) => sum + Number(f.balance || 0), 0),
    [openFolios]
  );

  const stayCheckOutStr = (reservation?.checkOutDate || rackRoom?.departureDate || '').slice(0, 10);
  const stayCheckInStr = (reservation?.checkInDate || '').slice(0, 10);
  const stayRoomId = reservation?.roomId || rackRoom?.id || selection?.roomId || '';

  const { data: activeServices = [], isLoading: isLoadingServices } = useQuery<ServiceItem[]>({
    queryKey: ['services', 'active'],
    queryFn: () => api.services.list({ isActive: true }),
    enabled: Boolean(isOpen && activeTab === 'folio'),
  });

  const selectedService = useMemo(
    () => activeServices.find((s) => s.id === selectedServiceId) ?? null,
    [activeServices, selectedServiceId]
  );

  const { data: moveCandidateRooms = [], isLoading: isLoadingMoveRooms } = useQuery<RoomItem[]>({
    queryKey: ['front-desk', 'move-candidates', hotelToday, stayCheckOutStr],
    queryFn: () =>
      api.rooms.getAvailability({
        checkInDate: hotelToday,
        checkOutDate: stayCheckOutStr,
      }),
    enabled: Boolean(
      isOpen && activeReservationId && activeTab === 'move' && hotelToday && stayCheckOutStr > hotelToday
    ),
  });

  const cleanMoveRooms = useMemo(
    () =>
      moveCandidateRooms.filter((r) => r.status === 'AVAILABLE' && r.id !== stayRoomId),
    [moveCandidateRooms, stayRoomId]
  );

  useEffect(() => {
    if (openFolios.length === 0) return;
    if (!openFolios.some((f) => f.id === chargeFolioId)) {
      setChargeFolioId(openFolios[0].id);
    }
    if (!openFolios.some((f) => f.id === paymentFolioId)) {
      setPaymentFolioId(openFolios[0].id);
    }
  }, [openFolios, chargeFolioId, paymentFolioId]);

  useEffect(() => {
    if (!stayCheckOutStr) return;
    setNewCheckOutDate(addDaysToDateStr(stayCheckOutStr, 1));
  }, [stayCheckOutStr]);

  useEffect(() => {
    if (paymentFolioId) {
      const target = openFolios.find((f) => f.id === paymentFolioId);
      if (target && Number(target.balance) > 0 && !paymentAmount) {
        setPaymentAmount(String(Number(target.balance).toFixed(2)));
      }
    }
  }, [paymentFolioId, openFolios, paymentAmount]);

  const refreshStayAndBoard = async () => {
    await Promise.all([
      refetchReservation(),
      refetchFolios(),
      queryClient.invalidateQueries({ queryKey: ['front-desk'] }),
      queryClient.invalidateQueries({ queryKey: ['rooms'] }),
    ]);
  };

  // Mutations
  const addServiceOrderMutation = useMutation({
    mutationFn: () =>
      api.serviceOrders.create({
        reservationId: activeReservationId!,
        serviceId: selectedServiceId,
        quantity: serviceQty,
        ...(serviceNotes.trim() ? { notes: serviceNotes.trim() } : {}),
      }),
    onSuccess: async (result: any) => {
      const chargeDesc = result?.folioCharge?.description || selectedService?.name || 'Service order';
      const chargeAmt = result?.folioCharge?.amount ?? result?.totalAmount ?? 0;
      const taxLines = Array.isArray(result?.taxCharges) ? result.taxCharges : [];

      setLastServiceOrderSummary({
        description: chargeDesc,
        chargeAmount: chargeAmt,
        taxLines,
      });
      setSelectedServiceId('');
      setServiceQty(1);
      setServiceNotes('');
      setDrawerError(null);
      toast.success(
        `Posted ${chargeDesc} (${formatETB(chargeAmt)}${
          taxLines.length > 0 ? ` + ${taxLines.length} tax line${taxLines.length > 1 ? 's' : ''}` : ''
        }).`,
        'Service Order Posted'
      );
      await refreshStayAndBoard();
    },
    onError: (err) => {
      const formatted = formatFrontDeskError(err, 'Failed to post service order');
      setDrawerError(formatted);
      toast.error(formatted.message, formatted.title);
    },
  });

  const addChargeMutation = useMutation({
    mutationFn: () =>
      api.billing.addCharge(chargeFolioId, {
        chargeType,
        description: chargeDescription.trim(),
        quantity: Number(chargeQty),
        unitPrice: Number(chargeUnitPrice),
      }),
    onSuccess: async () => {
      toast.success('Charge posted to folio.', 'Folio Updated');
      setChargeDescription('');
      setChargeQty(1);
      setChargeUnitPrice('');
      setDrawerError(null);
      await refreshStayAndBoard();
    },
    onError: (err) => {
      const formatted = formatFrontDeskError(err, 'Failed to post charge');
      setDrawerError(formatted);
      toast.error(formatted.message, formatted.title);
    },
  });

  const addPaymentMutation = useMutation({
    mutationFn: () =>
      api.billing.addPayment(paymentFolioId, {
        amount: Number(paymentAmount),
        method: paymentMethod,
        referenceNumber: REFERENCE_METHODS.has(paymentMethod) ? paymentRef.trim() : undefined,
      }),
    onSuccess: async () => {
      toast.success('Payment recorded on folio.', 'Payment Recorded');
      setPaymentAmount('');
      setPaymentRef('');
      setBalanceDueReported(null);
      setDrawerError(null);
      await refreshStayAndBoard();
    },
    onError: (err) => {
      const formatted = formatFrontDeskError(err, 'Failed to record payment');
      setDrawerError(formatted);
      toast.error(formatted.message, formatted.title);
    },
  });

  const extendStayMutation = useMutation({
    mutationFn: () => api.frontDesk.extendStay(activeReservationId!, { newCheckOutDate }),
    onSuccess: async () => {
      toast.success(
        `Stay extended to ${formatDisplayDate(newCheckOutDate)}.`,
        'Stay Extended'
      );
      setDrawerError(null);
      await refreshStayAndBoard();
    },
    onError: (err) => {
      const formatted = formatFrontDeskError(err, 'Could not extend stay');
      setDrawerError(formatted);
      toast.error(formatted.message, formatted.title);
    },
  });

  const moveRoomMutation = useMutation({
    mutationFn: () =>
      api.frontDesk.moveRoom(activeReservationId!, {
        toRoomId,
        reason: moveReason.trim(),
        keepOldRate,
        keepOldRateReason: keepOldRate ? keepOldRateReason.trim() : undefined,
      }),
    onSuccess: async (updated) => {
      toast.success(
        `Guest moved to Room ${updated?.room?.roomNumber || ''}. Old room marked DIRTY with checkout clean task.`,
        'Room Move Complete'
      );
      setDrawerError(null);
      setMoveReason('');
      setKeepOldRate(false);
      setKeepOldRateReason('');
      await refreshStayAndBoard();
    },
    onError: (err) => {
      const formatted = formatFrontDeskError(err, 'Room move failed');
      setDrawerError(formatted);
      toast.error(formatted.message, formatted.title);
    },
  });

  const checkOutMutation = useMutation({
    mutationFn: () =>
      api.frontDesk.checkOut(activeReservationId!, {
        overrideBalance,
        overrideReason: overrideBalance ? overrideReason.trim() : undefined,
      }),
    onSuccess: () => {
      toast.success(
        'Guest checked out. All open folios closed and room set to DIRTY for housekeeping.',
        'Check-Out Complete'
      );
      queryClient.invalidateQueries({ queryKey: ['front-desk'] });
      queryClient.invalidateQueries({ queryKey: ['reservations'] });
      queryClient.invalidateQueries({ queryKey: ['rooms'] });
      onClose();
    },
    onError: async (err) => {
      if (isApiClientError(err) && err.code === 'BALANCE_DUE') {
        const balanceVal = Number((err.details as any)?.balance ?? totalOpenBalance);
        setBalanceDueReported(balanceVal);
        setActiveTab('checkout');
        await refreshStayAndBoard();
      }
      const formatted = formatFrontDeskError(err, 'Check-out failed');
      setDrawerError(formatted);
      toast.error(formatted.message, formatted.title);
    },
  });

  const undoCheckInMutation = useMutation({
    mutationFn: () =>
      api.frontDesk.undoCheckIn(activeReservationId!, {
        reason: 'Wrong guest check-in undone by manager',
      }),
    onSuccess: () => {
      setIsUndoDialogOpen(false);
      toast.success(
        'Check-in undone. Room restored to previous status and reservation returned to CONFIRMED.',
        'Check-In Undone'
      );
      queryClient.invalidateQueries({ queryKey: ['front-desk'] });
      queryClient.invalidateQueries({ queryKey: ['reservations'] });
      queryClient.invalidateQueries({ queryKey: ['rooms'] });
      onClose();
    },
    onError: (err) => {
      setIsUndoDialogOpen(false);
      const formatted = formatFrontDeskError(err, 'Unable to undo check-in');
      setDrawerError(formatted);
      toast.error(formatted.message, formatted.title);
    },
  });

  const currentRoomNumber =
    (reservation as any)?.room?.roomNumber || rackRoom?.roomNumber || selection?.roomNumber || '—';
  const currentRoomTypeName =
    (reservation as any)?.room?.roomType?.name ||
    (reservation as any)?.roomType?.name ||
    rackRoom?.roomType?.name ||
    'Room';
  const primaryGuest = (reservation as any)?.reservationGuests?.find((rg: any) => rg.isPrimary)
    ?.guest;

  const targetMoveRoom = cleanMoveRooms.find((r) => r.id === toRoomId);
  const moveChangesRoomType = Boolean(
    targetMoveRoom && reservation?.roomTypeId && targetMoveRoom.roomTypeId !== reservation.roomTypeId
  );

  const needsCheckoutOverride =
    balanceDueReported !== null || Math.abs(totalOpenBalance) > 0.001;

  const canSubmitCheckOut =
    Boolean(activeReservationId) &&
    !checkOutMutation.isPending &&
    (!overrideBalance || (isManagerOrAdmin && overrideReason.trim().length > 0));

  return (
    <>
      <SlideOverDrawer
        isOpen={isOpen}
        onClose={onClose}
        size="xl"
        title={
          <div className="flex items-center gap-2.5 flex-wrap">
            <span>Room {currentRoomNumber}</span>
            <span className="text-sm font-normal text-slate-500">{currentRoomTypeName}</span>
            {rackRoom && (
              <StatusPill status={rackRoom.effectiveStatus} size="sm" />
            )}
          </div>
        }
        description={
          activeReservationId
            ? `Stay ${(reservation as any)?.confirmationNumber || ''} · ${
                primaryGuest ? `${primaryGuest.firstName} ${primaryGuest.lastName}` : 'Loading guest...'
              }`
            : 'Room status, maintenance, housekeeping, and upcoming arrival'
        }
        footer={
          <div className="w-full flex items-center justify-between gap-3">
            <div className="text-xs text-slate-500">
              {activeReservationId && (
                <span>
                  Open balance across {openFolios.length} folio
                  {openFolios.length === 1 ? '' : 's'}:{' '}
                  <strong
                    className={
                      Math.abs(totalOpenBalance) > 0.001 ? 'text-rose-700' : 'text-emerald-700'
                    }
                  >
                    {formatETB(totalOpenBalance)}
                  </strong>
                </span>
              )}
            </div>
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
          </div>
        }
      >
        {drawerError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 flex items-start gap-3"
          >
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">{drawerError.title}</div>
              <p className="text-xs mt-1 leading-relaxed text-rose-800">{drawerError.message}</p>
            </div>
          </div>
        )}

        {/* Unoccupied room view */}
        {!activeReservationId && rackRoom && (
          <div className="space-y-4">
            <section className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Room Overview
                </div>
                <div className="flex items-center gap-2">
                  <StatusPill status={rackRoom.effectiveStatus} size="sm" />
                  {rackRoom.status !== rackRoom.effectiveStatus && (
                    <span className="text-[11px] text-slate-500">
                      (Stored: {rackRoom.status})
                    </span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
                <div>
                  <div className="text-xs text-slate-500">Nightly Base Rate</div>
                  <div className="font-bold text-slate-900">
                    {formatETB(rackRoom.roomType.baseRate)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Max Occupancy</div>
                  <div className="font-semibold text-slate-900">
                    {rackRoom.roomType.maxOccupancy} guests
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Housekeeping / Maint</div>
                  <div className="flex items-center gap-2 mt-0.5">
                    {rackRoom.hasOpenMaintenance ? (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700">
                        <Wrench className="w-3.5 h-3.5" /> Open Maintenance
                      </span>
                    ) : rackRoom.openHousekeepingTaskStatus ? (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                        <Sparkles className="w-3.5 h-3.5" /> HK: {rackRoom.openHousekeepingTaskStatus}
                      </span>
                    ) : (
                      <span className="text-xs text-emerald-700 font-medium">Clear</span>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {rackRoom.nextArrival && (
              <section className="rounded-xl border border-blue-200 bg-blue-50/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-blue-700">
                    Next Scheduled Arrival
                  </div>
                  <div className="text-sm font-bold text-slate-900 mt-1">
                    {rackRoom.nextArrival.guestName || 'Guest'} ·{' '}
                    <span className="font-mono text-xs">{rackRoom.nextArrival.confirmationNumber}</span>
                  </div>
                  <div className="text-xs text-slate-600 mt-0.5">
                    Arrival: {formatDisplayDate(rackRoom.nextArrival.arrivalDate)} ({rackRoom.nextArrival.status})
                  </div>
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    onClose();
                    onOpenCheckIn(rackRoom.nextArrival!.reservationId);
                  }}
                >
                  Open Check-In Drawer
                </Button>
              </section>
            )}

            {rackRoom.status === 'AVAILABLE' && (
              <div className="flex justify-end">
                <Button
                  variant="secondary"
                  onClick={() => {
                    onClose();
                    onStartWalkIn({
                      id: rackRoom.id,
                      roomTypeId: rackRoom.roomTypeId,
                      roomNumber: rackRoom.roomNumber,
                    });
                  }}
                >
                  Check In Walk-In to Room {rackRoom.roomNumber}
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Active Stay View */}
        {activeReservationId && (
          <div className="space-y-5">
            {isLoadingStay ? (
              <div className="rounded-xl border border-slate-200 p-4 space-y-3 animate-pulse">
                <div className="h-5 bg-slate-200 rounded w-1/3" />
                <div className="grid grid-cols-4 gap-3">
                  <div className="h-10 bg-slate-200 rounded" />
                  <div className="h-10 bg-slate-200 rounded" />
                  <div className="h-10 bg-slate-200 rounded" />
                  <div className="h-10 bg-slate-200 rounded" />
                </div>
              </div>
            ) : (
              reservation && (
                <section className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <BedDouble className="w-4 h-4 text-emerald-600" />
                      <span className="font-bold text-slate-900">
                        {primaryGuest
                          ? `${primaryGuest.firstName} ${primaryGuest.lastName}`
                          : 'Guest'}
                      </span>
                      {primaryGuest?.phone && (
                        <span className="text-xs text-slate-500">{primaryGuest.phone}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-mono px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                        {reservation.confirmationNumber}
                      </span>
                      <StatusPill status={reservation.status} size="sm" />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm pt-1">
                    <div>
                      <div className="text-xs text-slate-500">Check-In</div>
                      <div className="font-semibold text-slate-900">
                        {formatDisplayDate(stayCheckInStr)}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500">Check-Out</div>
                      <div className="font-semibold text-slate-900">
                        {formatDisplayDate(stayCheckOutStr)}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500">Total Stay</div>
                      <div className="font-bold text-slate-900">
                        {formatETB(reservation.totalAmount)}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500">Open Balance</div>
                      <div
                        className={`font-bold ${
                          Math.abs(totalOpenBalance) > 0.001
                            ? 'text-rose-700'
                            : 'text-emerald-700'
                        }`}
                      >
                        {isLoadingFolios ? 'Calculating...' : formatETB(totalOpenBalance)}
                      </div>
                    </div>
                  </div>
                </section>
              )
            )}

            {/* Drawer Sub-Tabs */}
            <div
              role="tablist"
              aria-label="Room stay actions"
              className="flex border-b border-slate-200 overflow-x-auto gap-1"
            >
              {(
                [
                  { id: 'folio', label: 'Folio & Billing', icon: Receipt },
                  { id: 'extend', label: 'Extend Stay', icon: CalendarPlus },
                  { id: 'move', label: 'Move Room', icon: ArrowRightLeft },
                  { id: 'checkout', label: 'Check Out', icon: LogOut },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => {
                      setDrawerError(null);
                      setActiveTab(tab.id);
                    }}
                    className={`relative px-4 py-2.5 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                      selected
                        ? 'text-emerald-700 border-b-2 border-emerald-600'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Tab 1: Folio Lines, Service Order Picker, Post Charge, Take Payment */}
            {activeTab === 'folio' && (
              <div className="space-y-5">
                {openFolios.length > 0 && reservation?.status === 'CHECKED_IN' && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      addServiceOrderMutation.mutate();
                    }}
                    className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-900">
                        <Sparkles className="w-4 h-4 text-emerald-600" />
                        Order Catalogue Service
                      </div>
                      {selectedService && (
                        <span className="text-xs font-semibold text-emerald-800 tabular-nums">
                          Subtotal: {formatETB(Number(selectedService.unitPrice) * serviceQty)}
                          {selectedService.isTaxable ? ' + taxes' : ' (tax-exempt)'}
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                      <select
                        aria-label="Select catalogue service"
                        value={selectedServiceId}
                        onChange={(e) => setSelectedServiceId(e.target.value)}
                        disabled={isLoadingServices}
                        className="sm:col-span-2 px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                      >
                        <option value="">
                          {isLoadingServices
                            ? 'Loading active services...'
                            : activeServices.length === 0
                            ? 'No active services in catalogue'
                            : 'Select a service (Laundry, Minibar, Room Service)...'}
                        </option>
                        {activeServices.map((svc) => (
                          <option key={svc.id} value={svc.id}>
                            {svc.name} ({svc.category}) — {formatETB(svc.unitPrice)}
                          </option>
                        ))}
                      </select>

                      <input
                        type="number"
                        aria-label="Service quantity"
                        min={1}
                        value={serviceQty}
                        onChange={(e) => setServiceQty(Math.max(1, Number(e.target.value) || 1))}
                        placeholder="Qty"
                        className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                      />

                      <Button
                        type="submit"
                        size="sm"
                        variant="primary"
                        isLoading={addServiceOrderMutation.isPending}
                        disabled={!selectedServiceId || serviceQty < 1}
                      >
                        Post Order
                      </Button>
                    </div>

                    <input
                      type="text"
                      aria-label="Service order notes"
                      value={serviceNotes}
                      onChange={(e) => setServiceNotes(e.target.value)}
                      placeholder="Optional notes (e.g. Same-day pressing, no ice)..."
                      className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                    />

                    {lastServiceOrderSummary && (
                      <div className="rounded-lg bg-white border border-emerald-200 px-3 py-2 text-[11px] space-y-1">
                        <div className="flex justify-between font-semibold text-slate-900">
                          <span>Posted: {lastServiceOrderSummary.description}</span>
                          <span className="tabular-nums">
                            {formatETB(lastServiceOrderSummary.chargeAmount)}
                          </span>
                        </div>
                        {lastServiceOrderSummary.taxLines.map((t) => (
                          <div key={t.id} className="flex justify-between text-slate-600 pl-3">
                            <span>↳ {t.description}</span>
                            <span className="tabular-nums">{formatETB(t.amount)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </form>
                )}

                {/* Folios & Ledger Lines */}
                {isLoadingFolios ? (
                  <div className="space-y-3 animate-pulse">
                    <div className="h-24 bg-slate-100 rounded-xl" />
                    <div className="h-24 bg-slate-100 rounded-xl" />
                  </div>
                ) : folioDetails.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 p-6 text-center text-sm text-slate-500">
                    No folios found for this reservation yet.
                  </div>
                ) : (
                  <div className="space-y-4">
                    {folioDetails.map((folio) => (
                      <div
                        key={folio.id}
                        className="rounded-xl border border-slate-200 bg-white overflow-hidden"
                      >
                        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-bold text-slate-800">
                              {folio.folioNumber}
                            </span>
                            <StatusPill status={folio.status} size="sm" />
                          </div>
                          <div className="flex items-center gap-4 text-xs">
                            <span>
                              Charges: <strong>{formatETB(folio.totalCharges)}</strong>
                            </span>
                            <span>
                              Paid: <strong className="text-emerald-700">{formatETB(folio.totalPayments)}</strong>
                            </span>
                            <span>
                              Balance:{' '}
                              <strong
                                className={
                                  Math.abs(Number(folio.balance)) > 0.001
                                    ? 'text-rose-700'
                                    : 'text-emerald-700'
                                }
                              >
                                {formatETB(folio.balance)}
                              </strong>
                            </span>
                          </div>
                        </div>

                        {folio.charges.length === 0 && folio.payments.length === 0 ? (
                          <div className="p-4 text-xs text-slate-500">
                            No charges or payments posted on this folio yet. Post a charge or deposit below.
                          </div>
                        ) : (
                          <div className="divide-y divide-slate-100 text-xs">
                            {groupFolioCharges(folio.charges).map(({ charge: ch, childTaxes }) => (
                              <React.Fragment key={ch.id}>
                                <div className="px-4 py-2.5 flex items-center justify-between gap-3">
                                  <div>
                                    <span className="font-semibold text-slate-800">
                                      {ch.description}
                                    </span>
                                    <div className="text-[11px] text-slate-500">
                                      {ch.chargeType} · Qty {ch.quantity} × {formatETB(ch.unitPrice)}
                                      {ch.businessDate
                                        ? ` · ${formatDisplayDate(ch.businessDate)}`
                                        : ''}
                                    </div>
                                  </div>
                                  <span
                                    className={`font-semibold whitespace-nowrap ${
                                      Number(ch.amount) < 0 ? 'text-emerald-700' : 'text-slate-900'
                                    }`}
                                  >
                                    {formatETB(ch.amount)}
                                  </span>
                                </div>
                                {childTaxes.map((tax) => (
                                  <div
                                    key={tax.id}
                                    className="pl-8 pr-4 py-1.5 flex items-center justify-between gap-3 bg-slate-50/70 text-[11px] text-slate-600"
                                  >
                                    <span>↳ {tax.description}</span>
                                    <span className="font-medium whitespace-nowrap">
                                      {formatETB(tax.amount)}
                                    </span>
                                  </div>
                                ))}
                              </React.Fragment>
                            ))}
                            {folio.payments.map((pay) => (
                              <div
                                key={pay.id}
                                className="px-4 py-2.5 flex items-center justify-between gap-3 bg-emerald-50/40"
                              >
                                <div>
                                  <span className="font-semibold text-emerald-900">
                                    Payment — {pay.method}
                                  </span>
                                  <div className="text-[11px] text-emerald-700">
                                    {pay.status}
                                    {pay.referenceNumber ? ` · Ref: ${pay.referenceNumber}` : ''}
                                  </div>
                                </div>
                                <span className="font-semibold text-emerald-700 whitespace-nowrap">
                                  -{formatETB(pay.amount)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Post Charge & Take Payment Forms */}
                {openFolios.length > 0 && (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {/* Post Charge */}
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        addChargeMutation.mutate();
                      }}
                      className="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-600">
                        <PlusCircle className="w-4 h-4 text-emerald-600" />
                        Post Charge
                      </div>

                      {openFolios.length > 1 && (
                        <select
                          value={chargeFolioId}
                          onChange={(e) => setChargeFolioId(e.target.value)}
                          className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                        >
                          {openFolios.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.folioNumber} (Bal: {formatETB(f.balance)})
                            </option>
                          ))}
                        </select>
                      )}

                      <div className="grid grid-cols-2 gap-2">
                        <select
                          value={chargeType}
                          onChange={(e) => setChargeType(e.target.value as ChargeType)}
                          className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                        >
                          {CHARGE_TYPES.map((t) => (
                            <option key={t.value} value={t.value}>
                              {t.label}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          min={1}
                          value={chargeQty}
                          onChange={(e) => setChargeQty(Math.max(1, Number(e.target.value) || 1))}
                          placeholder="Qty"
                          className="px-3 py-2 text-xs border border-slate-300 rounded-lg"
                        />
                      </div>

                      <input
                        type="text"
                        value={chargeDescription}
                        onChange={(e) => setChargeDescription(e.target.value)}
                        placeholder="Charge description (e.g. Room Service Dinner)"
                        required
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                      />

                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          value={chargeUnitPrice}
                          onChange={(e) => setChargeUnitPrice(e.target.value)}
                          placeholder="Unit price (ETB)"
                          required
                          className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-lg"
                        />
                        <Button
                          type="submit"
                          size="sm"
                          variant="secondary"
                          isLoading={addChargeMutation.isPending}
                          disabled={
                            !chargeFolioId ||
                            !chargeDescription.trim() ||
                            !(Number(chargeUnitPrice) > 0)
                          }
                        >
                          Add Charge
                        </Button>
                      </div>
                    </form>

                    {/* Take Payment */}
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        addPaymentMutation.mutate();
                      }}
                      className="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-600">
                        <CreditCard className="w-4 h-4 text-emerald-600" />
                        Take Payment
                      </div>

                      {openFolios.length > 1 && (
                        <select
                          value={paymentFolioId}
                          onChange={(e) => {
                            setPaymentFolioId(e.target.value);
                            setPaymentAmount('');
                          }}
                          className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                        >
                          {openFolios.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.folioNumber} (Bal: {formatETB(f.balance)})
                            </option>
                          ))}
                        </select>
                      )}

                      <div className="grid grid-cols-2 gap-2">
                        <select
                          value={paymentMethod}
                          onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                          className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                        >
                          {PAYMENT_METHODS.map((m) => (
                            <option key={m.value} value={m.value}>
                              {m.label}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          value={paymentAmount}
                          onChange={(e) => setPaymentAmount(e.target.value)}
                          placeholder="Amount (ETB)"
                          required
                          className="px-3 py-2 text-xs border border-slate-300 rounded-lg"
                        />
                      </div>

                      {REFERENCE_METHODS.has(paymentMethod) && (
                        <input
                          type="text"
                          value={paymentRef}
                          onChange={(e) => setPaymentRef(e.target.value)}
                          placeholder={`Reference number for ${paymentMethod} *`}
                          required
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                        />
                      )}

                      <div className="flex justify-end">
                        <Button
                          type="submit"
                          size="sm"
                          variant="primary"
                          isLoading={addPaymentMutation.isPending}
                          disabled={
                            !paymentFolioId ||
                            !(Number(paymentAmount) > 0) ||
                            (REFERENCE_METHODS.has(paymentMethod) && !paymentRef.trim())
                          }
                        >
                          Record Payment
                        </Button>
                      </div>
                    </form>
                  </div>
                )}
              </div>
            )}

            {/* Tab 2: Extend Stay */}
            {activeTab === 'extend' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  extendStayMutation.mutate();
                }}
                className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
              >
                <div className="text-sm font-bold text-slate-900">Extend Guest Stay</div>
                <p className="text-xs text-slate-500">
                  Verifies Room {currentRoomNumber} has no conflicting bookings for the added
                  nights and recalculates stay total in ETB.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Current Check-Out Date
                    </label>
                    <input
                      type="text"
                      value={formatDisplayDate(stayCheckOutStr)}
                      disabled
                      className="w-full px-3 py-2 text-sm bg-slate-100 border border-slate-200 rounded-lg text-slate-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      New Check-Out Date <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="date"
                      min={addDaysToDateStr(stayCheckOutStr, 1)}
                      value={newCheckOutDate}
                      onChange={(e) => setNewCheckOutDate(e.target.value)}
                      required
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>

                <div className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2.5 text-slate-700">
                  Added nights:{' '}
                  <strong>{calculateNightsBetween(stayCheckOutStr, newCheckOutDate)}</strong>
                </div>

                <div className="flex justify-end">
                  <Button
                    type="submit"
                    variant="primary"
                    isLoading={extendStayMutation.isPending}
                    disabled={!newCheckOutDate || newCheckOutDate <= stayCheckOutStr}
                  >
                    Confirm Stay Extension
                  </Button>
                </div>
              </form>
            )}

            {/* Tab 3: Move Room */}
            {activeTab === 'move' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  moveRoomMutation.mutate();
                }}
                className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
              >
                <div className="text-sm font-bold text-slate-900">Move Guest to Another Room</div>
                <p className="text-xs text-slate-500">
                  Room {currentRoomNumber} will be set to <strong>DIRTY</strong> with a high-priority{' '}
                  <strong>CHECKOUT_CLEAN</strong> task, and the target room becomes{' '}
                  <strong>OCCUPIED</strong>.
                </p>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Target AVAILABLE Room <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={toRoomId}
                    onChange={(e) => setToRoomId(e.target.value)}
                    disabled={isLoadingMoveRooms}
                    className="w-full px-3 py-2.5 text-sm bg-white border border-slate-300 rounded-lg"
                  >
                    <option value="">
                      {isLoadingMoveRooms
                        ? 'Checking free AVAILABLE rooms...'
                        : cleanMoveRooms.length === 0
                        ? 'No other AVAILABLE rooms free for remaining nights'
                        : 'Select target room...'}
                    </option>
                    {cleanMoveRooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        Room {r.roomNumber} — {r.roomType?.name || 'Room'} (
                        {formatETB(r.roomType?.baseRate ?? 0)}/night)
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Move Reason <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={moveReason}
                    onChange={(e) => setMoveReason(e.target.value)}
                    placeholder="e.g. AC malfunction, guest noise complaint, upgrade..."
                    required
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>

                {moveChangesRoomType && isManagerOrAdmin && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 space-y-2.5">
                    <label className="flex items-center gap-2 text-xs font-semibold text-amber-950 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={keepOldRate}
                        onChange={(e) => setKeepOldRate(e.target.checked)}
                        className="rounded border-amber-400 text-emerald-600 focus:ring-emerald-500"
                      />
                      Keep guest on old room rate (Hotel Manager override)
                    </label>
                    {keepOldRate && (
                      <input
                        type="text"
                        value={keepOldRateReason}
                        onChange={(e) => setKeepOldRateReason(e.target.value)}
                        placeholder="Written reason required to keep old rate..."
                        className="w-full px-3 py-2 text-xs bg-white border border-amber-300 rounded-lg"
                      />
                    )}
                  </div>
                )}

                <div className="flex justify-end">
                  <Button
                    type="submit"
                    variant="primary"
                    isLoading={moveRoomMutation.isPending}
                    disabled={
                      !toRoomId ||
                      !moveReason.trim() ||
                      (keepOldRate && !keepOldRateReason.trim())
                    }
                  >
                    Confirm Room Move
                  </Button>
                </div>
              </form>
            )}

            {/* Tab 4: Check Out */}
            {activeTab === 'checkout' && (
              <div className="space-y-4">
                <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Per-Folio Settlement Summary
                    </div>
                    <span className="text-xs font-semibold text-slate-700">
                      Total Open Balance:{' '}
                      <span
                        className={
                          Math.abs(totalOpenBalance) > 0.001
                            ? 'text-rose-700 font-bold'
                            : 'text-emerald-700 font-bold'
                        }
                      >
                        {formatETB(totalOpenBalance)}
                      </span>
                    </span>
                  </div>

                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                    {openFolios.length === 0 ? (
                      <div className="p-3 text-xs text-slate-500">No open folios remaining.</div>
                    ) : (
                      openFolios.map((f) => {
                        const bal = Number(f.balance || 0);
                        return (
                          <div
                            key={f.id}
                            className="px-3.5 py-2.5 flex items-center justify-between text-xs bg-white"
                          >
                            <div>
                              <span className="font-mono font-semibold text-slate-900">
                                {f.folioNumber}
                              </span>
                              <span className="ml-2 text-slate-500">
                                Charges {formatETB(f.totalCharges)} · Paid{' '}
                                {formatETB(f.totalPayments)}
                              </span>
                            </div>
                            <span
                              className={`font-bold ${
                                Math.abs(bal) > 0.001 ? 'text-rose-700' : 'text-emerald-700'
                              }`}
                            >
                              {formatETB(bal)}
                            </span>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {needsCheckoutOverride && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 space-y-3">
                      <div className="flex items-start gap-2.5 text-rose-900">
                        <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                        <div className="text-xs leading-relaxed">
                          <div className="font-semibold text-sm">
                            Balance Due: {formatETB(balanceDueReported ?? totalOpenBalance)}
                          </div>
                          <p className="mt-0.5 text-rose-800">
                            All open folios must have a zero balance before normal check-out.
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            if (openFolios.length === 1 && Number(openFolios[0].balance) > 0) {
                              setPaymentAmount(Number(openFolios[0].balance).toFixed(2));
                            }
                            setActiveTab('folio');
                          }}
                        >
                          Go to Folio & Take Payment
                        </Button>
                      </div>

                      {/* Manager / Super Admin Override Section ONLY */}
                      {isManagerOrAdmin ? (
                        <div className="pt-3 border-t border-rose-200/80 space-y-2.5">
                          <label className="flex items-center gap-2 text-xs font-semibold text-rose-950 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={overrideBalance}
                              onChange={(e) => setOverrideBalance(e.target.checked)}
                              className="rounded border-rose-400 text-rose-600 focus:ring-rose-500"
                            />
                            Hotel Manager Balance Override
                          </label>
                          {overrideBalance && (
                            <textarea
                              rows={2}
                              value={overrideReason}
                              onChange={(e) => setOverrideReason(e.target.value)}
                              placeholder="Enter mandatory written reason for check-out balance override..."
                              className="w-full px-3 py-2 text-xs bg-white border border-rose-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                            />
                          )}
                        </div>
                      ) : (
                        <p className="text-xs font-medium text-rose-800 pt-1">
                          Ask a Hotel Manager or Super Admin if a balance override is required.
                        </p>
                      )}
                    </div>
                  )}

                  {!needsCheckoutOverride && openFolios.length > 0 && (
                    <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      All open folios are balanced (0.00 ETB). Unposted nights through departure
                      will be checked automatically on checkout.
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-2">
                    {isManagerOrAdmin ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setIsUndoDialogOpen(true)}
                      >
                        <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
                        Undo Check-In
                      </Button>
                    ) : (
                      <div />
                    )}
                    <Button
                      type="button"
                      variant="primary"
                      isLoading={checkOutMutation.isPending}
                      disabled={!canSubmitCheckOut}
                      onClick={() => checkOutMutation.mutate()}
                    >
                      {overrideBalance ? 'Check Out with Override' : 'Complete Check-Out'}
                    </Button>
                  </div>
                </section>
              </div>
            )}
          </div>
        )}
      </SlideOverDrawer>

      <ConfirmDialog
        isOpen={isUndoDialogOpen}
        onClose={() => setIsUndoDialogOpen(false)}
        onConfirm={() => undoCheckInMutation.mutate()}
        title="Undo Check-In (Wrong Guest)?"
        message="This will return the reservation to CONFIRMED, reverse the Night 1 room charge, and restore the room to its previous status. Only allowed when no payments or extra charges exist."
        confirmText="Yes, Undo Check-In"
        variant="warning"
        isLoading={undoCheckInMutation.isPending}
      />
    </>
  );
};
