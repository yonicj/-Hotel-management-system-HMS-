'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  CheckCircle2,
  FileText,
  Lock,
  Printer,
  RotateCcw,
  ScrollText,
} from 'lucide-react';
import { SlideOverDrawer, useToast } from '@ehms/ui';
import type { InvoiceItem } from '@ehms/api-client';
import { api } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';
import {
  formatDateTime,
  formatDisplayDate,
  formatETB,
  formatPaymentMethodLabel,
  getBillingCapabilities,
  parseBillingError,
} from '@/features/billing/utils';

type PrintLayoutMode = 'a4' | '80mm';

export default function InvoiceDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const toast = useToast();
  const user = useAuthStore((s) => s.user);
  const caps = getBillingCapabilities(user);

  const invoiceId = params?.id;

  const [printMode, setPrintMode] = useState<PrintLayoutMode>('a4');

  // ─── Fiscal Receipt Lock Form State ────────────────────────────────────────
  const [fiscalReceiptInput, setFiscalReceiptInput] = useState('');
  const [fiscalMachineInput, setFiscalMachineInput] = useState('');
  const [eInvoiceIrnInput, setEInvoiceIrnInput] = useState('');

  // ─── Credit Note Modal State ───────────────────────────────────────────────
  const [isCreditModalOpen, setIsCreditModalOpen] = useState(false);
  const [creditMode, setCreditMode] = useState<'full' | 'selected'>('full');
  const [selectedLineIds, setSelectedLineIds] = useState<string[]>([]);
  const [creditReason, setCreditReason] = useState('');

  const { data: invoice, isLoading } = useQuery<InvoiceItem>({
    queryKey: ['invoices', 'detail', invoiceId],
    queryFn: () => api.invoices.getById(invoiceId!),
    enabled: Boolean(invoiceId),
  });

  const fiscalReceiptLocked = Boolean(invoice?.fiscalReceiptNumber);
  const hasAnyEditableFiscalField = Boolean(
    invoice &&
      (!invoice.fiscalReceiptNumber || !invoice.fiscalMachineId || !invoice.eInvoiceIrn)
  );

  const recordFiscalMutation = useMutation({
    mutationFn: () =>
      api.invoices.recordFiscal(invoiceId!, {
        ...(!invoice?.fiscalReceiptNumber && fiscalReceiptInput.trim()
          ? { fiscalReceiptNumber: fiscalReceiptInput.trim() }
          : {}),
        ...(!invoice?.fiscalMachineId && fiscalMachineInput.trim()
          ? { fiscalMachineId: fiscalMachineInput.trim() }
          : {}),
        ...(!invoice?.eInvoiceIrn && eInvoiceIrnInput.trim()
          ? { eInvoiceIrn: eInvoiceIrnInput.trim() }
          : {}),
      }),
    onSuccess: () => {
      setFiscalReceiptInput('');
      setFiscalMachineInput('');
      setEInvoiceIrnInput('');
      toast.success(
        'Fiscal machine receipt details recorded and locked permanently.',
        'Fiscal Details Saved'
      );
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['billing'] });
    },
    onError: (err) => {
      const parsed = parseBillingError(err, 'Failed to save fiscal receipt details');
      toast.error(parsed.message, parsed.title);
    },
  });

  const creditNoteMutation = useMutation({
    mutationFn: () =>
      api.invoices.issueCreditNote(invoiceId!, {
        reason: creditReason.trim(),
        ...(creditMode === 'selected' && selectedLineIds.length > 0
          ? { lineIds: selectedLineIds }
          : {}),
      }),
    onSuccess: (cn) => {
      setIsCreditModalOpen(false);
      setCreditReason('');
      setSelectedLineIds([]);
      toast.success(`Credit Note ${cn.invoiceNumber} issued.`, 'Credit Note Issued');
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['billing'] });
      router.push(`/invoices/${cn.id}`);
    },
    onError: (err) => {
      const parsed = parseBillingError(err, 'Failed to issue credit note');
      toast.error(parsed.message, parsed.title);
    },
  });

  const lineSummaryCount = useMemo(() => invoice?.lines?.length ?? 0, [invoice?.lines]);

  if (isLoading) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-10 bg-slate-200 rounded-xl w-64" />
        <div className="h-96 bg-white border border-slate-200 rounded-2xl" />
      </div>
    );
  }

  if (!invoice) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-2">
        <FileText className="w-10 h-10 text-slate-300 mx-auto" />
        <div className="text-sm font-bold text-slate-800">Invoice not found</div>
        <Link href="/invoices" className="text-xs font-semibold text-emerald-700 hover:underline">
          ← Return to Invoices
        </Link>
      </div>
    );
  }

  const lines = invoice.lines ?? [];
  const isCreditNote = invoice.type === 'CREDIT_NOTE';

  return (
    <div className="space-y-6">
      {/* Screen-only Toolbar */}
      <div className="print:hidden flex flex-wrap items-center justify-between gap-4 bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
        <div className="flex items-center gap-3">
          <Link
            href="/invoices"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="w-4 h-4" />
            All Invoices
          </Link>
          <span className="text-slate-300">|</span>
          <Link
            href={`/folios/${invoice.folioId}`}
            className="text-xs font-semibold text-emerald-700 hover:underline"
          >
            Open Folio {invoice.folio?.folioNumber ?? ''} →
          </Link>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Print Format Switcher */}
          <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs">
            <button
              type="button"
              onClick={() => setPrintMode('a4')}
              className={`px-3 py-1 rounded-lg font-semibold inline-flex items-center gap-1.5 transition ${
                printMode === 'a4'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              A4 Sheet
            </button>
            <button
              type="button"
              onClick={() => setPrintMode('80mm')}
              className={`px-3 py-1 rounded-lg font-semibold inline-flex items-center gap-1.5 transition ${
                printMode === '80mm'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ScrollText className="w-3.5 h-3.5" />
              80 mm Receipt
            </button>
          </div>

          <button
            type="button"
            onClick={() => window.print()}
            className="px-3.5 py-2 text-xs font-semibold rounded-xl bg-slate-900 hover:bg-slate-800 text-white inline-flex items-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" />
            Print ({printMode === '80mm' ? '80 mm' : 'A4'})
          </button>

          {!isCreditNote && caps.canIssueCreditNote && (
            <button
              type="button"
              onClick={() => {
                setCreditMode('full');
                setSelectedLineIds([]);
                setCreditReason('');
                setIsCreditModalOpen(true);
              }}
              className="px-3.5 py-2 text-xs font-semibold rounded-xl border border-rose-300 text-rose-700 bg-rose-50 hover:bg-rose-100 inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Issue Credit Note
            </button>
          )}
        </div>
      </div>

      {/* Screen-only Fiscal Receipt Lock Card */}
      <div className="print:hidden bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Lock
                className={`w-4 h-4 ${
                  fiscalReceiptLocked ? 'text-emerald-600' : 'text-amber-600'
                }`}
              />
              <h2 className="text-sm font-bold text-slate-900">
                Fiscal Machine Receipt & TIN Reference
              </h2>
              {fiscalReceiptLocked ? (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  Locked after save
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                  Write-once field
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Fiscal machine receipt identifiers can be entered once and lock permanently once saved
              (audit logged).
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-4">
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
            <div className="text-[11px] font-semibold text-slate-500">Fiscal Receipt Number</div>
            {invoice.fiscalReceiptNumber ? (
              <div className="text-xs font-mono font-bold text-slate-900 mt-1 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                {invoice.fiscalReceiptNumber}
              </div>
            ) : (
              <input
                type="text"
                aria-label="Fiscal Receipt Number"
                value={fiscalReceiptInput}
                onChange={(e) => setFiscalReceiptInput(e.target.value)}
                disabled={!caps.canRecordFiscal}
                placeholder="Enter receipt #..."
                className="w-full mt-1.5 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg disabled:bg-slate-100"
              />
            )}
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
            <div className="text-[11px] font-semibold text-slate-500">Fiscal Machine ID</div>
            {invoice.fiscalMachineId ? (
              <div className="text-xs font-mono font-bold text-slate-900 mt-1 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                {invoice.fiscalMachineId}
              </div>
            ) : (
              <input
                type="text"
                aria-label="Fiscal Machine ID"
                value={fiscalMachineInput}
                onChange={(e) => setFiscalMachineInput(e.target.value)}
                disabled={!caps.canRecordFiscal}
                placeholder="Optional machine ID..."
                className="w-full mt-1.5 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg disabled:bg-slate-100"
              />
            )}
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
            <div className="text-[11px] font-semibold text-slate-500">Buyer TIN / e-Invoice IRN</div>
            <div className="text-xs font-mono font-semibold text-slate-800 mt-1">
              TIN: {invoice.buyerTin || 'Not specified'}
            </div>
            {invoice.eInvoiceIrn ? (
              <div className="text-[11px] font-mono text-emerald-700 mt-1">
                IRN: {invoice.eInvoiceIrn}
              </div>
            ) : (
              caps.canRecordFiscal && (
                <input
                  type="text"
                  aria-label="e-Invoice IRN"
                  value={eInvoiceIrnInput}
                  onChange={(e) => setEInvoiceIrnInput(e.target.value)}
                  placeholder="Optional IRN..."
                  className="w-full mt-1.5 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                />
              )
            )}
          </div>
        </div>

        {hasAnyEditableFiscalField && caps.canRecordFiscal && (
          <div className="mt-4 flex justify-end">
            <button
              type="button"
              disabled={
                recordFiscalMutation.isPending ||
                (!fiscalReceiptInput.trim() &&
                  !fiscalMachineInput.trim() &&
                  !eInvoiceIrnInput.trim())
              }
              onClick={() => recordFiscalMutation.mutate()}
              className="px-4 py-2 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              <Lock className="w-3.5 h-3.5" />
              {recordFiscalMutation.isPending ? 'Saving...' : 'Save & Lock Fiscal Fields'}
            </button>
          </div>
        )}
      </div>

      {/* Printable Invoice / 80mm Receipt Container */}
      <article
        className={`bg-white border border-slate-200 shadow-sm mx-auto ${
          printMode === '80mm'
            ? 'print-sheet-80mm max-w-[340px] rounded-xl p-5 font-mono text-[11px]'
            : 'print-sheet-a4 max-w-4xl rounded-2xl p-8 text-xs'
        }`}
      >
        {/* Hotel Header */}
        <header
          className={`border-b border-slate-200 pb-4 ${
            printMode === '80mm'
              ? 'text-center space-y-1'
              : 'flex flex-wrap items-start justify-between gap-4'
          }`}
        >
          <div>
            <h2 className={printMode === '80mm' ? 'text-sm font-bold' : 'text-xl font-bold text-slate-900'}>
              {invoice.hotel?.name || 'Grand HMS Hotel'}
            </h2>
            <p className="text-slate-600">
              {[invoice.hotel?.address, invoice.hotel?.city, invoice.hotel?.country]
                .filter(Boolean)
                .join(', ') || 'Addis Ababa, Ethiopia'}
            </p>
            {(invoice.hotel?.phone || invoice.hotel?.email) && (
              <p className="text-slate-500">
                {[invoice.hotel?.phone, invoice.hotel?.email].filter(Boolean).join(' · ')}
              </p>
            )}
          </div>

          <div className={printMode === '80mm' ? 'pt-2' : 'text-right'}>
            <div
              className={`font-bold uppercase tracking-wider ${
                isCreditNote ? 'text-rose-700' : 'text-slate-900'
              } ${printMode === '80mm' ? 'text-xs' : 'text-lg'}`}
            >
              {isCreditNote ? 'Credit Note' : 'Tax Invoice'}
            </div>
            <div className="font-mono font-bold text-slate-900 mt-0.5">
              {invoice.invoiceNumber}
            </div>
            <div className="text-slate-500 mt-0.5">
              Issued: {formatDateTime(invoice.issuedAt)}
            </div>
            {invoice.relatedInvoice && (
              <div className="text-rose-700 mt-0.5 print:text-slate-700">
                Credits Invoice:{' '}
                <Link href={`/invoices/${invoice.relatedInvoice.id}`} className="underline print:no-underline">
                  {invoice.relatedInvoice.invoiceNumber}
                </Link>
              </div>
            )}
          </div>
        </header>

        {/* Buyer & Stay Metadata */}
        <section
          className={`py-4 border-b border-slate-200 ${
            printMode === '80mm' ? 'space-y-2' : 'grid grid-cols-1 sm:grid-cols-2 gap-6'
          }`}
        >
          <div className="space-y-1">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Bill To (Buyer)
            </div>
            <div className="font-bold text-slate-900">{invoice.buyerName}</div>
            <div className="text-slate-600">
              Buyer TIN: <strong>{invoice.buyerTin || 'N/A'}</strong>
            </div>
            {invoice.guest?.phone && (
              <div className="text-slate-600">Tel: {invoice.guest.phone}</div>
            )}
            {invoice.guest?.idNumber && (
              <div className="text-slate-600">
                ID: {invoice.guest.idType} {invoice.guest.idNumber}
              </div>
            )}
          </div>

          <div className={`space-y-1 ${printMode === '80mm' ? '' : 'sm:text-right'}`}>
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Stay & Folio Reference
            </div>
            <div>
              Folio: <strong className="font-mono">{invoice.folio?.folioNumber ?? '—'}</strong>
            </div>
            {invoice.reservation && (
              <>
                <div>
                  Confirmation:{' '}
                  <strong className="font-mono">{invoice.reservation.confirmationNumber}</strong>
                </div>
                {invoice.reservation.room && (
                  <div>
                    Room <strong>{invoice.reservation.room.roomNumber}</strong>
                    {invoice.reservation.room.roomType?.name
                      ? ` (${invoice.reservation.room.roomType.name})`
                      : ''}
                  </div>
                )}
                <div>
                  {formatDisplayDate(invoice.reservation.checkInDate)} →{' '}
                  {formatDisplayDate(invoice.reservation.checkOutDate)}
                </div>
              </>
            )}
          </div>
        </section>

        {invoice.reason && (
          <div className="my-3 rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-rose-900">
            <strong>Credit Note Reason:</strong> {invoice.reason}
          </div>
        )}

        {/* Invoice Lines */}
        <section className="py-4 border-b border-slate-200">
          {printMode === '80mm' ? (
            <div className="space-y-2">
              <div className="flex justify-between font-bold border-b border-dashed border-slate-300 pb-1">
                <span>ITEM</span>
                <span>AMOUNT</span>
              </div>
              {lines.map((line) => (
                <div key={line.id} className="space-y-0.5">
                  <div className="flex justify-between gap-2">
                    <span className="font-semibold text-slate-900">{line.description}</span>
                    <span className="tabular-nums font-semibold">
                      {formatETB(Number(line.netAmount) + Number(line.taxAmount))}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {line.quantity} x {formatETB(line.unitPrice)}
                    {line.taxCode ? ` (${line.taxCode}: ${formatETB(line.taxAmount)})` : ''}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-2 pr-3">Description</th>
                  <th className="py-2 px-3">Date</th>
                  <th className="py-2 px-3 text-right">Qty</th>
                  <th className="py-2 px-3 text-right">Unit ETB</th>
                  <th className="py-2 px-3 text-right">Net ETB</th>
                  <th className="py-2 pl-3 text-right">Tax ({lineSummaryCount} lines)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lines.map((line) => (
                  <tr key={line.id}>
                    <td className="py-2.5 pr-3 font-medium text-slate-900">{line.description}</td>
                    <td className="py-2.5 px-3 text-slate-600">
                      {formatDisplayDate(line.businessDate)}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums">{line.quantity}</td>
                    <td className="py-2.5 px-3 text-right tabular-nums">
                      {formatETB(line.unitPrice)}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums font-semibold">
                      {formatETB(line.netAmount)}
                    </td>
                    <td className="py-2.5 pl-3 text-right tabular-nums text-slate-600">
                      {line.taxCode ? `${line.taxCode}: ` : ''}
                      {formatETB(line.taxAmount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        {/* Explicit Tax & Total Breakdown (Separate Lodging Tax & VAT lines) */}
        <section className="pt-4 flex justify-end">
          <div className={printMode === '80mm' ? 'w-full space-y-1.5' : 'w-full sm:w-80 space-y-2'}>
            <div className="flex justify-between text-slate-700">
              <span>Subtotal (Net Taxable/Charges)</span>
              <span className="font-semibold tabular-nums">{formatETB(invoice.subtotal)}</span>
            </div>
            <div className="flex justify-between text-slate-700">
              <span>Lodging Tax</span>
              <span className="font-semibold tabular-nums">
                {formatETB(invoice.lodgingTaxAmount)}
              </span>
            </div>
            <div className="flex justify-between text-slate-700">
              <span>VAT (Value Added Tax)</span>
              <span className="font-semibold tabular-nums">{formatETB(invoice.vatAmount)}</span>
            </div>
            {Math.abs(Number(invoice.otherTaxAmount || 0)) > 0.001 && (
              <div className="flex justify-between text-slate-700">
                <span>Other Taxes & Levies</span>
                <span className="font-semibold tabular-nums">
                  {formatETB(invoice.otherTaxAmount)}
                </span>
              </div>
            )}
            <div className="border-t-2 border-slate-900 pt-2 flex justify-between text-sm font-bold text-slate-900">
              <span>Total ({invoice.currency || 'ETB'})</span>
              <span className="tabular-nums">{formatETB(invoice.totalAmount)}</span>
            </div>
          </div>
        </section>

        {/* Payments Reference & Fiscal Footer */}
        <footer className="mt-6 pt-4 border-t border-dashed border-slate-300 space-y-2 text-slate-600">
          {invoice.folio?.payments && invoice.folio.payments.length > 0 && (
            <div>
              <div className="font-semibold text-slate-800 mb-1">Payments Recorded:</div>
              <div className="space-y-0.5">
                {invoice.folio.payments.map((p) => (
                  <div key={p.id} className="flex justify-between">
                    <span>
                      {formatPaymentMethodLabel(p.method)}
                      {p.referenceNumber ? ` (Ref: ${p.referenceNumber})` : ''}
                    </span>
                    <span className="tabular-nums">{formatETB(p.amount)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap justify-between gap-2 pt-2 text-[11px] text-slate-500">
            <div>
              Fiscal Receipt:{' '}
              <strong className="font-mono text-slate-800">
                {invoice.fiscalReceiptNumber || 'Pending'}
              </strong>
              {invoice.fiscalMachineId ? ` · Machine: ${invoice.fiscalMachineId}` : ''}
            </div>
            <div>
              Issued by:{' '}
              {invoice.issuedByUser
                ? `${invoice.issuedByUser.firstName} ${invoice.issuedByUser.lastName}`
                : invoice.issuedBy}
            </div>
          </div>
        </footer>
      </article>

      {/* Linked Credit Notes section (Screen view) */}
      {invoice.creditNotes && invoice.creditNotes.length > 0 && (
        <section className="print:hidden bg-white rounded-2xl border border-slate-200 shadow-sm p-5 max-w-4xl mx-auto">
          <h3 className="text-sm font-bold text-slate-900 mb-3">
            Credit Notes Linked to {invoice.invoiceNumber}
          </h3>
          <div className="divide-y divide-slate-100">
            {invoice.creditNotes.map((cn) => (
              <Link
                key={cn.id}
                href={`/invoices/${cn.id}`}
                className="py-2.5 flex items-center justify-between hover:bg-slate-50 px-2 rounded-lg"
              >
                <div>
                  <span className="font-mono text-xs font-bold text-rose-700">
                    {cn.invoiceNumber}
                  </span>
                  <span className="text-xs text-slate-600 ml-3">{cn.reason}</span>
                </div>
                <span className="text-xs font-bold text-rose-700 tabular-nums">
                  {formatETB(cn.totalAmount)}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Credit Note Modal (Role-gated to Accountant / Hotel Manager / Super Admin) */}
      <SlideOverDrawer
        isOpen={isCreditModalOpen}
        onClose={() => setIsCreditModalOpen(false)}
        title={`Issue Credit Note for ${invoice.invoiceNumber}`}
        description="Creates an immutable negative credit note linked to this invoice (money refunds are processed separately on the folio)."
        size="md"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            creditNoteMutation.mutate();
          }}
          className="space-y-4"
        >
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-slate-700 mb-1">Credit Scope</legend>
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="radio"
                name="creditScope"
                value="full"
                checked={creditMode === 'full'}
                onChange={() => setCreditMode('full')}
              />
              Credit all remaining uncredited lines on this invoice
            </label>
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="radio"
                name="creditScope"
                value="selected"
                checked={creditMode === 'selected'}
                onChange={() => setCreditMode('selected')}
              />
              Select specific invoice lines to credit
            </label>
          </fieldset>

          {creditMode === 'selected' && (
            <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 max-h-56 overflow-y-auto">
              {lines.map((line) => {
                const checked = selectedLineIds.includes(line.id);
                return (
                  <label
                    key={line.id}
                    className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs cursor-pointer hover:bg-slate-50"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedLineIds((prev) => [...prev, line.id]);
                          } else {
                            setSelectedLineIds((prev) => prev.filter((id) => id !== line.id));
                          }
                        }}
                      />
                      <span className="font-medium text-slate-800">{line.description}</span>
                    </div>
                    <span className="font-semibold tabular-nums">
                      {formatETB(Number(line.netAmount) + Number(line.taxAmount))}
                    </span>
                  </label>
                );
              })}
            </div>
          )}

          <div>
            <label htmlFor="cn-reason" className="block text-xs font-semibold text-slate-700 mb-1">
              Credit Note Reason <span className="text-rose-500">*</span>
            </label>
            <textarea
              id="cn-reason"
              rows={3}
              required
              value={creditReason}
              onChange={(e) => setCreditReason(e.target.value)}
              placeholder="Explain why this credit note is being issued (audit logged)..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setIsCreditModalOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                creditNoteMutation.isPending ||
                !creditReason.trim() ||
                (creditMode === 'selected' && selectedLineIds.length === 0)
              }
              className="px-4 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-xl disabled:opacity-50"
            >
              {creditNoteMutation.isPending ? 'Issuing Credit Note...' : 'Issue Credit Note'}
            </button>
          </div>
        </form>
      </SlideOverDrawer>
    </div>
  );
}
