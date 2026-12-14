'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BedDouble, BadgeCheck, UserPlus } from 'lucide-react';
import { SlideOverDrawer, useToast } from '@ehms/ui';
import { ActionButton as Button } from './ActionButton';
import type { GuestItem, RatePlanItem, RoomItem, RoomTypeItem } from '@ehms/api-client';
import { api } from '@/lib/api-client';
import {
  addDaysToDateStr,
  calculateNightsBetween,
  formatETB,
  formatFrontDeskError,
} from '@/features/front-desk/utils';

interface WalkInDrawerProps {
  isOpen: boolean;
  hotelToday: string;
  initialRoom?: { id: string; roomTypeId: string; roomNumber: string } | null;
  onClose: () => void;
}

export const WalkInDrawer: React.FC<WalkInDrawerProps> = ({
  isOpen,
  hotelToday,
  initialRoom,
  onClose,
}) => {
  const toast = useToast();
  const queryClient = useQueryClient();

  const [guestMode, setGuestMode] = useState<'new' | 'existing'>('new');
  const [guestSearch, setGuestSearch] = useState('');
  const [selectedGuestId, setSelectedGuestId] = useState('');

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [idType, setIdType] = useState('PASSPORT');
  const [idNumber, setIdNumber] = useState('');
  const [nationality, setNationality] = useState('Ethiopian');

  const [roomTypeId, setRoomTypeId] = useState('');
  const [roomId, setRoomId] = useState('');
  const [ratePlanId, setRatePlanId] = useState('');
  const [checkOutDate, setCheckOutDate] = useState(addDaysToDateStr(hotelToday, 1));
  const [adults, setAdults] = useState(1);
  const [children, setChildren] = useState(0);
  const [specialRequests, setSpecialRequests] = useState('');
  const [actionError, setActionError] = useState<{ title: string; message: string } | null>(null);

  const { data: roomTypes = [] } = useQuery<RoomTypeItem[]>({
    queryKey: ['room-types'],
    queryFn: () => api.roomTypes.getAll(),
    enabled: isOpen,
  });

  const { data: ratePlans = [] } = useQuery<RatePlanItem[]>({
    queryKey: ['rate-plans'],
    queryFn: () => api.ratePlans.getAll(),
    enabled: isOpen,
  });

  const { data: guestList } = useQuery({
    queryKey: ['guests', 'walk-in-search', guestSearch],
    queryFn: () => api.guests.getAll({ search: guestSearch || undefined, limit: 25 }),
    enabled: isOpen && guestMode === 'existing',
  });

  const { data: availableRooms = [], isLoading: isLoadingRooms } = useQuery<RoomItem[]>({
    queryKey: ['front-desk', 'walk-in-availability', hotelToday, checkOutDate, roomTypeId],
    queryFn: () =>
      api.rooms.getAvailability({
        checkInDate: hotelToday,
        checkOutDate,
        roomTypeId: roomTypeId || undefined,
      }),
    enabled: Boolean(isOpen && hotelToday && checkOutDate > hotelToday && roomTypeId),
  });

  const cleanAvailableRooms = useMemo(
    () => availableRooms.filter((r) => r.status === 'AVAILABLE'),
    [availableRooms]
  );

  useEffect(() => {
    if (!isOpen) return;
    setActionError(null);
    setCheckOutDate(addDaysToDateStr(hotelToday, 1));
    if (initialRoom) {
      setRoomTypeId(initialRoom.roomTypeId);
      setRoomId(initialRoom.id);
    } else if (roomTypes.length > 0 && !roomTypeId) {
      setRoomTypeId(roomTypes[0].id);
    }
  }, [isOpen, hotelToday, initialRoom, roomTypes, roomTypeId]);

  useEffect(() => {
    if (guestMode !== 'existing' || !selectedGuestId) return;
    const found = (guestList?.guests || []).find((g: GuestItem) => g.id === selectedGuestId);
    if (found) {
      setIdType((found.idType || '').toUpperCase() || 'PASSPORT');
      setIdNumber(found.idNumber || '');
      setNationality(found.nationality || '');
    }
  }, [guestMode, selectedGuestId, guestList]);

  useEffect(() => {
    if (!roomTypeId) return;
    if (cleanAvailableRooms.length > 0 && !cleanAvailableRooms.some((r) => r.id === roomId)) {
      setRoomId(cleanAvailableRooms[0].id);
    } else if (cleanAvailableRooms.length === 0) {
      setRoomId('');
    }
  }, [roomTypeId, cleanAvailableRooms, roomId]);

  const selectedRoomType = useMemo(
    () => roomTypes.find((rt) => rt.id === roomTypeId),
    [roomTypes, roomTypeId]
  );

  const matchingRatePlans = useMemo(
    () => ratePlans.filter((rp) => rp.roomTypeId === roomTypeId && rp.isActive),
    [ratePlans, roomTypeId]
  );

  const nights = calculateNightsBetween(hotelToday, checkOutDate);
  const nightlyRate = useMemo(() => {
    const plan = matchingRatePlans.find((p) => p.id === ratePlanId);
    if (plan) return Number(plan.rate);
    return Number(selectedRoomType?.baseRate ?? 0);
  }, [matchingRatePlans, ratePlanId, selectedRoomType]);

  const estimatedTotal = nights * nightlyRate;

  const missingVisitorFields = useMemo(() => {
    const missing: string[] = [];
    if (!idType.trim()) missing.push('ID Type');
    if (!idNumber.trim()) missing.push('ID Number');
    if (!nationality.trim()) missing.push('Nationality');
    return missing;
  }, [idType, idNumber, nationality]);

  const walkInMutation = useMutation({
    mutationFn: async () => {
      if (guestMode === 'existing') {
        if (!selectedGuestId) {
          throw new Error('Select a guest first.');
        }
        const existingGuest = (guestList?.guests || []).find(
          (g: GuestItem) => g.id === selectedGuestId
        );
        const needsGuestUpdate =
          !existingGuest ||
          idType.trim().toUpperCase() !== (existingGuest.idType || '').toUpperCase() ||
          idNumber.trim() !== (existingGuest.idNumber || '') ||
          nationality.trim() !== (existingGuest.nationality || '');

        if (needsGuestUpdate) {
          await api.guests.update(selectedGuestId, {
            idType: idType.trim().toUpperCase(),
            idNumber: idNumber.trim(),
            nationality: nationality.trim(),
          });
        }

        return api.frontDesk.walkIn({
          guestId: selectedGuestId,
          roomTypeId,
          roomId,
          checkOutDate,
          ratePlanId: ratePlanId || null,
          adults,
          children,
          specialRequests: specialRequests.trim() || null,
        });
      }

      return api.frontDesk.walkIn({
        guest: {
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          phone: phone.trim(),
          email: email.trim() || null,
          idType: idType.trim().toUpperCase(),
          idNumber: idNumber.trim(),
          nationality: nationality.trim(),
        },
        roomTypeId,
        roomId,
        checkOutDate,
        ratePlanId: ratePlanId || null,
        adults,
        children,
        specialRequests: specialRequests.trim() || null,
      });
    },
    onSuccess: (created) => {
      toast.success(
        `Walk-in checked into Room ${created?.room?.roomNumber || ''}. Folio opened & Night 1 posted.`,
        'Walk-In Check-In Complete'
      );
      queryClient.invalidateQueries({ queryKey: ['front-desk'] });
      queryClient.invalidateQueries({ queryKey: ['reservations'] });
      queryClient.invalidateQueries({ queryKey: ['rooms'] });
      onClose();
    },
    onError: (err) => {
      const formatted = formatFrontDeskError(err, 'Walk-in check-in failed');
      setActionError(formatted);
      toast.error(formatted.message, formatted.title);
    },
  });

  const isGuestReady =
    guestMode === 'existing'
      ? Boolean(selectedGuestId) && missingVisitorFields.length === 0
      : Boolean(firstName.trim() && lastName.trim() && phone.trim()) &&
        missingVisitorFields.length === 0;

  const canSubmit =
    isGuestReady &&
    Boolean(roomTypeId && roomId && checkOutDate > hotelToday) &&
    !walkInMutation.isPending;

  return (
    <SlideOverDrawer
      isOpen={isOpen}
      onClose={onClose}
      size="lg"
      title="Walk-In Check-In"
      description="Create reservation, open folio, post Night 1, and occupy a clean AVAILABLE room in one transaction."
      footer={
        <div className="w-full flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-600">
            Estimated stay total ({nights} night{nights === 1 ? '' : 's'}):{' '}
            <span className="font-bold text-slate-900">{formatETB(estimatedTotal)}</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose} disabled={walkInMutation.isPending}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => walkInMutation.mutate()}
              disabled={!canSubmit}
              isLoading={walkInMutation.isPending}
            >
              Check In Walk-In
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

      {/* Guest Section */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <UserPlus className="w-4 h-4 text-emerald-600" />
            Guest Profile
          </div>
          <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-50">
            <button
              type="button"
              onClick={() => setGuestMode('new')}
              className={`px-3 py-1 text-xs font-semibold rounded-md transition ${
                guestMode === 'new' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              New Guest
            </button>
            <button
              type="button"
              onClick={() => setGuestMode('existing')}
              className={`px-3 py-1 text-xs font-semibold rounded-md transition ${
                guestMode === 'existing' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Existing Guest
            </button>
          </div>
        </div>

        {guestMode === 'existing' ? (
          <div className="space-y-3">
            <input
              type="text"
              value={guestSearch}
              onChange={(e) => setGuestSearch(e.target.value)}
              placeholder="Search existing guest by name, phone, or ID..."
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            />
            <select
              value={selectedGuestId}
              onChange={(e) => setSelectedGuestId(e.target.value)}
              className="w-full px-3 py-2.5 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="">Select guest...</option>
              {(guestList?.guests || []).map((g: GuestItem) => (
                <option key={g.id} value={g.id}>
                  {g.firstName} {g.lastName} · {g.phone}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                First Name <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                placeholder="First name"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Last Name <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                placeholder="Last name"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Phone <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+2519..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Email (optional)
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="guest@example.com"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>
        )}

        {/* Visitor Register ID fields */}
        <div className="pt-3 border-t border-slate-100">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 mb-2">
            <BadgeCheck className="w-3.5 h-3.5 text-emerald-600" />
            Visitor Register Verification (Required)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                ID Type <span className="text-rose-500">*</span>
              </label>
              <select
                value={idType}
                onChange={(e) => setIdType(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value="PASSPORT">Passport</option>
                <option value="NATIONAL_ID">National ID</option>
                <option value="DRIVING_LICENSE">Driving License</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                ID Number <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={idNumber}
                onChange={(e) => setIdNumber(e.target.value)}
                placeholder="Document number"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Nationality <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={nationality}
                onChange={(e) => setNationality(e.target.value)}
                placeholder="Ethiopian"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>
        </div>
      </section>

      {/* Room & Dates Section */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
          <BedDouble className="w-4 h-4 text-emerald-600" />
          Stay & Room Selection
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Check-In Date</label>
            <input
              type="date"
              value={hotelToday}
              disabled
              className="w-full px-3 py-2 text-sm bg-slate-100 border border-slate-200 rounded-lg text-slate-600"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Check-Out Date <span className="text-rose-500">*</span>
            </label>
            <input
              type="date"
              min={addDaysToDateStr(hotelToday, 1)}
              value={checkOutDate}
              onChange={(e) => setCheckOutDate(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Room Type <span className="text-rose-500">*</span>
            </label>
            <select
              value={roomTypeId}
              onChange={(e) => {
                setRoomTypeId(e.target.value);
                setRatePlanId('');
              }}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="">Select room type...</option>
              {roomTypes.map((rt) => (
                <option key={rt.id} value={rt.id}>
                  {rt.name} — {formatETB(rt.baseRate)}/night (Max {rt.maxOccupancy})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Clean Room <span className="text-rose-500">*</span>
            </label>
            <select
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              disabled={isLoadingRooms}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="">
                {isLoadingRooms
                  ? 'Checking available rooms...'
                  : cleanAvailableRooms.length === 0
                  ? 'No AVAILABLE rooms for this type/dates'
                  : 'Select AVAILABLE room...'}
              </option>
              {cleanAvailableRooms.map((r) => (
                <option key={r.id} value={r.id}>
                  Room {r.roomNumber} ({r.status})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Rate Plan</label>
            <select
              value={ratePlanId}
              onChange={(e) => setRatePlanId(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="">Default Rack ({formatETB(selectedRoomType?.baseRate ?? 0)})</option>
              {matchingRatePlans.map((rp) => (
                <option key={rp.id} value={rp.id}>
                  {rp.name} ({formatETB(rp.rate)})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Adults</label>
            <input
              type="number"
              min={1}
              value={adults}
              onChange={(e) => setAdults(Math.max(1, Number(e.target.value) || 1))}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Children</label>
            <input
              type="number"
              min={0}
              value={children}
              onChange={(e) => setChildren(Math.max(0, Number(e.target.value) || 0))}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
        </div>

        {selectedRoomType && adults + children > selectedRoomType.maxOccupancy && (
          <div className="text-xs rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-amber-900">
            Party size ({adults + children}) exceeds {selectedRoomType.name} max occupancy of{' '}
            {selectedRoomType.maxOccupancy}. Choose a larger room type or reduce guest count.
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            Special Requests
          </label>
          <textarea
            rows={2}
            value={specialRequests}
            onChange={(e) => setSpecialRequests(e.target.value)}
            placeholder="Airport transfer, extra pillows, late breakfast..."
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
        </div>
      </section>
    </SlideOverDrawer>
  );
};
