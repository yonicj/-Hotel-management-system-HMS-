'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileSpreadsheet, RefreshCw, Search } from 'lucide-react';
import { StatusPill } from '@ehms/ui';
import type { FolioListItem, ListFoliosResponse } from '@ehms/api-client';
import { api } from '@/lib/api-client';
import { FolioDetailPanel } from '@/features/billing/components/FolioDetailPanel';
import { formatDisplayDate, formatETB } from '@/features/billing/utils';

const STATUS_TABS = [
  { value: 'ALL', label: 'All Folios' },
  { value: 'OPEN', label: 'Open' },
  { value: 'CLOSED', label: 'Closed' },
] as const;

export default function FoliosPage() {
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OPEN' | 'CLOSED'>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selectedFolioId, setSelectedFolioId] = useState<string>('');

  const { data, isLoading, isFetching, refetch } = useQuery<ListFoliosResponse>({
    queryKey: ['billing', 'folios', statusFilter, appliedSearch, page],
    queryFn: () =>
      api.billing.listFolios({
        ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
        ...(appliedSearch ? { search: appliedSearch } : {}),
        page,
        limit: 20,
      }),
  });

  const items = useMemo(() => data?.items ?? [], [data?.items]);

  useEffect(() => {
    if (items.length > 0 && (!selectedFolioId || !items.some((f) => f.id === selectedFolioId))) {
      setSelectedFolioId(items[0].id);
    }
  }, [items, selectedFolioId]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedSearch(searchInput.trim());
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Guest Folios & Ledger</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Inspect itemised charges with grouped taxes, record payments or refunds, and issue invoices in ETB.
          </p>
        </div>

        <button
          type="button"
          onClick={() => refetch()}
          className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 inline-flex items-center gap-2 shadow-sm"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} />
          Refresh Folios
        </button>
      </div>

      {/* Filter & Search Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl">
          {STATUS_TABS.map((tab) => {
            const active = statusFilter === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                onClick={() => {
                  setStatusFilter(tab.value);
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                  active
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <search className="w-full sm:w-80">
          <form onSubmit={handleSearchSubmit} className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                aria-label="Search folios"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Folio #, guest, room, confirmation..."
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-xl"
              />
            </div>
            <button
              type="submit"
              className="px-3.5 py-2 text-xs font-semibold rounded-xl bg-slate-900 text-white hover:bg-slate-800"
            >
              Search
            </button>
          </form>
        </search>
      </div>

      {/* Master-Detail Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Folios Selector List */}
        <div className="xl:col-span-4 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-4 py-3 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between">
            <span className="text-xs font-bold text-slate-900">
              Folios ({data?.pagination.total ?? items.length})
            </span>
            {data && data.pagination.totalPages > 1 && (
              <div className="flex items-center gap-1.5 text-[11px]">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-2 py-0.5 border border-slate-200 rounded bg-white disabled:opacity-40"
                >
                  Prev
                </button>
                <span className="text-slate-500">
                  {page}/{data.pagination.totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= data.pagination.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-2 py-0.5 border border-slate-200 rounded bg-white disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            )}
          </div>

          {isLoading ? (
            <div className="p-4 space-y-3 animate-pulse">
              <div className="h-16 bg-slate-100 rounded-xl" />
              <div className="h-16 bg-slate-100 rounded-xl" />
              <div className="h-16 bg-slate-100 rounded-xl" />
            </div>
          ) : items.length === 0 ? (
            <div className="p-8 text-center">
              <FileSpreadsheet className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <div className="text-xs font-semibold text-slate-800">No folios match your filters</div>
              <p className="text-[11px] text-slate-500 mt-1">
                Folios are created automatically when reservations or walk-ins are checked in, or when
                advance deposits are collected.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-[72vh] overflow-y-auto">
              {items.map((item: FolioListItem) => {
                const isSelected = item.id === selectedFolioId;
                const bal = Number(item.balance || 0);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedFolioId(item.id)}
                    className={`w-full text-left px-4 py-3.5 transition flex items-start justify-between gap-3 ${
                      isSelected
                        ? 'bg-emerald-50/70 border-l-4 border-l-emerald-600'
                        : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-xs font-bold text-slate-900">
                          {item.folioNumber}
                        </span>
                        <StatusPill status={item.status} size="sm" />
                      </div>
                      <div className="text-xs font-semibold text-slate-800 truncate mt-1">
                        {item.guestName}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {item.roomNumber ? `Room ${item.roomNumber} · ` : ''}
                        {item.confirmationNumber}
                        {item.checkInDate ? ` · ${formatDisplayDate(item.checkInDate)}` : ''}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div
                        className={`text-xs font-bold tabular-nums ${
                          Math.abs(bal) > 0.001 ? 'text-rose-700' : 'text-emerald-700'
                        }`}
                      >
                        {formatETB(bal)}
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        {item.latestInvoiceNumber ? item.latestInvoiceNumber : 'Uninvoiced'}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Active Folio Detail */}
        <div className="xl:col-span-8">
          {selectedFolioId ? (
            <FolioDetailPanel folioId={selectedFolioId} />
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-500">
              Select a folio on the left to inspect its itemised charges, grouped tax lines, payments,
              and refunds.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
