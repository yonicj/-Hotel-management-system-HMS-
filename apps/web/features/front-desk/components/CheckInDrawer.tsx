'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BedDouble,
  Calendar,
  CheckCircle2,
  BadgeCheck,
  Plus,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { SlideOverDrawer, StatusPill, useToast } from '@ehms/ui';
import { ActionButton as Button } from './ActionButton';
import type { CompanionGuestPayload, GuestItem, RoomItem } from '@ehms/api-client';
import { api } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';
import type { FrontDeskArrivalItem } from '@/features/front-desk/types';
import {
  formatDisplayDate,
  formatETB,
  formatFrontDeskError,
  isManagerOrAdminRole,
} from '@/features/front-desk/utils';

interface CheckInDrawerProps {
  arrival: FrontDeskArrivalItem | null;
  reservationId?: string | null;
  hotelToday?: string;
  onClose: () => void;
  onCheckedIn?: () => void;
}

interface CompanionDraft {
  key: string;
  label: string;
  payload: CompanionGuestPayload;
}

export const CheckInDrawer: React.FC<CheckInDrawerProps> = ({
  arrival,
  reservationId,
  hotelToday,
  onClose,
  onCheckedIn,
}) => {
  const targetReservationId = arrival?.id || reservationId || null;
  const isOpen = Boolean(targetReservationId);

  const toast = useToast();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const canOverrideEarlyCheckIn = isManagerOrAdminRole(user?.role);

  const [selectedRoomId, setSelectedRoomId] = useState<string>('');
  const [idType, setIdType] = useState<string>('');
  const [idNumber, setIdNumber] = useState<string>('');
  const [nationality, setNationality] = useState<string>('');

  const [overrideEarlyCheckIn, setOverrideEarlyCheckIn] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');

  const [companions, setCompanions] = useState<CompanionDraft[]>([]);
  const [companionMode, setCompanionMode] = useState<'none' | 'existing' | 'new'>('none');
  const [companionSearch, setCompanionSearch] = useState('');
  const [selectedExistingCompanionId, setSelectedExistingCompanionId] = useState('');
  const [newCompanionFirstName, setNewCompanionFirstName] = useState('');
  const [newCompanionLastName, setNewCompanionLastName] = useState('');
  const [newCompanionPhone, setNewCompanionPhone] = useState('');
  const [actionError, setActionError] = useState<{ title: string; message: string } | null>(null);

  const { data: fullReservation, isLoading: isLoadingReservation } = useQuery({
    queryKey: ['front-desk', 'check-in-detail', targetReservationId],
    queryFn: () => api.reservations.getById(targetReservationId!),
    enabled: Boolean(targetReservationId),
    refetchOnMount: 'always',
  });

  const primaryGuest = useMemo(() => {
    const linked = (fullReservation as any)?.reservationGuests?.find((rg: any) => rg.isPrimary)?.guest;
    return linked || arrival?.guest || null;
  }, [fullReservation, arrival]);

  const checkInDateStr = useMemo(
    () => (fullReservation?.checkInDate || arrival?.checkInDate || '').slice(0, 10),
    [fullReservation, arrival]
  );
  const checkOutDateStr = useMemo(
    () => (fullReservation?.checkOutDate || arrival?.checkOutDate || '').slice(0, 10),
    [fullReservation, arrival]
  );
  const roomTypeId = fullReservation?.roomTypeId || arrival?.roomType?.id || '';

  const { data: availableRooms = [], isLoading: isLoadingRooms } = useQuery<RoomItem[]>({
    queryKey: ['front-desk', 'assignable-rooms', checkInDateStr, checkOutDateStr, roomTypeId],
    queryFn: () =>
      api.rooms.getAvailability({
        checkInDate: checkInDateStr,
        checkOutDate: checkOutDateStr,
        roomTypeId: roomTypeId || undefined,
      }),
    enabled: Boolean(isOpen && checkInDateStr && checkOutDateStr && roomTypeId),
    refetchOnMount: 'always',
  });

  const cleanAssignableRooms = useMemo(() => {
    const clean = availableRooms.filter((r) => r.status === 'AVAILABLE');
    const assigned = (fullReservation as any)?.room || arrival?.room;
    if (assigned && assigned.status === 'AVAILABLE' && !clean.some((r) => r.id === assigned.id)) {
      return [
        {
          id: assigned.id,
          hotelId: '',
          roomTypeId,
          floorId: '',
          roomNumber: assigned.roomNumber,
          status: assigned.status,
          isSmoking: false,
        } as RoomItem,
        ...clean,
      ];
    }
    return clean;
  }, [availableRooms, fullReservation, arrival, roomTypeId]);

  const { data: guestSearchResult } = useQuery({
    queryKey: ['guests', 'companion-picker', companionSearch],
    queryFn: () => api.guests.getAll({ search: companionSearch || undefined, limit: 25 }),
    enabled: Boolean(isOpen && companionMode === 'existing'),
  });

  // Sync form state whenever drawer target or loaded data changes
  useEffect(() => {
    if (!targetReservationId) {
      setSelectedRoomId('');
      return;
    }
    setSelectedRoomId('');
    setActionError(null);
    setCompanions([]);
    setCompanionMode('none');
    setOverrideEarlyCheckIn(false);
    setOverrideReason('');
  }, [targetReservationId]);

  useEffect(() => {
    if (!primaryGuest) return;
    setIdType((primaryGuest.idType || '').toUpperCase());
    setIdNumber(primaryGuest.idNumber || '');
    setNationality(primaryGuest.nationality || '');
  }, [primaryGuest]);

  useEffect(() => {
    if (selectedRoomId) return;
    const preAssignedRoom = (fullReservation as any)?.room || arrival?.room;
    if (preAssignedRoom) {
      if (preAssignedRoom.status === 'AVAILABLE') {
        setSelectedRoomId(preAssignedRoom.id);
      }
    } else if (cleanAssignableRooms.length > 0) {
      setSelectedRoomId(cleanAssignableRooms[0].id);
    }
  }, [fullReservation, arrival, cleanAssignableRooms, selectedRoomId]);

  const assignedRoomStatusWarning = useMemo(() => {
    const preAssignedRoom = (fullReservation as any)?.room || arrival?.room;
    if (preAssignedRoom && preAssignedRoom.status !== 'AVAILABLE') {
      return `Pre-assigned Room ${preAssignedRoom.roomNumber} is currently ${preAssignedRoom.status}. Select another clean AVAILABLE room below or ask Housekeeping to clear it first.`;
    }
    return null;
  }, [fullReservation, arrival]);

  const isEarlyArrival = Boolean(hotelToday && checkInDateStr && hotelToday < checkInDateStr);

  const missingVisitorFields = useMemo(() => {
    const missing: string[] = [];
    if (!idType.trim()) missing.push('ID Type');
    if (!idNumber.trim()) missing.push('ID Number');
    if (!nationality.trim()) missing.push('Nationality');
    return missing;
  }, [idType, idNumber, nationality]);

  const checkInMutation = useMutation({
    mutationFn: async () => {
      if (!targetReservationId || !primaryGuest) {
        throw new Error('Reservation or primary guest is not loaded yet.');
      }

      const nextIdType = idType.trim().toUpperCase();
      const nextIdNumber = idNumber.trim();
      const nextNationality = nationality.trim();

      const guestChanged =
        nextIdType !== (primaryGuest.idType || '').toUpperCase() ||
        nextIdNumber !== (primaryGuest.idNumber || '') ||
        nextNationality !== (primaryGuest.nationality || '');

      if (guestChanged) {
        await api.guests.update(primaryGuest.id, {
          idType: nextIdType,
          idNumber: nextIdNumber,
          nationality: nextNationality,
        });
      }

      return api.frontDesk.checkIn(targetReservationId, {
        roomId: selectedRoomId,
        companions: companions.length > 0 ? companions.map((c) => c.payload) : undefined,
        overrideEarlyCheckIn: isEarlyArrival ? overrideEarlyCheckIn : false,
        overrideReason: isEarlyArrival && overrideEarlyCheckIn ? overrideReason.trim() : undefined,
      });
    },
    onSuccess: (updated) => {
      toast.success(
        `${primaryGuest?.fullName || primaryGuest?.firstName || 'Guest'} checked into Room ${
          updated?.room?.roomNumber || ''
        }. Night 1 posted to folio.`,
        'Check-In Complete'
      );
      queryClient.invalidateQueries({ queryKey: ['front-desk'] });
      queryClient.invalidateQueries({ queryKey: ['reservations'] });
      queryClient.invalidateQueries({ queryKey: ['rooms'] });
      onCheckedIn?.();
      onClose();
    },
    onError: (err) => {
      const formatted = formatFrontDeskError(err, 'Unable to check in reservation');
      setActionError(formatted);
      toast.error(formatted.message, formatted.title);
    },
  });

  const handleAddExistingCompanion = () => {
    const picked = (guestSearchResult?.guests || []).find(
      (g: GuestItem) => g.id === selectedExistingCompanionId
    );
    if (!picked) return;
    if (picked.id === primaryGuest?.id) {
      toast.warning('That guest is already the primary guest on this reservation.');
      return;
    }
    if (companions.some((c) => c.payload.guestId === picked.id)) {
      toast.info('Guest already added as a companion.');
      return;
    }
    setCompanions((prev) => [
      ...prev,
      {
        key: picked.id,
        label: `${picked.firstName} ${picked.lastName} (${picked.phone})`,
        payload: { guestId: picked.id },
      },
    ]);
    setSelectedExistingCompanionId('');
    setCompanionMode('none');
  };

  const handleAddNewCompanion = () => {
    if (!newCompanionFirstName.trim() || !newCompanionLastName.trim() || !newCompanionPhone.trim()) {
      toast.warning('Enter first name, last name, and phone for the companion guest.');
      return;
    }
    const key = `new-${Date.now()}`;
    setCompanions((prev) => [
      ...prev,
      {
        key,
        label: `${newCompanionFirstName.trim()} ${newCompanionLastName.trim()} (${newCompanionPhone.trim()})`,
        payload: {
          firstName: newCompanionFirstName.trim(),
          lastName: newCompanionLastName.trim(),
          phone: newCompanionPhone.trim(),
        },
      },
    ]);
    setNewCompanionFirstName('');
    setNewCompanionLastName('');
    setNewCompanionPhone('');
    setCompanionMode('none');
  };

  const canSubmit =
    Boolean(targetReservationId) &&
    Boolean(selectedRoomId) &&
    missingVisitorFields.length === 0 &&
    (!isEarlyArrival || (overrideEarlyCheckIn && overrideReason.trim().length > 0)) &&
    !isLoadingReservation &&
    !checkInMutation.isPending;

  const confirmationNumber =
    fullReservation?.confirmationNumber || arrival?.confirmationNumber || 'Reservation';
  const roomTypeName =
    (fullReservation as any)?.roomType?.name || arrival?.roomType?.name || 'Room Type';
  const adults = fullReservation?.adults ?? 1;
  const children = fullReservation?.children ?? 0;

  return (
    <SlideOverDrawer
      isOpen={isOpen}
      onClose={onClose}
      size="lg"
      title={
        <div className="flex items-center gap-2.5">
          <span>Guest Check-In</span>
          <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
            {confirmationNumber}
          </span>
        </div>
      }
      description="Assign a clean AVAILABLE room, verify visitor register ID fields, and add companions."
      footer={
        <div className="w-full flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-500">
            {missingVisitorFields.length > 0 ? (
              <span className="text-amber-700 font-medium">
                Required before check-in: {missingVisitorFields.join(', ')}
              </span>
            ) : !selectedRoomId ? (
              <span className="text-amber-700 font-medium">
                Select an AVAILABLE room to continue.
              </span>
            ) : (
              <span className="text-emerald-700 font-medium flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Ready for check-in (Night 1 posts automatically)
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose} disabled={checkInMutation.isPending}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => checkInMutation.mutate()}
              disabled={!canSubmit}
              isLoading={checkInMutation.isPending}
            >
              Complete Check-In
            </Button>
          </div>
        </div>
      }
    >
      {actionError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 flex items-start gap-3"
        >
          <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">{actionError.title}</div>
            <p className="text-xs mt-1 leading-relaxed text-rose-800">{actionError.message}</p>
          </div>
        </div>
      )}

      {/* 1. Reservation Details */}
      <section className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <Calendar className="w-4 h-4 text-emerald-600" />
            Reservation Summary
          </div>
          <StatusPill
            status={fullReservation?.status || arrival?.status || 'CONFIRMED'}
            size="sm"
          />
        </div>

        {isLoadingReservation && !arrival ? (
          <div className="grid grid-cols-2 gap-3 animate-pulse">
            <div className="h-10 bg-slate-200 rounded-lg" />
            <div className="h-10 bg-slate-200 rounded-lg" />
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
            <div>
              <div className="text-xs text-slate-500">Check-In</div>
              <div className="font-semibold text-slate-900">{formatDisplayDate(checkInDateStr)}</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Check-Out</div>
              <div className="font-semibold text-slate-900">{formatDisplayDate(checkOutDateStr)}</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Room Type</div>
              <div className="font-semibold text-slate-900">{roomTypeName}</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Party</div>
              <div className="font-semibold text-slate-900">
                {adults} Adult{adults === 1 ? '' : 's'}
                {children > 0 ? `, ${children} Child` : ''}
              </div>
            </div>
          </div>
        )}

        <div className="pt-3 border-t border-slate-200/80 grid grid-cols-3 gap-3 text-sm">
          <div>
            <div className="text-xs text-slate-500">Stay Total</div>
            <div className="font-bold text-slate-900">
              {formatETB(fullReservation?.totalAmount ?? arrival?.totalAmount ?? 0)}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Deposit Paid</div>
            <div className="font-semibold text-emerald-700">
              {formatETB(arrival?.depositPaid ?? 0)}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Est. Balance</div>
            <div className="font-semibold text-slate-900">
              {formatETB(
                arrival?.balance ??
                  Number(fullReservation?.totalAmount ?? 0) - Number(arrival?.depositPaid ?? 0)
              )}
            </div>
          </div>
        </div>

        {fullReservation?.specialRequests && (
          <div className="text-xs bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-700">
            <span className="font-semibold text-slate-900">Special Requests: </span>
            {fullReservation.specialRequests}
          </div>
        )}
      </section>

      {/* Early arrival notice & manager override */}
      {isEarlyArrival && (
        <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-3">
          <div className="flex items-start gap-2.5 text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="text-xs leading-relaxed">
              <div className="font-semibold text-sm">Early Check-In Notice</div>
              <p>
                Scheduled arrival is {formatDisplayDate(checkInDateStr)} (hotel date is{' '}
                {formatDisplayDate(hotelToday)}). Early check-in requires a Hotel Manager override
                with a written reason.
              </p>
            </div>
          </div>
          {canOverrideEarlyCheckIn ? (
            <div className="space-y-2 pt-1">
              <label className="flex items-center gap-2 text-xs font-medium text-amber-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={overrideEarlyCheckIn}
                  onChange={(e) => setOverrideEarlyCheckIn(e.target.checked)}
                  className="rounded border-amber-400 text-emerald-600 focus:ring-emerald-500"
                />
                Approve early check-in (Hotel Manager / Super Admin override)
              </label>
              {overrideEarlyCheckIn && (
                <input
                  type="text"
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="Enter reason for early check-in override (required)..."
                  className="w-full px-3 py-2 text-sm bg-white border border-amber-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                />
              )}
            </div>
          ) : (
            <p className="text-xs font-medium text-amber-800">
              Ask a Hotel Manager to authorize this early check-in.
            </p>
          )}
        </section>
      )}

      {/* 2. Assignable Room Section */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <BedDouble className="w-4 h-4 text-emerald-600" />
            Room Assignment
          </div>
          <span className="text-xs text-slate-500">
            {isLoadingRooms
              ? 'Checking availability...'
              : `${cleanAssignableRooms.length} clean room${
                  cleanAssignableRooms.length === 1 ? '' : 's'
                } available`}
          </span>
        </div>

        {assignedRoomStatusWarning && (
          <div className="text-xs rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
            {assignedRoomStatusWarning}
          </div>
        )}

        <div>
          <label
            htmlFor="checkin-room-select"
            className="block text-xs font-semibold text-slate-700 mb-1.5"
          >
            Assign Clean Room ({roomTypeName}) <span className="text-rose-500">*</span>
          </label>
          <select
            id="checkin-room-select"
            value={selectedRoomId}
            onChange={(e) => setSelectedRoomId(e.target.value)}
            disabled={isLoadingRooms}
            className="w-full px-3 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
          >
            <option value="">
              {isLoadingRooms
                ? 'Loading clean available rooms...'
                : cleanAssignableRooms.length === 0
                ? 'No clean AVAILABLE rooms for these dates'
                : 'Select an AVAILABLE room...'}
            </option>
            {cleanAssignableRooms.map((r) => (
              <option key={r.id} value={r.id}>
                Room {r.roomNumber} — {r.status}
                {r.floor ? ` (Floor ${r.floor.floorNumber})` : ''}
              </option>
            ))}
          </select>
        </div>
      </section>

      {/* 3. Primary Guest Visitor Register Section */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <BadgeCheck className="w-4 h-4 text-emerald-600" />
            Primary Guest & Visitor Register
          </div>
          {primaryGuest && (
            <span className="text-xs font-semibold text-slate-900">
              {primaryGuest.firstName} {primaryGuest.lastName} · {primaryGuest.phone}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label
              htmlFor="checkin-id-type"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              ID Type <span className="text-rose-500">*</span>
            </label>
            <select
              id="checkin-id-type"
              value={idType}
              onChange={(e) => setIdType(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
            >
              <option value="">Select ID Type...</option>
              <option value="PASSPORT">Passport</option>
              <option value="NATIONAL_ID">National ID</option>
              <option value="DRIVING_LICENSE">Driving License</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="checkin-id-number"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              ID Number <span className="text-rose-500">*</span>
            </label>
            <input
              id="checkin-id-number"
              type="text"
              value={idNumber}
              onChange={(e) => setIdNumber(e.target.value)}
              placeholder="e.g. EP1234567"
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
            />
          </div>

          <div>
            <label
              htmlFor="checkin-nationality"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Nationality <span className="text-rose-500">*</span>
            </label>
            <input
              id="checkin-nationality"
              type="text"
              value={nationality}
              onChange={(e) => setNationality(e.target.value)}
              placeholder="e.g. Ethiopian"
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
            />
          </div>
        </div>
      </section>

      {/* 4. Companion Guests Section */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <Users className="w-4 h-4 text-emerald-600" />
            Companion Guests ({companions.length})
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={companionMode === 'existing' ? 'primary' : 'outline'}
              onClick={() => setCompanionMode(companionMode === 'existing' ? 'none' : 'existing')}
            >
              <Plus className="w-3.5 h-3.5 mr-1" />
              Existing Guest
            </Button>
            <Button
              type="button"
              size="sm"
              variant={companionMode === 'new' ? 'primary' : 'outline'}
              onClick={() => setCompanionMode(companionMode === 'new' ? 'none' : 'new')}
            >
              <UserPlus className="w-3.5 h-3.5 mr-1" />
              New Companion
            </Button>
          </div>
        </div>

        {companions.length > 0 && (
          <ul className="space-y-1.5">
            {companions.map((c) => (
              <li
                key={c.key}
                className="flex items-center justify-between text-xs px-3 py-2 rounded-lg bg-slate-50 border border-slate-200"
              >
                <span className="font-medium text-slate-800">{c.label}</span>
                <button
                  type="button"
                  onClick={() => setCompanions((prev) => prev.filter((item) => item.key !== c.key))}
                  className="text-slate-400 hover:text-rose-600 transition p-1"
                  aria-label={`Remove ${c.label}`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {companionMode === 'existing' && (
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
            <input
              type="text"
              value={companionSearch}
              onChange={(e) => setCompanionSearch(e.target.value)}
              placeholder="Search guest by name, phone, or ID..."
              className="w-full px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
            />
            <div className="flex gap-2">
              <select
                value={selectedExistingCompanionId}
                onChange={(e) => setSelectedExistingCompanionId(e.target.value)}
                className="flex-1 px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value="">Select companion guest...</option>
                {(guestSearchResult?.guests || []).map((g: GuestItem) => (
                  <option key={g.id} value={g.id}>
                    {g.firstName} {g.lastName} ({g.phone})
                  </option>
                ))}
              </select>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={handleAddExistingCompanion}
                disabled={!selectedExistingCompanionId}
              >
                Add
              </Button>
            </div>
          </div>
        )}

        {companionMode === 'new' && (
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={newCompanionFirstName}
                onChange={(e) => setNewCompanionFirstName(e.target.value)}
                placeholder="First name *"
                className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              />
              <input
                type="text"
                value={newCompanionLastName}
                onChange={(e) => setNewCompanionLastName(e.target.value)}
                placeholder="Last name *"
                className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              />
              <input
                type="text"
                value={newCompanionPhone}
                onChange={(e) => setNewCompanionPhone(e.target.value)}
                placeholder="Phone *"
                className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex justify-end">
              <Button type="button" size="sm" variant="secondary" onClick={handleAddNewCompanion}>
                Add Companion
              </Button>
            </div>
          </div>
        )}
      </section>
    </SlideOverDrawer>
  );
};
