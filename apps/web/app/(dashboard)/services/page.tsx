'use client';

import React from 'react';
import { ServicesCatalogueSection } from '@/features/services/components/ServicesCatalogueSection';

export default function ServicesPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Hotel Services Catalogue
        </h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Manage billable guest services (Laundry, Minibar, F&B, Transport). Deactivate instead of
          deleting to preserve folio audit history.
        </p>
      </div>

      <ServicesCatalogueSection />
    </div>
  );
}
