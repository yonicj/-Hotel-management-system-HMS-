'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Lock, Save, ShieldCheck } from 'lucide-react';
import { useToast } from '@ehms/ui';
import { PERMISSIONS } from '@ehms/config';
import type { PermissionItem, RoleItem } from '@ehms/api-client';
import { api, isApiClientError } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';
import { hasPermission } from '@/features/billing/utils';

export function RolesMatrixSection() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const currentUser = useAuthStore((s) => s.user);
  const canUpdateRoles = hasPermission(currentUser, PERMISSIONS.ROLES_UPDATE);

  const { data: roles = [], isLoading: isLoadingRoles } = useQuery<RoleItem[]>({
    queryKey: ['roles', 'list'],
    queryFn: () => api.roles.listRoles(),
  });

  const { data: permissions = [], isLoading: isLoadingPerms } = useQuery<PermissionItem[]>({
    queryKey: ['permissions', 'list'],
    queryFn: () => api.roles.listPermissions(),
  });

  const editableRoles = useMemo(() => roles.filter((r) => r.isEditable), [roles]);
  const [selectedRoleId, setSelectedRoleId] = useState<string>('');
  const [pickedPermIds, setPickedPermIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (editableRoles.length === 0) return;
    const generalStaff = editableRoles.find((r) => r.name === 'General Staff');
    const target = editableRoles.find((r) => r.id === selectedRoleId) || generalStaff || editableRoles[0];
    if (target) {
      setSelectedRoleId(target.id);
      setPickedPermIds(new Set(target.rolePermissions.map((rp) => rp.permissionId)));
    }
  }, [editableRoles, selectedRoleId]);

  const activeEditableRole = useMemo(
    () => editableRoles.find((r) => r.id === selectedRoleId) ?? null,
    [editableRoles, selectedRoleId]
  );

  const groupedPermissions = useMemo(() => {
    const groups = new Map<string, PermissionItem[]>();
    for (const p of permissions) {
      const list = groups.get(p.resource) ?? [];
      list.push(p);
      groups.set(p.resource, list);
    }
    return Array.from(groups.entries()).map(([resource, items]) => ({
      resource,
      items,
    }));
  }, [permissions]);

  const rolePermKeySets = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const role of roles) {
      map.set(
        role.id,
        new Set(role.rolePermissions.map((rp) => rp.permissionId))
      );
    }
    return map;
  }, [roles]);

  const savePermissionsMutation = useMutation({
    mutationFn: () =>
      api.roles.updateRolePermissions(activeEditableRole!.id, {
        permissionIds: Array.from(pickedPermIds),
      }),
    onSuccess: (updated) => {
      toast.success(
        `Saved ${updated.rolePermissions.length} permissions for ${updated.name} (Redis permission cache cleared).`,
        'Role Permissions Updated'
      );
      queryClient.invalidateQueries({ queryKey: ['roles'] });
    },
    onError: (err) => {
      toast.error(
        isApiClientError(err) ? err.message : 'Unable to save permissions',
        'Update Failed'
      );
    },
  });

  if (isLoadingRoles || isLoadingPerms) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-6 h-80 animate-pulse" />
    );
  }

  return (
    <div className="space-y-6">
      {/* Editable Role Permission Picker (General Staff / Custom Roles) */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-emerald-600" />
              General Staff & Editable Role Permission Picker
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              The five seeded core roles (Super Admin, Hotel Manager, Receptionist, Housekeeper,
              Accountant) are read-only. General Staff permissions can be tailored below.
            </p>
          </div>

          {editableRoles.length > 0 && (
            <div className="flex items-center gap-2">
              <label htmlFor="editable-role-select" className="text-xs font-semibold text-slate-700">
                Editing Role:
              </label>
              <select
                id="editable-role-select"
                value={selectedRoleId}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelectedRoleId(id);
                  const found = editableRoles.find((r) => r.id === id);
                  if (found) {
                    setPickedPermIds(new Set(found.rolePermissions.map((rp) => rp.permissionId)));
                  }
                }}
                className="px-3 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-xl"
              >
                {editableRoles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {!activeEditableRole ? (
          <div className="text-xs text-slate-500">
            No editable roles found in this workspace.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {groupedPermissions.map(({ resource, items }) => {
                const allSelected = items.every((i) => pickedPermIds.has(i.id));
                return (
                  <div
                    key={resource}
                    className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 space-y-2.5"
                  >
                    <div className="flex items-center justify-between border-b border-slate-200 pb-1.5">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-800">
                        {resource.replace(/_/g, ' ')}
                      </span>
                      {canUpdateRoles && (
                        <button
                          type="button"
                          onClick={() => {
                            setPickedPermIds((prev) => {
                              const next = new Set(prev);
                              if (allSelected) {
                                items.forEach((i) => next.delete(i.id));
                              } else {
                                items.forEach((i) => next.add(i.id));
                              }
                              return next;
                            });
                          }}
                          className="text-[11px] font-semibold text-emerald-700 hover:underline"
                        >
                          {allSelected ? 'Clear' : 'Select All'}
                        </button>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      {items.map((perm) => {
                        const checked = pickedPermIds.has(perm.id);
                        return (
                          <label
                            key={perm.id}
                            className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              disabled={!canUpdateRoles}
                              checked={checked}
                              onChange={(e) => {
                                setPickedPermIds((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.add(perm.id);
                                  else next.delete(perm.id);
                                  return next;
                                });
                              }}
                              className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                            />
                            <span className="font-mono text-[11px]">
                              {perm.resource}:{perm.action}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {canUpdateRoles && (
              <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                <span className="text-xs text-slate-500">
                  Selected: <strong>{pickedPermIds.size}</strong> of {permissions.length}{' '}
                  permissions for <strong>{activeEditableRole.name}</strong>
                </span>
                <button
                  type="button"
                  disabled={savePermissionsMutation.isPending}
                  onClick={() => savePermissionsMutation.mutate()}
                  className="px-4 py-2 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center gap-1.5 shadow-sm disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savePermissionsMutation.isPending
                    ? 'Saving Permissions...'
                    : `Save ${activeEditableRole.name} Permissions`}
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {/* Full Read-Only + Live Role Permission Matrix */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 bg-slate-50/70 border-b border-slate-200">
          <h3 className="text-sm font-bold text-slate-900">Complete Role Permission Matrix</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Side-by-side capability overview across all system and custom roles.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                <th className="px-4 py-3 sticky left-0 bg-slate-50 z-10 min-w-[200px]">
                  Permission
                </th>
                {roles.map((role) => (
                  <th key={role.id} className="px-3 py-3 text-center whitespace-nowrap">
                    <div className="font-bold text-slate-900">{role.name}</div>
                    <div className="text-[10px] font-medium text-slate-500 inline-flex items-center gap-1 mt-0.5">
                      {!role.isEditable && <Lock className="w-2.5 h-2.5" />}
                      {role.isEditable ? 'Editable' : 'Read-Only'}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {permissions.map((perm) => (
                <tr key={perm.id} className="hover:bg-slate-50/60">
                  <td className="px-4 py-2 sticky left-0 bg-white font-mono text-[11px] text-slate-800 border-r border-slate-100">
                    {perm.resource}:{perm.action}
                  </td>
                  {roles.map((role) => {
                    const isSuper =
                      role.name === 'Super Admin' || role.name === 'SUPER_ADMIN';
                    const has = isSuper || Boolean(rolePermKeySets.get(role.id)?.has(perm.id));
                    return (
                      <td key={`${role.id}-${perm.id}`} className="px-3 py-2 text-center">
                        {has ? (
                          <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <Check className="w-3 h-3" />
                          </span>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
