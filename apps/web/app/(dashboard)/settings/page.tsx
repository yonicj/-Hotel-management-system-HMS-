'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Building2,
  ChevronRight,
  Layers,
  Percent,
  Settings,
  ShieldCheck,
  Sparkles,
  Tag,
  Users,
} from 'lucide-react';
import { PERMISSIONS } from '@ehms/config';
import { useAuthStore } from '@/stores/auth.store';
import { hasPermission, isManagerOrAdminRole } from '@/features/billing/utils';
import { HotelSettingsSection } from '@/features/settings/components/HotelSettingsSection';
import { TaxRulesEditorSection } from '@/features/settings/components/TaxRulesEditorSection';
import { StaffManagementSection } from '@/features/settings/components/StaffManagementSection';
import { RolesMatrixSection } from '@/features/settings/components/RolesMatrixSection';

type SettingsTabId = 'hotel' | 'taxes' | 'staff' | 'roles';

export default function SettingsPage() {
  const user = useAuthStore((s) => s.user);
  const isManagerOrAdmin = isManagerOrAdminRole(user?.role);

  const canManageHotel =
    isManagerOrAdmin &&
    hasPermission(user, PERMISSIONS.HOTELS_READ) &&
    hasPermission(user, PERMISSIONS.HOTELS_UPDATE);
  const canViewTaxes = isManagerOrAdmin || hasPermission(user, PERMISSIONS.BILLING_READ);
  const canViewUsers = hasPermission(user, PERMISSIONS.USERS_READ);
  const canViewRoles = hasPermission(user, PERMISSIONS.ROLES_READ);

  const availableTabs = useMemo(() => {
    const tabs: Array<{ id: SettingsTabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [];
    if (canManageHotel) {
      tabs.push({ id: 'hotel', label: 'Hotel & Policies', icon: Building2 });
    }
    if (canViewTaxes) {
      tabs.push({ id: 'taxes', label: 'Tax Rules & Preview', icon: Percent });
    }
    if (canViewUsers) {
      tabs.push({ id: 'staff', label: 'Staff Management', icon: Users });
    }
    if (canViewRoles) {
      tabs.push({ id: 'roles', label: 'Roles & Permissions', icon: ShieldCheck });
    }
    return tabs;
  }, [canManageHotel, canViewTaxes, canViewUsers, canViewRoles]);

  const [activeTab, setActiveTab] = useState<SettingsTabId>('hotel');

  useEffect(() => {
    if (availableTabs.length > 0 && !availableTabs.some((t) => t.id === activeTab)) {
      setActiveTab(availableTabs[0].id);
    }
  }, [availableTabs, activeTab]);

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 flex items-center gap-2">
            <Settings className="w-6 h-6 text-emerald-600" />
            Property & Administration Settings
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Configure hotel profile, check-in/out windows, cancellation & no-show policies, tax
            rules, staff accounts, and role permissions.
          </p>
        </div>

        {/* Quick Operations Links */}
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/rooms"
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-emerald-50 hover:text-emerald-800 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700"
          >
            <Layers className="w-3.5 h-3.5 text-emerald-600" />
            Rooms & Floors
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          </Link>
          <Link
            href="/rates"
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-emerald-50 hover:text-emerald-800 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700"
          >
            <Tag className="w-3.5 h-3.5 text-emerald-600" />
            Room Types & Rates
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          </Link>
          <Link
            href="/services"
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-emerald-50 hover:text-emerald-800 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700"
          >
            <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
            Services Catalogue
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          </Link>
        </div>
      </div>

      {/* Tabs */}
      {availableTabs.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">
          Your role does not have permission to view or edit property settings.
        </div>
      ) : (
        <>
          <div
            role="tablist"
            aria-label="Settings sections"
            className="flex border-b border-slate-200 overflow-x-auto gap-1"
          >
            {availableTabs.map((tab) => {
              const Icon = tab.icon;
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-4 py-3 text-xs font-semibold flex items-center gap-2 whitespace-nowrap border-b-2 transition ${
                    selected
                      ? 'border-emerald-600 text-emerald-700'
                      : 'border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          {activeTab === 'hotel' && canManageHotel && <HotelSettingsSection />}
          {activeTab === 'taxes' && canViewTaxes && <TaxRulesEditorSection canEdit={canManageHotel} />}
          {activeTab === 'staff' && canViewUsers && <StaffManagementSection />}
          {activeTab === 'roles' && canViewRoles && <RolesMatrixSection />}
        </>
      )}
    </div>
  );
}
