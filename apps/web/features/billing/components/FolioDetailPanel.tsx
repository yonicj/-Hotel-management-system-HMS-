'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CheckCircle2,
  CreditCard,
  FileText,
  Lock,
  PlusCircle,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Wallet,
} from 'lucide-react';
import { ConfirmDialog, SlideOverDrawer, StatusPill, useToast } from '@ehms/ui';
import type {
  FolioChargeItem,
  FolioDetail,
  FolioPaymentItem,
  InvoiceItem,
} from '@ehms/api-client';
import { api } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';
import {
  ELECTRONIC_PAYMENT_METHODS,
  formatDateTime,
  formatDisplayDate,
  formatETB,
  formatPaymentMethodLabel,
  getBillingCapabilities,
  groupFolioCharges,
  MANUAL_CHARGE_TYPE_OPTIONS,
  parseBillingError,
  PAYMENT_METHOD_OPTIONS,
} from '@/features/billing/utils';

interface FolioDetailPanelProps {
  folioId: string;
  onUpdated?: () => void;
}

export function FolioDetailPanel({ folioId, onUpdated }: FolioDetailPanelProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const toast = useToast();
  const user = useAuthStore((s) => s.user);
  const caps = getBillingCapabilities(user);

  const [bannerError, setBannerError] = useState<{
    code?: string;
    title: string;
    message: string;
  } | null>(null);

  // ─── Post Charge Form State ────────────────────────────────────────────────
  const [showChargeForm, setShowChargeForm] = useState(false);
  const [chargeType, setChargeType] = useState<string>('FNB');
  const [chargeDesc, setChargeDesc] = useState('');
  const [chargeQty, setChargeQty] = useState<number>(1);
  const [chargeUnitPrice, setChargeUnitPrice] = useState('');
  const [chargeTaxable, setChargeTaxable] = useState(true);

  // ─── Record Payment Form State ─────────────────────────────────────────────
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<string>('CASH');
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentRef, setPaymentRef] = useState('');

  // ─── Reverse Charge Modal State ────────────────────────────────────────────
  const [reverseTarget, setReverseTarget] = useState<FolioChargeItem | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  // ─── Refund Modal State ────────────────────────────────────────────────────
  const [refundTarget, setRefundTarget] = useState<{
    payment: FolioPaymentItem;
    maxRefundable: number;
  } | null>(null);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundMethod, setRefundMethod] = useState<string>('CASH');
  const [refundRef, setRefundRef] = useState('');
  const [refundReason, setRefundReason] = useState('');

  // ─── Issue Invoice Drawer State ────────────────────────────────────────────
  const [isIssueInvoiceOpen, setIsIssueInvoiceOpen] = useState(false);
  const [buyerName, setBuyerName] = useState('');
  const [buyerTin, setBuyerTin] = useState('');
  const [fiscalReceiptNumber, setFiscalReceiptNumber] = useState('');

  // ─── Close Folio Confirm / Override State ──────────────────────────────────
  const [isCloseDialogOpen, setIsCloseDialogOpen] = useState(false);
  const [overrideBalance, setOverrideBalance] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');

  useEffect(() => {
    setBannerError(null);
    setShowChargeForm(false);
    setShowPaymentForm(false);
    setReverseTarget(null);
    setRefundTarget(null);
    setIsIssueInvoiceOpen(false);
    setIsCloseDialogOpen(false);
    setOverrideBalance(false);
    setOverrideReason('');
  }, [folioId]);

  const {
    data: folio,
    isLoading,
    isFetching,
    refetch,
  } = useQuery<FolioDetail>({
    queryKey: ['billing', 'folio', folioId],
    queryFn: () => api.billing.getFolio(folioId),
    enabled: Boolean(folioId),
  });

  const { data: currentShift } = useQuery({
    queryKey: ['cashier-shifts', 'current'],
    queryFn: () => api.cashierShifts.getCurrent(),
  });

  const primaryGuest = folio?.reservation?.reservationGuests?.[0]?.guest;
  const guestFullName = primaryGuest
    ? `${primaryGuest.firstName} ${primaryGuest.lastName}`.trim()
    : 'Guest';

  useEffect(() => {
    if (folio && !buyerName) {
      setBuyerName(guestFullName);
    }
  }, [folio, guestFullName, buyerName]);

  const groupedCharges = useMemo(
    () => groupFolioCharges(folio?.charges ?? []),
    [folio?.charges]
  );

  const refundedPerPayment = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of folio?.refunds ?? []) {
      if (r.status === 'FAILED') continue;
      map.set(r.paymentId, (map.get(r.paymentId) ?? 0) + Number(r.amount || 0));
    }
    return map;
  }, [folio?.refunds]);

  const activeInvoice = useMemo(
    () => folio?.invoices?.find((inv) => inv.type === 'INVOICE') ?? null,
    [folio?.invoices]
  );

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['billing'] });
    queryClient.invalidateQueries({ queryKey: ['invoices'] });
    queryClient.invalidateQueries({ queryKey: ['cashier-shifts'] });
    queryClient.invalidateQueries({ queryKey: ['front-desk'] });
    onUpdated?.();
  };

  // ─── Mutations ─────────────────────────────────────────────────────────────
  const addChargeMutation = useMutation({
    mutationFn: () =>
      api.billing.addCharge(folioId, {
        chargeType,
        description: chargeDesc.trim(),
        quantity: chargeQty,
        unitPrice: Number(chargeUnitPrice),
        taxable: chargeTaxable,
      }),
    onSuccess: () => {
      setBannerError(null);
      setChargeDesc('');
      setChargeQty(1);
      setChargeUnitPrice('');
      setShowChargeForm(false);
      toast.success('Charge and applicable taxes posted to folio.', 'Charge Posted');
      invalidateAll();
    },
    onError: (err) => {
      const parsed = parseBillingError(err, 'Unable to post charge');
      setBannerError(parsed);
      toast.error(parsed.message, parsed.title);
    },
  });

  const reverseChargeMutation = useMutation({
    mutationFn: () =>
      api.billing.reverseCharge(folioId, reverseTarget!.id, {
        reason: reverseReason.trim(),
      }),
    onSuccess: () => {
      setBannerError(null);
      setReverseTarget(null);
      setReverseReason('');
      toast.success(
        'Negative reversal entry (and tax reversals) created on folio.',
        'Charge Reversed'
      );
      invalidateAll();
    },
    onError: (err) => {
      const parsed = parseBillingError(err, 'Unable to reverse charge');
      setBannerError(parsed);
      toast.error(parsed.message, parsed.title);
    },
  });

  const addPaymentMutation = useMutation({
    mutationFn: () =>
      api.billing.addPayment(folioId, {
        amount: Number(paymentAmount),
        method: paymentMethod,
        ...(ELECTRONIC_PAYMENT_METHODS.has(paymentMethod) && paymentRef.trim()
          ? { referenceNumber: paymentRef.trim() }
          : {}),
      }),
    onSuccess: (created) => {
      setBannerError(null);
      setPaymentAmount('');
      setPaymentRef('');
      setShowPaymentForm(false);
      toast.success(
        `Recorded ${formatETB(created.amount)} via ${formatPaymentMethodLabel(created.method)}.`,
        'Payment Recorded'
      );
      if (Array.isArray(created.warnings) && created.warnings.length > 0) {
        created.warnings.forEach((w) => {
          toast.warning(w, 'Duplicate Reference Check');
        });
      }
      invalidateAll();
    },
    onError: (err) => {
      const parsed = parseBillingError(err, 'Unable to record payment');
      setBannerError(parsed);
      toast.error(parsed.message, parsed.title);
    },
  });

  const addRefundMutation = useMutation({
    mutationFn: () =>
      api.billing.addRefund(folioId, {
        paymentId: refundTarget!.payment.id,
        amount: Number(refundAmount),
        method: refundMethod,
        reason: refundReason.trim(),
        ...(ELECTRONIC_PAYMENT_METHODS.has(refundMethod) && refundRef.trim()
          ? { referenceNumber: refundRef.trim() }
          : {}),
      }),
    onSuccess: (refund) => {
      setBannerError(null);
      setRefundTarget(null);
      setRefundAmount('');
      setRefundRef('');
      setRefundReason('');
      toast.success(
        `Refund of ${formatETB(refund.amount)} recorded against payment.`,
        'Refund Recorded'
      );
      invalidateAll();
    },
    onError: (err) => {
      const parsed = parseBillingError(err, 'Unable to record refund');
      setBannerError(parsed);
      toast.error(parsed.message, parsed.title);
    },
  });

  const issueInvoiceMutation = useMutation({
    mutationFn: (): Promise<InvoiceItem> =>
      api.invoices.issueForFolio(folioId, {
        ...(buyerName.trim() ? { buyerName: buyerName.trim() } : {}),
        ...(buyerTin.trim() ? { buyerTin: buyerTin.trim() } : {}),
        ...(fiscalReceiptNumber.trim()
          ? { fiscalReceiptNumber: fiscalReceiptNumber.trim() }
          : {}),
      }),
    onSuccess: (inv) => {
      setBannerError(null);
      setIsIssueInvoiceOpen(false);
      setBuyerTin('');
      setFiscalReceiptNumber('');
      toast.success(`Invoice ${inv.invoiceNumber} issued successfully.`, 'Invoice Issued');
      invalidateAll();
      router.push(`/invoices/${inv.id}`);
    },
    onError: (err) => {
      const parsed = parseBillingError(err, 'Unable to issue invoice');
      setBannerError(parsed);
      toast.error(parsed.message, parsed.title);
    },
  });

  const closeFolioMutation = useMutation({
    mutationFn: () =>
      api.billing.closeFolio(folioId, {
        ...(overrideBalance ? { overrideBalance: true, overrideReason: overrideReason.trim() } : {}),
      }),
    onSuccess: () => {
      setBannerError(null);
      setIsCloseDialogOpen(false);
      setOverrideBalance(false);
      setOverrideReason('');
      toast.success('Folio closed and locked for edits.', 'Folio Closed');
      invalidateAll();
    },
    onError: (err) => {
      const parsed = parseBillingError(err, 'Unable to close folio');
      setBannerError(parsed);
      toast.error(parsed.message, parsed.title);
    },
  });

  if (isLoading) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4 animate-pulse">
        <div className="h-7 w-1/3 bg-slate-200 rounded" />
        <div className="grid grid-cols-4 gap-3">
          <div className="h-16 bg-slate-100 rounded-xl" />
          <div className="h-16 bg-slate-100 rounded-xl" />
          <div className="h-16 bg-slate-100 rounded-xl" />
          <div className="h-16 bg-slate-100 rounded-xl" />
        </div>
        <div className="h-48 bg-slate-100 rounded-xl" />
      </div>
    );
  }

  if (!folio) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center">
        <Receipt className="w-10 h-10 text-slate-300 mx-auto mb-2" />
        <p className="text-sm font-semibold text-slate-800">Folio could not be loaded</p>
        <p className="text-xs text-slate-500 mt-1">Select another folio from the list or refresh.</p>
      </div>
    );
  }

  const isOpen = folio.status === 'OPEN';
  const netBalance = Number(folio.balance ?? 0);
  const needsBalanceOverride = Math.abs(netBalance) > 0.001;

  return (
    <div className="space-y-5">
      {/* Header & Top Action Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-xl font-bold font-mono text-slate-900">{folio.folioNumber}</h2>
              <StatusPill status={folio.status} />
              {folio.reservation?.status && <StatusPill status={folio.reservation.status} size="sm" />}
            </div>
            <div className="text-xs text-slate-600 mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>
                Guest: <strong className="text-slate-900">{guestFullName}</strong>
              </span>
              {folio.reservation?.confirmationNumber && (
                <span>
                  Confirmation:{' '}
                  <strong className="font-mono text-slate-800">
                    {folio.reservation.confirmationNumber}
                  </strong>
                </span>
              )}
              {folio.reservation?.room?.roomNumber && (
                <span>
                  Room <strong className="text-slate-900">{folio.reservation.room.roomNumber}</strong>
                  {folio.reservation.roomType?.name ? ` (${folio.reservation.roomType.name})` : ''}
                </span>
              )}
              {folio.reservation?.checkInDate && (
                <span>
                  Stay: {formatDisplayDate(folio.reservation.checkInDate)} →{' '}
                  {formatDisplayDate(folio.reservation.checkOutDate)}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => refetch()}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} />
              Refresh
            </button>

            {activeInvoice ? (
              <Link
                href={`/invoices/${activeInvoice.id}`}
                className="px-3.5 py-2 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl hover:bg-emerald-100 inline-flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                View {activeInvoice.invoiceNumber}
              </Link>
            ) : (
              caps.canCreateBilling && (
                <button
                  type="button"
                  onClick={() => {
                    setBuyerName(guestFullName);
                    setIsIssueInvoiceOpen(true);
                  }}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-xl inline-flex items-center gap-1.5 shadow-sm"
                >
                  <FileText className="w-3.5 h-3.5" />
                  Issue Invoice
                </button>
              )
            )}

            {isOpen && caps.canCloseFolio && (
              <button
                type="button"
                onClick={() => {
                  setOverrideBalance(false);
                  setOverrideReason('');
                  setIsCloseDialogOpen(true);
                }}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl inline-flex items-center gap-1.5"
              >
                <Lock className="w-3.5 h-3.5" />
                Close Folio
              </button>
            )}
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
          <div className="rounded-xl bg-slate-50 border border-slate-200/70 px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-slate-500">Total Charges & Taxes</div>
            <div className="text-sm font-bold text-slate-900 mt-0.5 tabular-nums">
              {formatETB(folio.totalCharges)}
            </div>
          </div>
          <div className="rounded-xl bg-emerald-50/70 border border-emerald-200/70 px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-emerald-700">Payments Collected</div>
            <div className="text-sm font-bold text-emerald-800 mt-0.5 tabular-nums">
              {formatETB(folio.totalPayments)}
            </div>
          </div>
          <div className="rounded-xl bg-amber-50/70 border border-amber-200/70 px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-amber-800">Refunds Issued</div>
            <div className="text-sm font-bold text-amber-900 mt-0.5 tabular-nums">
              {formatETB(folio.totalRefunds)}
            </div>
          </div>
          <div
            className={`rounded-xl border px-3.5 py-2.5 ${
              Math.abs(netBalance) > 0.001
                ? 'bg-rose-50 border-rose-200'
                : 'bg-emerald-50 border-emerald-200'
            }`}
          >
            <div
              className={`text-[11px] font-medium ${
                Math.abs(netBalance) > 0.001 ? 'text-rose-700' : 'text-emerald-700'
              }`}
            >
              {netBalance < -0.001 ? 'Refund Due to Guest' : 'Net Balance Due'}
            </div>
            <div
              className={`text-sm font-bold mt-0.5 tabular-nums ${
                Math.abs(netBalance) > 0.001 ? 'text-rose-800' : 'text-emerald-800'
              }`}
            >
              {formatETB(netBalance)}
            </div>
          </div>
        </div>

        {/* Closed Folio Notice */}
        {!isOpen && (
          <div
            role="status"
            className="rounded-xl bg-slate-100 border border-slate-300 px-4 py-3 flex items-start gap-3 text-xs text-slate-700"
          >
            <Lock className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-slate-900">Closed Folio — Ledger Is Immutable</div>
              <p className="mt-0.5">
                This folio is closed. New charges, reversals, payments, and refunds are blocked. For
                post-close billing corrections, issue a Credit Note on the associated invoice.
              </p>
            </div>
          </div>
        )}

        {/* Contextual Server Error Banner (SHIFT_REQUIRED / BALANCE_DUE / CLOSED_FOLIO) */}
        {bannerError && (
          <div
            role="alert"
            aria-live="polite"
            className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 flex flex-wrap items-start justify-between gap-3 text-xs text-rose-900"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">{bannerError.title}</div>
                <p className="mt-0.5 text-rose-800">{bannerError.message}</p>
              </div>
            </div>
            {bannerError.code === 'SHIFT_REQUIRED' && (
              <Link
                href="/cashier"
                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold inline-flex items-center gap-1"
              >
                Open Cashier Shift <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            )}
          </div>
        )}

        {/* Quick Actions Strip for Open Folios */}
        {isOpen && caps.canCreateBilling && (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowChargeForm((v) => !v);
                  setShowPaymentForm(false);
                }}
                className="px-3.5 py-2 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center gap-1.5 shadow-sm"
              >
                <PlusCircle className="w-3.5 h-3.5" />
                Post Charge
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowPaymentForm((v) => !v);
                  setShowChargeForm(false);
                  if (!paymentAmount && netBalance > 0) {
                    setPaymentAmount(netBalance.toFixed(2));
                  }
                }}
                className="px-3.5 py-2 text-xs font-semibold rounded-xl bg-white border border-emerald-300 text-emerald-800 hover:bg-emerald-50 inline-flex items-center gap-1.5"
              >
                <CreditCard className="w-3.5 h-3.5" />
                Record Payment
              </button>
            </div>

            <div className="text-xs flex items-center gap-2">
              <Wallet className="w-3.5 h-3.5 text-slate-400" />
              {currentShift ? (
                <span className="text-emerald-700 font-medium">
                  Cashier shift OPEN (Expected cash: {formatETB(currentShift.expectedCash ?? 0)})
                </span>
              ) : (
                <span className="text-amber-700 font-medium">
                  No open cashier shift —{' '}
                  <Link href="/cashier" className="underline hover:text-amber-900">
                    open shift
                  </Link>{' '}
                  for cash payments
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Inline Post Charge Form */}
      {isOpen && showChargeForm && caps.canCreateBilling && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            addChargeMutation.mutate();
          }}
          className="bg-white rounded-2xl border border-emerald-200 shadow-sm p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">Post Charge to {folio.folioNumber}</h3>
            <button
              type="button"
              onClick={() => setShowChargeForm(false)}
              className="text-xs text-slate-500 hover:text-slate-800"
            >
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label htmlFor="folio-charge-type" className="block text-xs font-semibold text-slate-700 mb-1">
                Category <span aria-hidden="true">*</span>
              </label>
              <select
                id="folio-charge-type"
                value={chargeType}
                onChange={(e) => setChargeType(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
              >
                {MANUAL_CHARGE_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="folio-charge-desc" className="block text-xs font-semibold text-slate-700 mb-1">
                Description <span aria-hidden="true">*</span>
              </label>
              <input
                id="folio-charge-desc"
                type="text"
                required
                value={chargeDesc}
                onChange={(e) => setChargeDesc(e.target.value)}
                placeholder="e.g. Traditional Ethiopian Coffee & Snacks"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="folio-charge-qty" className="block text-xs font-semibold text-slate-700 mb-1">
                  Qty <span aria-hidden="true">*</span>
                </label>
                <input
                  id="folio-charge-qty"
                  type="number"
                  min={1}
                  required
                  value={chargeQty}
                  onChange={(e) => setChargeQty(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="folio-charge-price" className="block text-xs font-semibold text-slate-700 mb-1">
                  Unit ETB <span aria-hidden="true">*</span>
                </label>
                <input
                  id="folio-charge-price"
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={chargeUnitPrice}
                  onChange={(e) => setChargeUnitPrice(e.target.value)}
                  placeholder="0.00"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={chargeTaxable}
                onChange={(e) => setChargeTaxable(e.target.checked)}
                className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              Subject to hotel tax rules (automatically adds child tax lines)
            </label>
            <button
              type="submit"
              disabled={addChargeMutation.isPending || !chargeDesc.trim() || !(Number(chargeUnitPrice) > 0)}
              className="px-4 py-2 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
            >
              {addChargeMutation.isPending ? 'Posting...' : 'Post Charge'}
            </button>
          </div>
        </form>
      )}

      {/* Inline Record Payment Form */}
      {isOpen && showPaymentForm && caps.canCreateBilling && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            addPaymentMutation.mutate();
          }}
          className="bg-white rounded-2xl border border-emerald-200 shadow-sm p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">Record Payment on {folio.folioNumber}</h3>
            <button
              type="button"
              onClick={() => setShowPaymentForm(false)}
              className="text-xs text-slate-500 hover:text-slate-800"
            >
              Cancel
            </button>
          </div>

          {paymentMethod === 'CASH' && !currentShift && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs text-amber-900">
              <span>
                <strong>SHIFT_REQUIRED:</strong> You do not have an open cashier shift. CASH payments
                require an open shift.
              </span>
              <Link
                href="/cashier"
                className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-semibold hover:bg-amber-700 shrink-0"
              >
                Open Shift →
              </Link>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="folio-pay-method" className="block text-xs font-semibold text-slate-700 mb-1">
                Payment Method <span aria-hidden="true">*</span>
              </label>
              <select
                id="folio-pay-method"
                value={paymentMethod}
                onChange={(e) => {
                  setPaymentMethod(e.target.value);
                  if (!ELECTRONIC_PAYMENT_METHODS.has(e.target.value)) {
                    setPaymentRef('');
                  }
                }}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
              >
                {PAYMENT_METHOD_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="folio-pay-amount" className="text-xs font-semibold text-slate-700">
                  Amount (ETB) <span aria-hidden="true">*</span>
                </label>
                {netBalance > 0 && (
                  <button
                    type="button"
                    onClick={() => setPaymentAmount(netBalance.toFixed(2))}
                    className="text-[11px] font-semibold text-emerald-700 hover:underline"
                  >
                    Fill balance
                  </button>
                )}
              </div>
              <input
                id="folio-pay-amount"
                type="number"
                min="0.01"
                step="0.01"
                required
                value={paymentAmount}
                onChange={(e) => setPaymentAmount(e.target.value)}
                placeholder="0.00"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>

            {ELECTRONIC_PAYMENT_METHODS.has(paymentMethod) && (
              <div>
                <label htmlFor="folio-pay-ref" className="block text-xs font-semibold text-slate-700 mb-1">
                  Reference Number ({formatPaymentMethodLabel(paymentMethod)}){' '}
                  <span className="text-rose-500">*</span>
                </label>
                <input
                  id="folio-pay-ref"
                  type="text"
                  required
                  value={paymentRef}
                  onChange={(e) => setPaymentRef(e.target.value)}
                  placeholder="Transaction / Receipt reference"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
            )}
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={
                addPaymentMutation.isPending ||
                !(Number(paymentAmount) > 0) ||
                (ELECTRONIC_PAYMENT_METHODS.has(paymentMethod) && !paymentRef.trim())
              }
              className="px-4 py-2 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
            >
              {addPaymentMutation.isPending ? 'Recording...' : 'Record Payment'}
            </button>
          </div>
        </form>
      )}

      {/* Itemised Charges & Grouped Child Tax Lines */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Itemised Charges & Taxes</h3>
            <p className="text-[11px] text-slate-500">
              Child tax lines (Lodging Tax, VAT) appear indented under their source charge. Ledger rows
              are append-only.
            </p>
          </div>
          <span className="text-xs font-semibold text-slate-600">
            {groupedCharges.length} charge group{groupedCharges.length === 1 ? '' : 's'}
          </span>
        </div>

        {groupedCharges.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No charges posted on this folio yet. Post a charge above or check in the guest.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/40 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="px-5 py-2.5">Description</th>
                  <th className="px-3 py-2.5">Type</th>
                  <th className="px-3 py-2.5">Business Date</th>
                  <th className="px-3 py-2.5 text-right">Qty × Unit</th>
                  <th className="px-3 py-2.5 text-right">Amount</th>
                  <th className="px-5 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {groupedCharges.map(({ charge, childTaxes, grossAmount, isReversed, isReversal }) => (
                  <React.Fragment key={charge.id}>
                    <tr className={isReversal ? 'bg-rose-50/30' : 'hover:bg-slate-50/60'}>
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`font-semibold ${
                              isReversed ? 'line-through text-slate-400' : 'text-slate-900'
                            }`}
                          >
                            {charge.description}
                          </span>
                          {isReversed && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold">
                              REVERSED
                            </span>
                          )}
                          {isReversal && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-semibold">
                              REVERSAL
                            </span>
                          )}
                        </div>
                        {childTaxes.length > 0 && (
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Net {formatETB(charge.amount)} · Gross incl. tax{' '}
                            <strong className="text-slate-700">{formatETB(grossAmount)}</strong>
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3 text-slate-600 font-medium">{charge.chargeType}</td>
                      <td className="px-3 py-3 text-slate-600">
                        {formatDisplayDate(charge.businessDate || charge.postedAt)}
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums text-slate-600">
                        {charge.quantity} × {formatETB(charge.unitPrice)}
                      </td>
                      <td
                        className={`px-3 py-3 text-right font-semibold tabular-nums whitespace-nowrap ${
                          Number(charge.amount) < 0 ? 'text-rose-700' : 'text-slate-900'
                        }`}
                      >
                        {formatETB(charge.amount)}
                      </td>
                      <td className="px-5 py-3 text-right">
                        {isOpen &&
                          caps.canReverseCharge &&
                          !isReversal &&
                          !isReversed &&
                          charge.chargeType !== 'TAX' && (
                            <button
                              type="button"
                              onClick={() => {
                                setReverseTarget(charge);
                                setReverseReason('');
                              }}
                              className="px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 inline-flex items-center gap-1"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Reverse
                            </button>
                          )}
                      </td>
                    </tr>
                    {childTaxes.map((tax) => (
                      <tr key={tax.id} className="bg-slate-50/50 text-slate-600">
                        <td className="pl-10 pr-5 py-2">
                          <span className="text-slate-400 mr-1.5">↳</span>
                          <span>{tax.description}</span>
                        </td>
                        <td className="px-3 py-2 text-[11px]">TAX</td>
                        <td className="px-3 py-2 text-[11px]">
                          {formatDisplayDate(tax.businessDate || tax.postedAt)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-[11px]">
                          {tax.quantity} × {formatETB(tax.unitPrice)}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-medium tabular-nums whitespace-nowrap ${
                            Number(tax.amount) < 0 ? 'text-rose-700' : 'text-slate-700'
                          }`}
                        >
                          {formatETB(tax.amount)}
                        </td>
                        <td className="px-5 py-2 text-right text-[10px] text-slate-400">
                          {Number(tax.amount) < 0 ? 'Tax reversed' : 'Auto-tax'}
                        </td>
                      </tr>
                    ))}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Payments & Refunds Two-Column Ledger */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Payments */}
        <section className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">Payments ({folio.payments.length})</h3>
            <span className="text-xs font-bold text-emerald-700 tabular-nums">
              {formatETB(folio.totalPayments)}
            </span>
          </div>
          {folio.payments.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No payments recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {folio.payments.map((pay) => {
                const refundedSoFar = refundedPerPayment.get(pay.id) ?? 0;
                const maxRefundable = Math.max(
                  0,
                  Number((Number(pay.amount || 0) - refundedSoFar).toFixed(2))
                );

                return (
                  <div key={pay.id} className="px-5 py-3.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-bold text-slate-900">
                          {formatPaymentMethodLabel(pay.method)}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-semibold border border-emerald-200">
                          {pay.status}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {formatDateTime(pay.processedAt)}
                        {pay.referenceNumber ? ` · Ref: ${pay.referenceNumber}` : ''}
                      </div>
                      {refundedSoFar > 0 && (
                        <div className="text-[11px] text-amber-700 mt-0.5">
                          Refunded: {formatETB(refundedSoFar)} · Remaining refundable:{' '}
                          {formatETB(maxRefundable)}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <span className="text-xs font-bold text-emerald-700 tabular-nums">
                        {formatETB(pay.amount)}
                      </span>
                      {isOpen &&
                        caps.canRefundPayment &&
                        pay.status === 'COMPLETED' &&
                        maxRefundable > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setRefundTarget({ payment: pay, maxRefundable });
                              setRefundAmount(maxRefundable.toFixed(2));
                              setRefundMethod(pay.method);
                              setRefundRef('');
                              setRefundReason('');
                            }}
                            className="px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-amber-300 text-amber-800 hover:bg-amber-50"
                          >
                            Refund
                          </button>
                        )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Refunds & Linked Invoices */}
        <div className="space-y-5">
          <section className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Refunds ({folio.refunds.length})</h3>
              <span className="text-xs font-bold text-amber-800 tabular-nums">
                {formatETB(folio.totalRefunds)}
              </span>
            </div>
            {folio.refunds.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No refunds recorded on this folio.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {folio.refunds.map((ref) => (
                  <div key={ref.id} className="px-5 py-3 flex items-start justify-between gap-3">
                    <div>
                      <div className="text-xs font-bold text-slate-900">
                        {formatPaymentMethodLabel(ref.method)}
                        {ref.referenceNumber ? ` · Ref: ${ref.referenceNumber}` : ''}
                      </div>
                      <div className="text-[11px] text-slate-600 mt-0.5">Reason: {ref.reason}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {formatDateTime(ref.processedAt)}
                      </div>
                    </div>
                    <span className="text-xs font-bold text-amber-800 tabular-nums whitespace-nowrap">
                      +{formatETB(ref.amount)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Invoices & Credit Notes Issued on this Folio */}
          <section className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                Invoices & Credit Notes ({folio.invoices?.length ?? 0})
              </h3>
              <Link href="/invoices" className="text-xs font-semibold text-emerald-700 hover:underline">
                All Invoices →
              </Link>
            </div>
            {!folio.invoices || folio.invoices.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No invoice issued for this folio yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {folio.invoices.map((inv) => (
                  <Link
                    key={inv.id}
                    href={`/invoices/${inv.id}`}
                    className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-slate-50 transition"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-slate-900">
                          {inv.invoiceNumber}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            inv.type === 'CREDIT_NOTE'
                              ? 'bg-rose-50 text-rose-700 border border-rose-200'
                              : 'bg-blue-50 text-blue-700 border border-blue-200'
                          }`}
                        >
                          {inv.type === 'CREDIT_NOTE' ? 'Credit Note' : 'Invoice'}
                        </span>
                        {inv.fiscalReceiptNumber && (
                          <span className="text-[10px] text-emerald-700 font-medium">
                            Fiscal #{inv.fiscalReceiptNumber}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Issued {formatDateTime(inv.issuedAt)}
                      </div>
                    </div>
                    <span className="text-xs font-bold text-slate-900 tabular-nums">
                      {formatETB(inv.totalAmount)}
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Reverse Charge Drawer */}
      <SlideOverDrawer
        isOpen={Boolean(reverseTarget)}
        onClose={() => setReverseTarget(null)}
        title="Reverse Folio Charge"
        description="Creates an immutable negative offsetting entry (plus child tax reversals)."
        size="sm"
      >
        {reverseTarget && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              reverseChargeMutation.mutate();
            }}
            className="space-y-4"
          >
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-1 text-xs">
              <div className="font-bold text-slate-900">{reverseTarget.description}</div>
              <div className="text-slate-600">
                Type: {reverseTarget.chargeType} · Net Amount: {formatETB(reverseTarget.amount)}
              </div>
            </div>

            <div>
              <label htmlFor="reverse-reason" className="block text-xs font-semibold text-slate-700 mb-1">
                Reversal Reason <span className="text-rose-500">*</span>
              </label>
              <textarea
                id="reverse-reason"
                rows={3}
                required
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                placeholder="Explain why this charge is being reversed (recorded in audit log)..."
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setReverseTarget(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={reverseChargeMutation.isPending || !reverseReason.trim()}
                className="px-4 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-xl disabled:opacity-50"
              >
                {reverseChargeMutation.isPending ? 'Reversing...' : 'Confirm Reversal'}
              </button>
            </div>
          </form>
        )}
      </SlideOverDrawer>

      {/* Refund Drawer */}
      <SlideOverDrawer
        isOpen={Boolean(refundTarget)}
        onClose={() => setRefundTarget(null)}
        title="Record Payment Refund"
        description="Total refunds against a payment cannot exceed its original paid amount."
        size="sm"
      >
        {refundTarget && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              addRefundMutation.mutate();
            }}
            className="space-y-4"
          >
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-1 text-xs">
              <div className="font-bold text-slate-900">
                Original Payment: {formatPaymentMethodLabel(refundTarget.payment.method)} (
                {formatETB(refundTarget.payment.amount)})
              </div>
              <div className="text-slate-600">
                Max refundable: <strong>{formatETB(refundTarget.maxRefundable)}</strong>
              </div>
            </div>

            {refundMethod === 'CASH' && !currentShift && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2.5 text-xs text-amber-900">
                <strong>SHIFT_REQUIRED:</strong> Open a cashier shift at{' '}
                <Link href="/cashier" className="underline font-semibold">
                  /cashier
                </Link>{' '}
                before issuing a CASH refund.
              </div>
            )}

            <div>
              <label htmlFor="refund-amount" className="block text-xs font-semibold text-slate-700 mb-1">
                Refund Amount (ETB) <span className="text-rose-500">*</span>
              </label>
              <input
                id="refund-amount"
                type="number"
                min="0.01"
                max={refundTarget.maxRefundable}
                step="0.01"
                required
                value={refundAmount}
                onChange={(e) => setRefundAmount(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="refund-method" className="block text-xs font-semibold text-slate-700 mb-1">
                Refund Method <span className="text-rose-500">*</span>
              </label>
              <select
                id="refund-method"
                value={refundMethod}
                onChange={(e) => {
                  setRefundMethod(e.target.value);
                  if (!ELECTRONIC_PAYMENT_METHODS.has(e.target.value)) {
                    setRefundRef('');
                  }
                }}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
              >
                {PAYMENT_METHOD_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            {ELECTRONIC_PAYMENT_METHODS.has(refundMethod) && (
              <div>
                <label htmlFor="refund-ref" className="block text-xs font-semibold text-slate-700 mb-1">
                  Reference Number ({formatPaymentMethodLabel(refundMethod)}){' '}
                  <span className="text-rose-500">*</span>
                </label>
                <input
                  id="refund-ref"
                  type="text"
                  required
                  value={refundRef}
                  onChange={(e) => setRefundRef(e.target.value)}
                  placeholder="Transfer / refund reference"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
            )}

            <div>
              <label htmlFor="refund-reason" className="block text-xs font-semibold text-slate-700 mb-1">
                Refund Reason <span className="text-rose-500">*</span>
              </label>
              <textarea
                id="refund-reason"
                rows={3}
                required
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="Reason for refund (e.g. Early departure deposit return)..."
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  addRefundMutation.isPending ||
                  !(Number(refundAmount) > 0) ||
                  Number(refundAmount) > refundTarget.maxRefundable ||
                  !refundReason.trim() ||
                  (ELECTRONIC_PAYMENT_METHODS.has(refundMethod) && !refundRef.trim())
                }
                className="px-4 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-xl disabled:opacity-50"
              >
                {addRefundMutation.isPending ? 'Recording...' : 'Confirm Refund'}
              </button>
            </div>
          </form>
        )}
      </SlideOverDrawer>

      {/* Issue Invoice Drawer */}
      <SlideOverDrawer
        isOpen={isIssueInvoiceOpen}
        onClose={() => setIsIssueInvoiceOpen(false)}
        title={`Issue Invoice for ${folio.folioNumber}`}
        description="Generates a gap-free numbered invoice snapshot from non-reversed charges."
        size="sm"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            issueInvoiceMutation.mutate();
          }}
          className="space-y-4"
        >
          <div>
            <label htmlFor="inv-buyer-name" className="block text-xs font-semibold text-slate-700 mb-1">
              Buyer / Company Name
            </label>
            <input
              id="inv-buyer-name"
              type="text"
              value={buyerName}
              onChange={(e) => setBuyerName(e.target.value)}
              placeholder={guestFullName}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label htmlFor="inv-buyer-tin" className="block text-xs font-semibold text-slate-700 mb-1">
              Buyer TIN (Optional)
            </label>
            <input
              id="inv-buyer-tin"
              type="text"
              value={buyerTin}
              onChange={(e) => setBuyerTin(e.target.value)}
              placeholder="e.g. 0012345678"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label htmlFor="inv-fiscal-num" className="block text-xs font-semibold text-slate-700 mb-1">
              Fiscal Machine Receipt Number (Optional)
            </label>
            <input
              id="inv-fiscal-num"
              type="text"
              value={fiscalReceiptNumber}
              onChange={(e) => setFiscalReceiptNumber(e.target.value)}
              placeholder="Leave blank to record later (one-time lock)"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setIsIssueInvoiceOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={issueInvoiceMutation.isPending}
              className="px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl disabled:opacity-50"
            >
              {issueInvoiceMutation.isPending ? 'Issuing...' : 'Issue Official Invoice'}
            </button>
          </div>
        </form>
      </SlideOverDrawer>

      {/* Close Folio Confirm / Override Dialog */}
      <ConfirmDialog
        isOpen={isCloseDialogOpen}
        onClose={() => setIsCloseDialogOpen(false)}
        onConfirm={() => {
          if (needsBalanceOverride && (!overrideBalance || !overrideReason.trim())) {
            return;
          }
          closeFolioMutation.mutate();
        }}
        title={`Close ${folio.folioNumber}`}
        variant={needsBalanceOverride ? 'warning' : 'primary'}
        confirmText={closeFolioMutation.isPending ? 'Closing...' : 'Close Folio'}
        isLoading={closeFolioMutation.isPending}
        message={
          <div className="space-y-3">
            {needsBalanceOverride ? (
              <div className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-900 space-y-2">
                <div className="font-bold flex items-center gap-1.5">
                  <Ban className="w-4 h-4 text-rose-600" />
                  BALANCE_DUE: {formatETB(netBalance)}
                </div>
                <p>
                  Folios can only be closed at 0.00 ETB balance unless a Hotel Manager or Super Admin
                  records an audited balance override.
                </p>
              </div>
            ) : (
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-900 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Balance is settled at 0.00 ETB. Ready to close and lock folio.</span>
              </div>
            )}

            {needsBalanceOverride && caps.canManageOverrides && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 space-y-2 text-xs text-amber-950">
                <label className="flex items-center gap-2 font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={overrideBalance}
                    onChange={(e) => setOverrideBalance(e.target.checked)}
                    className="rounded border-amber-400 text-emerald-600 focus:ring-emerald-500"
                  />
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-700" />
                  Manager Balance Override (audit logged)
                </label>
                {overrideBalance && (
                  <textarea
                    rows={2}
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="Written override reason required..."
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-amber-300 rounded-lg"
                  />
                )}
              </div>
            )}
          </div>
        }
      />
    </div>
  );
}
