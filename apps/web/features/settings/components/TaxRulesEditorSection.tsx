'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Calculator, Info, Percent, Save } from 'lucide-react';
import { useToast } from '@ehms/ui';
import type { HotelProfile, TaxAppliesTo, TaxRuleItem } from '@ehms/api-client';
import { api, isApiClientError } from '@/lib/api-client';
import { formatETB } from '@/features/billing/utils';
import { calculateTwoNightRoomTaxPreview } from '@/features/settings/tax-preview';

interface RuleDraft {
  id: string;
  code: string;
  name: string;
  ratePercent: string;
  appliesTo: TaxAppliesTo;
  baseIncludesPriorTaxes: boolean;
  sortOrder: number;
  isActive: boolean;
}

const ACCOUNTANT_CONFIRM_CODES = new Set(['SERVICE_CHARGE', 'TOURISM_LEVY']);

export function TaxRulesEditorSection({ canEdit }: { canEdit: boolean }) {
  const queryClient = useQueryClient();
  const toast = useToast();

  const { data: rules = [], isLoading: isLoadingRules } = useQuery<TaxRuleItem[]>({
    queryKey: ['tax-rules'],
    queryFn: () => api.taxRules.list(),
  });

  const { data: hotel } = useQuery<HotelProfile>({
    queryKey: ['hotel', 'me'],
    queryFn: () => api.hotel.getMyHotel(),
    enabled: canEdit,
  });

  const [drafts, setDrafts] = useState<RuleDraft[]>([]);
  const [previewInclusive, setPreviewInclusive] = useState(false);

  useEffect(() => {
    setDrafts(
      rules.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        ratePercent: (Number(r.rate || 0) * 100).toFixed(2),
        appliesTo: (r.appliesTo as TaxAppliesTo) || 'ALL_CHARGES',
        baseIncludesPriorTaxes: Boolean(r.baseIncludesPriorTaxes),
        sortOrder: Number(r.sortOrder || 1),
        isActive: Boolean(r.isActive),
      }))
    );
  }, [rules]);

  useEffect(() => {
    if (hotel) {
      setPreviewInclusive(Boolean(hotel.taxInclusivePricing));
    }
  }, [hotel]);

  const updateRuleMutation = useMutation({
    mutationFn: (draft: RuleDraft) =>
      api.taxRules.update(draft.id, {
        name: draft.name.trim(),
        rate: Number(draft.ratePercent || 0) / 100,
        appliesTo: draft.appliesTo,
        baseIncludesPriorTaxes: draft.baseIncludesPriorTaxes,
        sortOrder: Number(draft.sortOrder || 1),
        isActive: draft.isActive,
      }),
    onSuccess: (updated) => {
      toast.success(
        `${updated.name} saved. Changes apply only to future charges.`,
        'Tax Rule Updated'
      );
      queryClient.invalidateQueries({ queryKey: ['tax-rules'] });
    },
    onError: (err) => {
      const msg = isApiClientError(err) ? err.message : 'Unable to update tax rule';
      toast.error(msg, 'Update Failed');
    },
  });

  const previewRules: TaxRuleItem[] = useMemo(
    () =>
      drafts.map((d) => ({
        id: d.id,
        hotelId: '',
        code: d.code,
        name: d.name,
        rate: Number(d.ratePercent || 0) / 100,
        appliesTo: d.appliesTo,
        baseIncludesPriorTaxes: d.baseIncludesPriorTaxes,
        sortOrder: d.sortOrder,
        isActive: d.isActive,
      })),
    [drafts]
  );

  const preview = useMemo(
    () => calculateTwoNightRoomTaxPreview(previewRules, previewInclusive, 3000, 2),
    [previewRules, previewInclusive]
  );

  const updateDraft = (id: string, patch: Partial<RuleDraft>) => {
    setDrafts((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  };

  if (isLoadingRules) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-6 h-72 animate-pulse" />
    );
  }

  return (
    <div className="space-y-6">
      {/* Mandatory Future Charges Warning Banner */}
      <div
        role="alert"
        className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3.5 flex items-start gap-3 text-xs text-amber-950"
      >
        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
        <div>
          <div className="font-bold">Changes Apply Only to Future Charges</div>
          <p className="mt-0.5 text-amber-900">
            Updating tax rules or switching tax-inclusive pricing will never alter already-posted
            folio charges or issued invoices. Service Charge and Tourism Levy default to switched
            off until confirmed by the pilot hotel accountant.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Tax Rules Table / Cards */}
        <div className="xl:col-span-7 space-y-4">
          {drafts.map((draft) => {
            const requiresAccountantConfirm = ACCOUNTANT_CONFIRM_CODES.has(draft.code);
            return (
              <div
                key={draft.id}
                className={`bg-white rounded-2xl border shadow-sm p-5 space-y-4 ${
                  draft.isActive ? 'border-slate-200' : 'border-slate-200/80 bg-slate-50/40'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-800">
                        {draft.code}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                          draft.isActive
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-slate-100 text-slate-600 border-slate-200'
                        }`}
                      >
                        {draft.isActive ? 'Active' : 'Switched Off'}
                      </span>
                    </div>
                    {requiresAccountantConfirm && (
                      <div className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1">
                        <Info className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          Accountant confirmation required before activating{' '}
                          {draft.code === 'SERVICE_CHARGE' ? 'Service Charge' : 'Tourism Levy'}.
                        </span>
                      </div>
                    )}
                  </div>

                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      aria-label={`Enable ${draft.name}`}
                      disabled={!canEdit}
                      checked={draft.isActive}
                      onChange={(e) => updateDraft(draft.id, { isActive: e.target.checked })}
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                    />
                    Active
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor={`tax-name-${draft.id}`}
                      className="block text-[11px] font-semibold text-slate-600 mb-1"
                    >
                      Rule Display Name
                    </label>
                    <input
                      id={`tax-name-${draft.id}`}
                      type="text"
                      disabled={!canEdit}
                      value={draft.name}
                      onChange={(e) => updateDraft(draft.id, { name: e.target.value })}
                      className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg disabled:bg-slate-100"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`tax-rate-${draft.id}`}
                      className="block text-[11px] font-semibold text-slate-600 mb-1"
                    >
                      Rate (%)
                    </label>
                    <div className="relative">
                      <input
                        id={`tax-rate-${draft.id}`}
                        type="number"
                        min={0}
                        max={100}
                        step="0.01"
                        disabled={!canEdit}
                        value={draft.ratePercent}
                        onChange={(e) => updateDraft(draft.id, { ratePercent: e.target.value })}
                        className="w-full pl-3 pr-7 py-2 text-xs bg-white border border-slate-300 rounded-lg disabled:bg-slate-100"
                      />
                      <Percent className="w-3 h-3 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor={`tax-order-${draft.id}`}
                      className="block text-[11px] font-semibold text-slate-600 mb-1"
                    >
                      Sort Order
                    </label>
                    <input
                      id={`tax-order-${draft.id}`}
                      type="number"
                      min={1}
                      max={100}
                      disabled={!canEdit}
                      value={draft.sortOrder}
                      onChange={(e) =>
                        updateDraft(draft.id, { sortOrder: Math.max(1, Number(e.target.value) || 1) })
                      }
                      className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg disabled:bg-slate-100"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-4">
                    <div>
                      <label
                        htmlFor={`tax-scope-${draft.id}`}
                        className="sr-only"
                      >
                        Applies To
                      </label>
                      <select
                        id={`tax-scope-${draft.id}`}
                        disabled={!canEdit}
                        value={draft.appliesTo}
                        onChange={(e) =>
                          updateDraft(draft.id, { appliesTo: e.target.value as TaxAppliesTo })
                        }
                        className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg disabled:bg-slate-100"
                      >
                        <option value="ROOM_ONLY">Room Charges Only</option>
                        <option value="ALL_CHARGES">All Taxable Charges</option>
                      </select>
                    </div>

                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={!canEdit}
                        checked={draft.baseIncludesPriorTaxes}
                        onChange={(e) =>
                          updateDraft(draft.id, { baseIncludesPriorTaxes: e.target.checked })
                        }
                        className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                      Compound on prior taxes
                    </label>
                  </div>

                  {canEdit && (
                    <button
                      type="button"
                      disabled={updateRuleMutation.isPending}
                      onClick={() => updateRuleMutation.mutate(draft)}
                      className="px-3.5 py-1.5 text-xs font-semibold rounded-xl bg-slate-900 hover:bg-slate-800 text-white inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Save Rule
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Right: Live Preview (2 Nights @ 3,000 ETB) */}
        <aside className="xl:col-span-5 bg-white rounded-2xl border border-emerald-200 shadow-sm p-5 space-y-4 sticky top-24">
          <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <div className="p-2 rounded-xl bg-emerald-50 text-emerald-700">
                <Calculator className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Live Preview: 2 Nights at 3,000.00 ETB
                </h3>
                <p className="text-[11px] text-slate-500">
                  Per-night half-up rounding matching backend tax engine
                </p>
              </div>
            </div>
          </div>

          {/* Preview Mode Toggle */}
          <div className="flex items-center justify-between rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs">
            <span className="font-semibold text-slate-700">Pricing Mode</span>
            <div className="inline-flex rounded-lg bg-slate-200/70 p-0.5">
              <button
                type="button"
                onClick={() => setPreviewInclusive(false)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition ${
                  !previewInclusive ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Exclusive
              </button>
              <button
                type="button"
                onClick={() => setPreviewInclusive(true)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition ${
                  previewInclusive ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Inclusive
              </button>
            </div>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="flex justify-between text-slate-600">
              <span>Per Night Rate ({previewInclusive ? 'Gross' : 'Net'})</span>
              <span className="font-semibold text-slate-900 tabular-nums">
                {formatETB(preview.nightlyInput)}
              </span>
            </div>

            <div className="border-t border-slate-100 pt-2.5 space-y-1.5">
              <div className="flex justify-between">
                <span className="text-slate-600">2 Nights Net Room Revenue</span>
                <span className="font-semibold text-slate-900 tabular-nums">
                  {formatETB(preview.twoNightNet)}
                </span>
              </div>

              {preview.lines.length === 0 ? (
                <div className="text-[11px] text-slate-400 italic">
                  No active taxes applied to room charges.
                </div>
              ) : (
                preview.lines.map((line) => (
                  <div key={line.code} className="flex justify-between text-slate-700">
                    <span>
                      {line.name} ({line.ratePercent}% · {formatETB(line.perNightAmount)}/night)
                    </span>
                    <span className="font-semibold tabular-nums">
                      {formatETB(line.twoNightsAmount)}
                    </span>
                  </div>
                ))
              )}
            </div>

            <div className="border-t-2 border-slate-900 pt-2.5 flex justify-between text-sm font-bold text-slate-900">
              <span>2-Night Guest Folio Total</span>
              <span className="text-emerald-700 tabular-nums">{formatETB(preview.twoNightGross)}</span>
            </div>

            <div className="text-[11px] text-slate-500 bg-slate-50 rounded-lg px-3 py-2">
              Per night: Net {formatETB(preview.perNightNet)} + Tax {formatETB(preview.perNightTax)}{' '}
              = <strong>{formatETB(preview.perNightGross)}</strong>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
