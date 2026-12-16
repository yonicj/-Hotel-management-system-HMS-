'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Download, ShieldAlert, ShieldCheck } from 'lucide-react';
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

export default function AuditLogsPage() {
  const user = useAuthStore((s) => s.user);
  const toast = useToast();

  const [page, setPage] = useState(1);
  const [userIdFilter, setUserIdFilter] = useState('');
  const [entityTypeFilter, setEntityTypeFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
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
              Super Admin review of security, financial, and personal-data access logs with before/after JSON.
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

      {/* Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
        {isLoading ? (
          <div className="h-48 animate-pulse" />
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
              <tr>
                <th className="px-4 py-3">Timestamp</th>
                <th className="px-4 py-3">Actor</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Entity</th>
                <th className="px-4 py-3">Before JSON</th>
                <th className="px-4 py-3">After JSON</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 align-top">
              {!data || data.items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    No matching audit log entries found.
                  </td>
                </tr>
              ) : (
                data.items.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/60">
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
                    <td className="px-4 py-3 max-w-xs">
                      {log.before !== null ? (
                        <pre className="text-[11px] bg-slate-50 border border-slate-200 rounded-lg p-2 overflow-x-auto max-h-32">
                          {JSON.stringify(log.before, null, 2)}
                        </pre>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 max-w-xs">
                      {log.after !== null ? (
                        <pre className="text-[11px] bg-slate-50 border border-slate-200 rounded-lg p-2 overflow-x-auto max-h-32">
                          {JSON.stringify(log.after, null, 2)}
                        </pre>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))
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
