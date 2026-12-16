'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { Button, useToast } from '@ehms/ui';
import { useAuthStore } from '@/stores/auth.store';
import { api, isApiClientError } from '@/lib/api-client';

function downloadCsvFile(filename: string, csvContent: string) {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

interface DiffFieldRow {
  field: string;
  status: 'ADDED' | 'CHANGED' | 'REMOVED' | 'UNCHANGED';
  beforeVal: string;
  afterVal: string;
}

function formatDiffVal(v: unknown): string {
  if (v === undefined) return '—';
  if (v === null) return 'null';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function buildFieldDiff(before: unknown, after: unknown): DiffFieldRow[] {
  const bObj =
    before && typeof before === 'object' && !Array.isArray(before)
      ? (before as Record<string, unknown>)
      : {};
  const aObj =
    after && typeof after === 'object' && !Array.isArray(after)
      ? (after as Record<string, unknown>)
      : {};

  const keys = Array.from(new Set([...Object.keys(bObj), ...Object.keys(aObj)]));
  if (keys.length === 0) {
    if (before === null && after === null) return [];
    const bStr = formatDiffVal(before);
    const aStr = formatDiffVal(after);
    return [
      {
        field: 'value',
        status: bStr === aStr ? 'UNCHANGED' : 'CHANGED',
        beforeVal: bStr,
        afterVal: aStr,
      },
    ];
  }

  return keys.map((key) => {
    const inBefore = key in bObj;
    const inAfter = key in aObj;
    const bStr = formatDiffVal(bObj[key]);
    const aStr = formatDiffVal(aObj[key]);

    let status: DiffFieldRow['status'] = 'UNCHANGED';
    if (!inBefore && inAfter) status = 'ADDED';
    else if (inBefore && !inAfter) status = 'REMOVED';
    else if (bStr !== aStr) status = 'CHANGED';

    return {
      field: key,
      status,
      beforeVal: inBefore ? bStr : '—',
      afterVal: inAfter ? aStr : '—',
    };
  });
}

export default function AuditLogsPage() {
  const user = useAuthStore((s) => s.user);
  const toast = useToast();

  const [page, setPage] = useState(1);
  const [userIdFilter, setUserIdFilter] = useState('');
  const [entityTypeFilter, setEntityTypeFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const isSuperAdmin =
    user?.role === 'Super Admin' || user?.role === 'SUPER_ADMIN';

  const queryParams = {
    page,
    limit: 25,
    userId: userIdFilter.trim() || undefined,
    entityType: entityTypeFilter.trim() || undefined,
    action: actionFilter.trim() || undefined,
    from: fromDate || undefined,
    to: toDate || undefined,
  };

  const { data, isLoading } = useQuery({
    queryKey: ['audit-logs', queryParams],
    queryFn: () => api.auditLogs.list(queryParams),
    enabled: isSuperAdmin,
  });

  const handleExportCsv = async () => {
    try {
      setExporting(true);
      const csv = await api.auditLogs.exportCsv({
        userId: userIdFilter.trim() || undefined,
        entityType: entityTypeFilter.trim() || undefined,
        action: actionFilter.trim() || undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
      });
      downloadCsvFile('audit-logs.csv', csv);
      toast.success('Audit log CSV exported.', 'Export Complete');
    } catch (err) {
      const msg = isApiClientError(err) ? err.message : 'Unable to export audit logs.';
      toast.error(msg, 'Export Failed');
    } finally {
      setExporting(false);
    }
  };

  if (!isSuperAdmin) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-2">
        <ShieldAlert className="w-8 h-8 text-rose-500 mx-auto" />
        <h1 className="text-lg font-bold text-slate-900">Super Admin Access Required</h1>
        <p className="text-sm text-slate-500 max-w-md mx-auto">
          Immutable audit trail inspection is restricted exclusively to the Super Admin role.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-200">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Immutable Audit Trail
            </h1>
            <p className="text-sm text-slate-500">
              Super Admin review with filters and expandable before/after field diffs.
            </p>
          </div>
        </div>

        <Button variant="secondary" size="sm" disabled={exporting} onClick={handleExportCsv}>
          <Download className="w-4 h-4 mr-1.5" />
          {exporting ? 'Exporting...' : 'Export CSV'}
        </Button>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <input
          type="text"
          placeholder="Filter by User ID (UUID)"
          value={userIdFilter}
          onChange={(e) => {
            setUserIdFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-xs border border-slate-300 rounded-xl"
        />
        <input
          type="text"
          placeholder="Entity Type (e.g. VisitorRegister)"
          value={entityTypeFilter}
          onChange={(e) => {
            setEntityTypeFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-xs border border-slate-300 rounded-xl"
        />
        <input
          type="text"
          placeholder="Action (e.g. HOTEL_UPDATED)"
          value={actionFilter}
          onChange={(e) => {
            setActionFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-xs border border-slate-300 rounded-xl"
        />
        <input
          type="date"
          aria-label="Audit logs from date"
          value={fromDate}
          onChange={(e) => {
            setFromDate(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-xs border border-slate-300 rounded-xl"
        />
        <input
          type="date"
          aria-label="Audit logs to date"
          value={toDate}
          onChange={(e) => {
            setToDate(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-xs border border-slate-300 rounded-xl"
        />
      </div>

      {/* Table with Expandable Before & After Diff */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
        {isLoading ? (
          <div className="h-48 animate-pulse" />
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
              <tr>
                <th className="px-4 py-3 w-10">Diff</th>
                <th className="px-4 py-3">Timestamp</th>
                <th className="px-4 py-3">Actor</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Entity</th>
                <th className="px-4 py-3">Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {!data || data.items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    No matching audit log entries found.
                  </td>
                </tr>
              ) : (
                data.items.map((log) => {
                  const isExpanded = expandedId === log.id;
                  const diffRows = isExpanded ? buildFieldDiff(log.before, log.after) : [];
                  return (
                    <React.Fragment key={log.id}>
                      <tr
                        onClick={() => setExpandedId(isExpanded ? null : log.id)}
                        className="hover:bg-slate-50 cursor-pointer transition"
                      >
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            aria-label={isExpanded ? 'Collapse diff' : 'Expand diff'}
                            className="p-1 rounded hover:bg-slate-200/70 text-slate-500"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4" />
                            ) : (
                              <ChevronRight className="w-4 h-4" />
                            )}
                          </button>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                          {new Date(log.createdAt).toLocaleString()}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">
                            {log.user
                              ? `${log.user.firstName} ${log.user.lastName}`.trim()
                              : log.userId}
                          </div>
                          <div className="text-[11px] text-slate-500">{log.user?.email ?? ''}</div>
                        </td>
                        <td className="px-4 py-3 font-mono font-semibold text-emerald-800">
                          {log.action}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">{log.entityType}</div>
                          <div className="text-[11px] font-mono text-slate-500">{log.entityId}</div>
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {log.before !== null && log.after !== null
                            ? 'Before & After state captured — click to diff'
                            : log.after !== null
                            ? 'After payload captured — click to inspect'
                            : 'No diff payload'}
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-slate-50/90">
                          <td colSpan={6} className="px-6 py-4 space-y-4">
                            {diffRows.length > 0 && (
                              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                                <div className="px-3 py-2 bg-slate-100 border-b border-slate-200 font-bold text-[11px] uppercase tracking-wider text-slate-700">
                                  Field-Level Before / After Diff
                                </div>
                                <table className="w-full text-left text-xs">
                                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                                    <tr>
                                      <th className="px-3 py-2">Field</th>
                                      <th className="px-3 py-2">Diff</th>
                                      <th className="px-3 py-2">Before</th>
                                      <th className="px-3 py-2">After</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {diffRows.map((d) => (
                                      <tr key={d.field}>
                                        <td className="px-3 py-1.5 font-mono font-semibold text-slate-800">
                                          {d.field}
                                        </td>
                                        <td className="px-3 py-1.5">
                                          <span
                                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                              d.status === 'CHANGED'
                                                ? 'bg-amber-100 text-amber-800'
                                                : d.status === 'ADDED'
                                                ? 'bg-emerald-100 text-emerald-800'
                                                : d.status === 'REMOVED'
                                                ? 'bg-rose-100 text-rose-800'
                                                : 'bg-slate-100 text-slate-600'
                                            }`}
                                          >
                                            {d.status}
                                          </span>
                                        </td>
                                        <td className="px-3 py-1.5 font-mono text-rose-700 break-all">
                                          {d.beforeVal}
                                        </td>
                                        <td className="px-3 py-1.5 font-mono text-emerald-700 break-all">
                                          {d.afterVal}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}

                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                              <div>
                                <div className="text-[11px] font-bold text-slate-700 mb-1">
                                  Raw Before JSON
                                </div>
                                <pre className="text-[11px] bg-white border border-slate-200 rounded-xl p-3 overflow-x-auto max-h-56">
                                  {log.before !== null
                                    ? JSON.stringify(log.before, null, 2)
                                    : 'null'}
                                </pre>
                              </div>
                              <div>
                                <div className="text-[11px] font-bold text-slate-700 mb-1">
                                  Raw After JSON
                                </div>
                                <pre className="text-[11px] bg-white border border-slate-200 rounded-xl p-3 overflow-x-auto max-h-56">
                                  {log.after !== null
                                    ? JSON.stringify(log.after, null, 2)
                                    : 'null'}
                                </pre>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination */}
      {data && (
        <div className="flex items-center justify-between text-xs text-slate-600">
          <span>
            Page {data.pagination.page} of {data.pagination.totalPages} ({data.pagination.total} total)
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft className="w-4 h-4" />
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={page >= data.pagination.totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              <ChevronRight className="w-4 h-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
