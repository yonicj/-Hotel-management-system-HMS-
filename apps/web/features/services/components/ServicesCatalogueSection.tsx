'use client';

import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Ban,
  CheckCircle2,
  Edit3,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import {
  Column,
  ConfirmDialog,
  DataTable,
  SlideOverDrawer,
  StatusPill,
  useToast,
} from '@ehms/ui';
import type { ServiceItem } from '@ehms/api-client';
import { api, isApiClientError } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';
import { formatETB, hasPermission } from '@/features/billing/utils';
import { PERMISSIONS } from '@ehms/config';

const CATEGORY_OPTIONS = [
  { value: 'LAUNDRY', label: 'Laundry & Pressing' },
  { value: 'MINIBAR', label: 'Minibar' },
  { value: 'FNB', label: 'Food & Beverage / Room Service' },
  { value: 'TRANSPORT', label: 'Airport Pickup & Transport' },
  { value: 'MISC', label: 'Miscellaneous' },
] as const;

export function ServicesCatalogueSection() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const user = useAuthStore((s) => s.user);

  const canCreate = hasPermission(user, PERMISSIONS.SERVICES_CREATE);
  const canUpdate = hasPermission(user, PERMISSIONS.SERVICES_UPDATE);

  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [searchInput, setSearchInput] = useState('');

  // Create / Edit Drawer
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [editingService, setEditingService] = useState<ServiceItem | null>(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('LAUNDRY');
  const [unitPrice, setUnitPrice] = useState('');
  const [isTaxable, setIsTaxable] = useState(true);
  const [isActive, setIsActive] = useState(true);

  // Deactivate Confirmation
  const [deactivateTarget, setDeactivateTarget] = useState<ServiceItem | null>(null);

  const { data: services = [], isLoading, isFetching, refetch } = useQuery<ServiceItem[]>({
    queryKey: ['services', 'catalogue'],
    queryFn: () => api.services.list(),
  });

  const filteredServices = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    return services.filter((s) => {
      if (statusFilter === 'ACTIVE' && !s.isActive) return false;
      if (statusFilter === 'INACTIVE' && s.isActive) return false;
      if (categoryFilter !== 'ALL' && s.category !== categoryFilter) return false;
      if (q && !s.name.toLowerCase().includes(q) && !s.category.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [services, statusFilter, categoryFilter, searchInput]);

  const openCreateDrawer = () => {
    setEditingService(null);
    setName('');
    setCategory('LAUNDRY');
    setUnitPrice('');
    setIsTaxable(true);
    setIsActive(true);
    setIsDrawerOpen(true);
  };

  const openEditDrawer = (svc: ServiceItem) => {
    setEditingService(svc);
    setName(svc.name);
    setCategory(svc.category);
    setUnitPrice(String(svc.unitPrice));
    setIsTaxable(Boolean(svc.isTaxable));
    setIsActive(Boolean(svc.isActive));
    setIsDrawerOpen(true);
  };

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = {
        name: name.trim(),
        category: category.trim(),
        unitPrice: Number(unitPrice),
        isTaxable,
        isActive,
      };
      if (editingService) {
        return api.services.update(editingService.id, payload);
      }
      return api.services.create(payload);
    },
    onSuccess: (saved) => {
      setIsDrawerOpen(false);
      toast.success(
        editingService
          ? `Updated "${saved.name}". Historical orders keep their original price snapshot.`
          : `Added "${saved.name}" to the service catalogue.`,
        editingService ? 'Service Updated' : 'Service Created'
      );
      queryClient.invalidateQueries({ queryKey: ['services'] });
    },
    onError: (err) => {
      toast.error(
        isApiClientError(err) ? err.message : 'Unable to save service',
        'Save Failed'
      );
    },
  });

  const deactivateMutation = useMutation({
    mutationFn: (svc: ServiceItem) =>
      svc.isActive
        ? api.services.deactivate(svc.id)
        : api.services.update(svc.id, { isActive: true }),
    onSuccess: (updated) => {
      setDeactivateTarget(null);
      toast.success(
        updated.isActive
          ? `"${updated.name}" reactivated for front-desk orders.`
          : `"${updated.name}" deactivated (catalogue history preserved).`,
        updated.isActive ? 'Service Activated' : 'Service Deactivated'
      );
      queryClient.invalidateQueries({ queryKey: ['services'] });
    },
    onError: (err) => {
      toast.error(
        isApiClientError(err) ? err.message : 'Unable to update service status',
        'Status Update Failed'
      );
    },
  });

  const columns: Column<ServiceItem>[] = [
    {
      key: 'name',
      header: 'Service',
      render: (s) => (
        <div>
          <div className={`text-xs font-bold ${s.isActive ? 'text-slate-900' : 'text-slate-400'}`}>
            {s.name}
          </div>
          <div className="text-[11px] text-slate-500">{s.category}</div>
        </div>
      ),
    },
    {
      key: 'unitPrice',
      header: 'Unit Price (ETB)',
      render: (s) => (
        <span className="text-xs font-bold tabular-nums text-slate-900">
          {formatETB(s.unitPrice)}
        </span>
      ),
    },
    {
      key: 'isTaxable',
      header: 'Taxable',
      render: (s) => (
        <span
          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
            s.isTaxable
              ? 'bg-blue-50 text-blue-700 border-blue-200'
              : 'bg-slate-100 text-slate-600 border-slate-200'
          }`}
        >
          {s.isTaxable ? 'Taxable' : 'Tax-Exempt'}
        </span>
      ),
    },
    {
      key: 'isActive',
      header: 'Status',
      render: (s) => (
        <StatusPill
          status={s.isActive ? 'AVAILABLE' : 'OUT_OF_SERVICE'}
          label={s.isActive ? 'Active' : 'Inactive'}
          size="sm"
        />
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (s) =>
        canUpdate ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openEditDrawer(s)}
              className="px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
            >
              <Edit3 className="w-3 h-3" />
              Edit
            </button>
            {s.isActive ? (
              <button
                type="button"
                onClick={() => setDeactivateTarget(s)}
                className="px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-amber-200 text-amber-800 hover:bg-amber-50 inline-flex items-center gap-1"
              >
                <Ban className="w-3 h-3" />
                Deactivate
              </button>
            ) : (
              <button
                type="button"
                onClick={() => deactivateMutation.mutate(s)}
                className="px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-emerald-200 text-emerald-700 hover:bg-emerald-50 inline-flex items-center gap-1"
              >
                <CheckCircle2 className="w-3 h-3" />
                Activate
              </button>
            )}
          </div>
        ) : (
          <span className="text-[11px] text-slate-400">View only</span>
        ),
    },
  ];

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex bg-slate-100 p-1 rounded-xl text-xs">
            {(['ALL', 'ACTIVE', 'INACTIVE'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1 rounded-lg font-semibold transition ${
                  statusFilter === st
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st === 'ALL' ? 'All' : st === 'ACTIVE' ? 'Active' : 'Inactive'}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter by service category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
          >
            <option value="ALL">All Categories</option>
            {CATEGORY_OPTIONS.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              aria-label="Search services"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search service name..."
              className="pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-xl"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => refetch()}
            className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {canCreate && (
            <button
              type="button"
              onClick={openCreateDrawer}
              className="px-4 py-2 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center gap-1.5 shadow-sm"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Service
            </button>
          )}
        </div>
      </div>

      {/* Table */}
      <DataTable
        data={filteredServices}
        columns={columns}
        isLoading={isLoading}
        emptyState={
          <div className="py-12 text-center space-y-2">
            <Sparkles className="w-10 h-10 text-slate-300 mx-auto" />
            <div className="text-sm font-semibold text-slate-800">No services in catalogue</div>
            <p className="text-xs text-slate-500">
              Add hotel services like Laundry, Minibar, Room Service, or Airport Pickup. Services are
              deactivated instead of deleted so past folio records remain intact.
            </p>
          </div>
        }
      />

      {/* Create / Edit Service Drawer */}
      <SlideOverDrawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        title={editingService ? `Edit ${editingService.name}` : 'Add Catalogue Service'}
        description="Catalogue updates affect new service orders only; past orders keep their price snapshot."
        size="sm"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            saveMutation.mutate();
          }}
          className="space-y-4"
        >
          <div>
            <label htmlFor="svc-name" className="block text-xs font-semibold text-slate-700 mb-1">
              Service Name <span className="text-rose-500">*</span>
            </label>
            <input
              id="svc-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Express Laundry Wash & Press"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label htmlFor="svc-category" className="block text-xs font-semibold text-slate-700 mb-1">
              Category <span className="text-rose-500">*</span>
            </label>
            <select
              id="svc-category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
            >
              {CATEGORY_OPTIONS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label} ({c.value})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="svc-price" className="block text-xs font-semibold text-slate-700 mb-1">
              Unit Price (ETB) <span className="text-rose-500">*</span>
            </label>
            <input
              id="svc-price"
              type="number"
              min="0.01"
              step="0.01"
              required
              value={unitPrice}
              onChange={(e) => setUnitPrice(e.target.value)}
              placeholder="0.00"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={isTaxable}
              onChange={(e) => setIsTaxable(e.target.checked)}
              className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            Taxable (automatically adds VAT / applicable hotel taxes)
          </label>

          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            Active in Front-Desk Service Picker
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setIsDrawerOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saveMutation.isPending || !name.trim() || !(Number(unitPrice) > 0)}
              className="px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl disabled:opacity-50"
            >
              {saveMutation.isPending
                ? 'Saving...'
                : editingService
                ? 'Save Changes'
                : 'Create Service'}
            </button>
          </div>
        </form>
      </SlideOverDrawer>

      {/* Deactivate Confirmation Dialog (Never Delete) */}
      <ConfirmDialog
        isOpen={Boolean(deactivateTarget)}
        onClose={() => setDeactivateTarget(null)}
        onConfirm={() => {
          if (deactivateTarget) {
            deactivateMutation.mutate(deactivateTarget);
          }
        }}
        title={`Deactivate "${deactivateTarget?.name}"`}
        variant="warning"
        confirmText={deactivateMutation.isPending ? 'Deactivating...' : 'Deactivate Service'}
        isLoading={deactivateMutation.isPending}
        message="Deactivating hides this service from new front-desk orders while preserving historical folio charges and service orders. Services are never permanently deleted."
      />
    </div>
  );
}
