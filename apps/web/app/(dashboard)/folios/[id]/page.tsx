'use client';

import React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { FolioDetailPanel } from '@/features/billing/components/FolioDetailPanel';

export default function FolioDetailPage() {
  const params = useParams<{ id: string }>();
  const folioId = params?.id;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Link
          href="/folios"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Folios
        </Link>
      </div>
      {folioId && <FolioDetailPanel folioId={folioId} />}
    </div>
  );
}
