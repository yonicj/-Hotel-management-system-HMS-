'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Lock, Printer, Receipt, RefreshCw, Search } from 'lucide-react';
import { Column, DataTable } from '@ehms/ui';
import type { InvoiceItem, InvoiceType } from '@ehms/api-client';
import { api } from '@/lib/api-client';
import { formatDateTime, formatETB } from '@/features/billing/utils';

export default function InvoicesPage() {
  const router = useRouter();
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | InvoiceType>('ALL');
  const [guestSearch, setGuestSearch] = useState('');
  const [numberSearch, setNumberSearch] = useState('');

  const [appliedFilters, setAppliedFilters] = useState<{
    from?: string;
    to?: string;
    type?: InvoiceType;
    guest?: string;
    number?: string;
  }>({});

  const { data: invoices = [], isLoading, isFetching, refetch } = useQuery<InvoiceItem[]>({
    queryKey: ['invoices', 'list', appliedFilters],
    queryFn: () => api.invoices.list(appliedFilters),
  });

  const handleApplyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    setAppliedFilters({
      ...(fromDate ? { from: fromDate } : {}),
      ...(toDate ? { to: toDate } : {}),
      ...(typeFilter !== 'ALL' ? { type: typeFilter } : {}),
      ...(guestSearch.trim() ? { guest: guestSearch.trim() } : {}),
      ...(numberSearch.trim() ? { number: numberSearch.trim() } : {}),
    });
  };

  const handleClearFilters = () => {
    setFromDate('');
    setToDate('');
    setTypeFilter('ALL');
    setGuestSearch('');
    setNumberSearch('');
    setAppliedFilters({});
  };

  const columns: Column<InvoiceItem>[] = [
    {
      key: 'invoiceNumber',
      header: 'Invoice #',
      render: (inv) => (
        <div>
          <div className="font-mono text-xs font-bold text-slate-900">{inv.invoiceNumber}</div>
          <div className="text-[11px] text-slate-500">
            {inv.reservation?.confirmationNumber
              ? `Conf: ${inv.reservation.confirmationNumber}`
              : `Folio: ${inv.folio?.folioNumber ?? inv.folioId.slice(0, 8)}`}
          </div>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Type',
      render: (inv) => (
        <span
          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
            inv.type === 'CREDIT_NOTE'
              ? 'bg-rose-50 text-rose-700 border-rose-200'
              : 'bg-blue-50 text-blue-700 border-blue-200'
          }`}
        >
          {inv.type === 'CREDIT_NOTE' ? 'Credit Note' : 'Invoice'}
        </span>
      ),
    },
    {
      key: 'buyerName',
      header: 'Buyer / Guest',
      render: (inv) => (
        <div>
          <div className="text-xs font-semibold text-slate-900">{inv.buyerName}</div>
          <div className="text-[11px] text-slate-500">
            {inv.buyerTin ? `TIN: ${inv.buyerTin}` : inv.guest?.phone || 'No TIN recorded'}
          </div>
        </div>
      ),
    },
    {
      key: 'taxes',
      header: 'Taxes (Lodging / VAT)',
      render: (inv) => (
        <div className="text-[11px] text-slate-600 tabular-nums">
          <div>Lodging: {formatETB(inv.lodgingTaxAmount)}</div>
          <div>VAT: {formatETB(inv.vatAmount)}</div>
        </div>
      ),
    },
    {
      key: 'totalAmount',
      header: 'Total (ETB)',
      render: (inv) => (
        <span
          className={`text-xs font-bold tabular-nums ${
            Number(inv.totalAmount) < 0 ? 'text-rose-700' : 'text-slate-900'
          }`}
        >
          {formatETB(inv.totalAmount)}
        </span>
      ),
    },
    {
      key: 'fiscalReceiptNumber',
      header: 'Fiscal Receipt',
      render: (inv) =>
        inv.fiscalReceiptNumber ? (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <Lock className="w-3 h-3" />
            {inv.fiscalReceiptNumber}
          </span>
        ) : (
          <span className="text-[11px] text-amber-700 font-medium">Pending receipt #</span>
        ),
    },
    {
      key: 'issuedAt',
      header: 'Issued',
      render: (inv) => <span className="text-xs text-slate-600">{formatDateTime(inv.issuedAt)}</span>,
    },
    {
      key: 'actions',
      header: 'Print / View',
      render: (inv) => (
        <Link
          href={`/invoices/${inv.id}`}
          onClick={(e) => e.stopPropagation()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200"
        >
          <Printer className="w-3.5 h-3.5" />
          Open
        </Link>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Invoices & Credit Notes
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Immutable gap-free tax invoices with A4 & 80mm print views, fiscal receipt locking, and credit notes.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/folios"
            className="px-3.5 py-2 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl hover:bg-emerald-100"
          >
            Issue from Folios →
          </Link>
          <button
            type="button"
            onClick={() => refetch()}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 inline-flex items-center gap-2"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <search>
        <form
          onSubmit={handleApplyFilters}
          className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
        >
          <div>
            <label htmlFor="inv-filter-from" className="block text-[11px] font-semibold text-slate-600 mb-1">
              From Date
            </label>
            <input
              id="inv-filter-from"
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>

          <div>
            <label htmlFor="inv-filter-to" className="block text-[11px] font-semibold text-slate-600 mb-1">
              To Date
            </label>
            <input
              id="inv-filter-to"
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>

          <div>
            <label htmlFor="inv-filter-type" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Document Type
            </label>
            <select
              id="inv-filter-type"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as 'ALL' | InvoiceType)}
              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
            >
              <option value="ALL">All Types</option>
              <option value="INVOICE">Invoices Only</option>
              <option value="CREDIT_NOTE">Credit Notes Only</option>
            </select>
          </div>

          <div>
            <label htmlFor="inv-filter-guest" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Guest / Buyer Name
            </label>
            <input
              id="inv-filter-guest"
              type="search"
              value={guestSearch}
              onChange={(e) => setGuestSearch(e.target.value)}
              placeholder="Search guest..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>

          <div>
            <label htmlFor="inv-filter-number" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Invoice / CN #
            </label>
            <input
              id="inv-filter-number"
              type="search"
              value={numberSearch}
              onChange={(e) => setNumberSearch(e.target.value)}
              placeholder="e.g. INV-2026-"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>

          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="flex-1 px-3 py-2 text-xs font-semibold rounded-xl bg-slate-900 text-white hover:bg-slate-800 inline-flex items-center justify-center gap-1.5"
            >
              <Search className="w-3.5 h-3.5" />
              Filter
            </button>
            <button
              type="button"
              onClick={handleClearFilters}
              className="px-3 py-2 text-xs font-medium rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50"
            >
              Reset
            </button>
          </div>
        </form>
      </search>

      {/* Invoices Table */}
      <DataTable
        data={invoices}
        columns={columns}
        isLoading={isLoading}
        onRowClick={(inv) => router.push(`/invoices/${inv.id}`)}
        emptyState={
          <div className="py-12 text-center space-y-2">
            <Receipt className="w-10 h-10 text-slate-300 mx-auto" />
            <div className="text-sm font-semibold text-slate-800">No invoices found</div>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Adjust your search filters, or open a guest folio to issue an official hotel tax invoice.
            </p>
          </div>
        }
      />
    </div>
  );
}
