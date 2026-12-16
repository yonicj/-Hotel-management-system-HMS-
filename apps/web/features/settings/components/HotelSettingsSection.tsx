'use client';

import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Clock, Percent, Save, ShieldAlert } from 'lucide-react';
import { useToast } from '@ehms/ui';
import type { CancellationOrNoShowFeeType, HotelProfile } from '@ehms/api-client';
import { api, isApiClientError } from '@/lib/api-client';

const COMMON_TIMEZONES = [
  'Africa/Addis_Ababa',
  'Africa/Nairobi',
  'Africa/Cairo',
  'UTC',
];

export function HotelSettingsSection() {
  const queryClient = useQueryClient();
  const toast = useToast();

  const { data: hotel, isLoading } = useQuery<HotelProfile>({
    queryKey: ['hotel', 'me'],
    queryFn: () => api.hotel.getMyHotel(),
  });

  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [timezone, setTimezone] = useState('Africa/Addis_Ababa');
  const [currency, setCurrency] = useState('ETB');

  const [checkInTime, setCheckInTime] = useState('14:00');
  const [checkOutTime, setCheckOutTime] = useState('12:00');
  const [pendingHoldHours, setPendingHoldHours] = useState('24');
  const [goLiveDate, setGoLiveDate] = useState('');

  const [cancellationFreeHours, setCancellationFreeHours] = useState('24');
  const [cancellationFeeType, setCancellationFeeType] =
    useState<CancellationOrNoShowFeeType>('FIRST_NIGHT');
  const [cancellationFeeValue, setCancellationFeeValue] = useState('100');
  const [cancellationFeeTaxable, setCancellationFeeTaxable] = useState(true);

  const [noShowFeeType, setNoShowFeeType] =
    useState<CancellationOrNoShowFeeType>('FIRST_NIGHT');
  const [noShowFeeValue, setNoShowFeeValue] = useState('100');
  const [noShowFeeTaxable, setNoShowFeeTaxable] = useState(true);

  const [taxInclusivePricing, setTaxInclusivePricing] = useState(false);
  const [requireFiscalReceiptBeforeCheckout, setRequireFiscalReceiptBeforeCheckout] =
    useState(false);

  useEffect(() => {
    if (!hotel) return;
    setName(hotel.name || '');
    setAddress(hotel.address || '');
    setCity(hotel.city || '');
    setCountry(hotel.country || '');
    setPhone(hotel.phone || '');
    setEmail(hotel.email || '');
    setTimezone(hotel.timezone || 'Africa/Addis_Ababa');
    setCurrency(hotel.currency || 'ETB');
    setCheckInTime(hotel.checkInTime || '14:00');
    setCheckOutTime(hotel.checkOutTime || '12:00');
    setPendingHoldHours(String(hotel.pendingHoldHours ?? 24));
    setGoLiveDate(hotel.goLiveDate || '');
    setCancellationFreeHours(String(hotel.cancellationFreeHours ?? 24));
    setCancellationFeeType(
      (hotel.cancellationFeeType as CancellationOrNoShowFeeType) || 'FIRST_NIGHT'
    );
    setCancellationFeeValue(String(hotel.cancellationFeeValue ?? 100));
    setCancellationFeeTaxable(Boolean(hotel.cancellationFeeTaxable));
    setNoShowFeeType((hotel.noShowFeeType as CancellationOrNoShowFeeType) || 'FIRST_NIGHT');
    setNoShowFeeValue(String(hotel.noShowFeeValue ?? 100));
    setNoShowFeeTaxable(Boolean(hotel.noShowFeeTaxable));
    setTaxInclusivePricing(Boolean(hotel.taxInclusivePricing));
    setRequireFiscalReceiptBeforeCheckout(Boolean(hotel.requireFiscalReceiptBeforeCheckout));
  }, [hotel]);

  const updateMutation = useMutation({
    mutationFn: () =>
      api.hotel.updateMyHotel({
        name: name.trim(),
        address: address.trim(),
        city: city.trim(),
        country: country.trim(),
        phone: phone.trim(),
        email: email.trim(),
        timezone,
        currency: currency.trim().toUpperCase(),
        checkInTime,
        checkOutTime,
        pendingHoldHours: Number(pendingHoldHours),
        goLiveDate: goLiveDate.trim() ? goLiveDate.trim() : null,
        cancellationFreeHours: Number(cancellationFreeHours),
        cancellationFeeType,
        cancellationFeeValue: Number(cancellationFeeValue),
        cancellationFeeTaxable,
        noShowFeeType,
        noShowFeeValue: Number(noShowFeeValue),
        noShowFeeTaxable,
        taxInclusivePricing,
        requireFiscalReceiptBeforeCheckout,
      }),
    onSuccess: () => {
      toast.success('Hotel settings and policies updated.', 'Settings Saved');
      queryClient.invalidateQueries({ queryKey: ['hotel'] });
      queryClient.invalidateQueries({ queryKey: ['tax-rules'] });
    },
    onError: (err) => {
      const msg = isApiClientError(err) ? err.message : 'Unable to save hotel settings';
      toast.error(msg, 'Update Failed');
    },
  });

  if (isLoading) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-6 h-80 animate-pulse" />
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        updateMutation.mutate();
      }}
      className="space-y-6"
    >
      {/* 1. Hotel Profile */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
        <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
          <Building2 className="w-5 h-5 text-emerald-600" />
          <div>
            <h2 className="text-base font-bold text-slate-900">Hotel Profile & Localization</h2>
            <p className="text-xs text-slate-500">
              Printed on official A4 invoices, 80mm thermal receipts, and guest confirmations.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div className="sm:col-span-2">
            <label htmlFor="hotel-name" className="block text-xs font-semibold text-slate-700 mb-1">
              Hotel Name <span className="text-rose-500">*</span>
            </label>
            <input
              id="hotel-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>

          <div>
            <label htmlFor="hotel-currency" className="block text-xs font-semibold text-slate-700 mb-1">
              Primary Currency
            </label>
            <input
              id="hotel-currency"
              type="text"
              required
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl uppercase"
            />
          </div>

          <div className="sm:col-span-2">
            <label htmlFor="hotel-address" className="block text-xs font-semibold text-slate-700 mb-1">
              Street Address <span className="text-rose-500">*</span>
            </label>
            <input
              id="hotel-address"
              type="text"
              required
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>

          <div>
            <label htmlFor="hotel-timezone" className="block text-xs font-semibold text-slate-700 mb-1">
              Operational Timezone
            </label>
            <select
              id="hotel-timezone"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
            >
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="hotel-city" className="block text-xs font-semibold text-slate-700 mb-1">
              City
            </label>
            <input
              id="hotel-city"
              type="text"
              required
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>

          <div>
            <label htmlFor="hotel-country" className="block text-xs font-semibold text-slate-700 mb-1">
              Country
            </label>
            <input
              id="hotel-country"
              type="text"
              required
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>

          <div>
            <label htmlFor="hotel-phone" className="block text-xs font-semibold text-slate-700 mb-1">
              Phone
            </label>
            <input
              id="hotel-phone"
              type="tel"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>

          <div className="sm:col-span-2 lg:col-span-1">
            <label htmlFor="hotel-email" className="block text-xs font-semibold text-slate-700 mb-1">
              Hotel Email
            </label>
            <input
              id="hotel-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>
        </div>
      </section>

      {/* 2. Check-In / Check-Out & Pending Hold Hours */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
        <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
          <Clock className="w-5 h-5 text-emerald-600" />
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Stay Times & Pending Reservation Holds
            </h2>
            <p className="text-xs text-slate-500">
              Standard arrival/departure window and automatic expiry window for unconfirmed PENDING holds.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label htmlFor="hotel-checkin" className="block text-xs font-semibold text-slate-700 mb-1">
              Check-In Time (HH:mm)
            </label>
            <input
              id="hotel-checkin"
              type="time"
              required
              value={checkInTime}
              onChange={(e) => setCheckInTime(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>

          <div>
            <label htmlFor="hotel-checkout" className="block text-xs font-semibold text-slate-700 mb-1">
              Check-Out Time (HH:mm)
            </label>
            <input
              id="hotel-checkout"
              type="time"
              required
              value={checkOutTime}
              onChange={(e) => setCheckOutTime(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>

          <div>
            <label htmlFor="hotel-hold-hours" className="block text-xs font-semibold text-slate-700 mb-1">
              Pending Hold Expiry (Hours)
            </label>
            <input
              id="hotel-hold-hours"
              type="number"
              min={1}
              max={720}
              required
              value={pendingHoldHours}
              onChange={(e) => setPendingHoldHours(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
            <span className="text-[11px] text-slate-500 mt-1 block">
              New PENDING holds expire after {pendingHoldHours || 24} hours.
            </span>
          </div>

          <div>
            <label htmlFor="hotel-go-live-date" className="block text-xs font-semibold text-slate-700 mb-1">
              Night Audit Go-Live Date
            </label>
            <input
              id="hotel-go-live-date"
              type="date"
              value={goLiveDate}
              onChange={(e) => setGoLiveDate(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
            <span className="text-[11px] text-slate-500 mt-1 block">
              First sequential night audit date if no prior completed audit exists.
            </span>
          </div>
        </div>
      </section>

      {/* 3. Cancellation & No-Show Policies */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-5">
        <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
          <ShieldAlert className="w-5 h-5 text-emerald-600" />
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Cancellation & No-Show Fee Policies
            </h2>
            <p className="text-xs text-slate-500">
              Controls automated fee postings on late cancellations and night-audit no-shows.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Cancellation Policy */}
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
            <div className="text-xs font-bold text-slate-900 uppercase tracking-wider">
              Cancellation Policy
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="cancel-free-hrs" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Free Cancel Window (hrs)
                </label>
                <input
                  id="cancel-free-hrs"
                  type="number"
                  min={0}
                  max={720}
                  value={cancellationFreeHours}
                  onChange={(e) => setCancellationFreeHours(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="cancel-fee-type" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Fee Basis
                </label>
                <select
                  id="cancel-fee-type"
                  value={cancellationFeeType}
                  onChange={(e) =>
                    setCancellationFeeType(e.target.value as CancellationOrNoShowFeeType)
                  }
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="FIRST_NIGHT">First Night</option>
                  <option value="PERCENT">Percent of Stay</option>
                </select>
              </div>
              <div>
                <label htmlFor="cancel-fee-val" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Value ({cancellationFeeType === 'PERCENT' ? '%' : '% of 1st night'})
                </label>
                <input
                  id="cancel-fee-val"
                  type="number"
                  min={0}
                  max={1000}
                  step="0.01"
                  value={cancellationFeeValue}
                  onChange={(e) => setCancellationFeeValue(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={cancellationFeeTaxable}
                onChange={(e) => setCancellationFeeTaxable(e.target.checked)}
                className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              Cancellation fees are taxable under active hotel tax rules
            </label>
          </div>

          {/* No-Show Policy */}
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
            <div className="text-xs font-bold text-slate-900 uppercase tracking-wider">
              No-Show Policy
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="noshow-fee-type" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Fee Basis
                </label>
                <select
                  id="noshow-fee-type"
                  value={noShowFeeType}
                  onChange={(e) =>
                    setNoShowFeeType(e.target.value as CancellationOrNoShowFeeType)
                  }
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="FIRST_NIGHT">First Night</option>
                  <option value="PERCENT">Percent of Stay</option>
                </select>
              </div>
              <div>
                <label htmlFor="noshow-fee-val" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Value ({noShowFeeType === 'PERCENT' ? '%' : '% of 1st night'})
                </label>
                <input
                  id="noshow-fee-val"
                  type="number"
                  min={0}
                  max={1000}
                  step="0.01"
                  value={noShowFeeValue}
                  onChange={(e) => setNoShowFeeValue(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={noShowFeeTaxable}
                onChange={(e) => setNoShowFeeTaxable(e.target.checked)}
                className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              No-show fees are taxable under active hotel tax rules
            </label>
          </div>
        </div>
      </section>

      {/* 4. Pricing & Fiscal Switches */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
        <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
          <Percent className="w-5 h-5 text-emerald-600" />
          <div>
            <h2 className="text-base font-bold text-slate-900">Tax-Inclusive Pricing & Fiscal Controls</h2>
            <p className="text-xs text-slate-500">
              Choose whether room rates and service prices are entered tax-inclusive (gross) or tax-exclusive (net).
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <label className="flex items-start justify-between gap-4 rounded-xl border border-slate-200 p-4 cursor-pointer hover:bg-slate-50">
            <div>
              <div className="text-xs font-bold text-slate-900">Tax-Inclusive Pricing</div>
              <p className="text-xs text-slate-500 mt-0.5">
                When ON, entered room & service prices are treated as gross totals and back-solved into net + tax lines (e.g. 3,000.00 ETB gross → 2,500.00 net + 125.00 Lodging Tax + 375.00 VAT). Changes affect future charges only.
              </p>
            </div>
            <input
              type="checkbox"
              aria-label="Tax-Inclusive Pricing"
              checked={taxInclusivePricing}
              onChange={(e) => setTaxInclusivePricing(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
          </label>

          <label className="flex items-start justify-between gap-4 rounded-xl border border-slate-200 p-4 cursor-pointer hover:bg-slate-50">
            <div>
              <div className="text-xs font-bold text-slate-900">
                Require Fiscal Machine Receipt Before Check-Out
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Manual fiscal workflow switch (defaults to OFF).
              </p>
            </div>
            <input
              type="checkbox"
              aria-label="Require Fiscal Machine Receipt Before Check-Out"
              checked={requireFiscalReceiptBeforeCheckout}
              onChange={(e) => setRequireFiscalReceiptBeforeCheckout(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
          </label>
        </div>
      </section>

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={updateMutation.isPending}
          className="px-5 py-2.5 text-sm font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center gap-2 shadow-sm disabled:opacity-50"
        >
          <Save className="w-4 h-4" />
          {updateMutation.isPending ? 'Saving Settings...' : 'Save Hotel Settings'}
        </button>
      </div>
    </form>
  );
}
