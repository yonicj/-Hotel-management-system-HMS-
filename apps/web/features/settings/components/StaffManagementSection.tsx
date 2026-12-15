'use client';

import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  RefreshCw,
  Shield,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  Column,
  ConfirmDialog,
  DataTable,
  SlideOverDrawer,
  StatusPill,
  useToast,
} from '@ehms/ui';
import { PERMISSIONS } from '@ehms/config';
import type { ResetPasswordResponse, RoleItem, StaffUserItem } from '@ehms/api-client';
import { api, isApiClientError } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';
import { formatDateTime, hasPermission, isManagerOrAdminRole } from '@/features/billing/utils';

function isSuperAdminRole(roleName?: string | null): boolean {
  return roleName === 'Super Admin' || roleName === 'SUPER_ADMIN';
}

export function StaffManagementSection() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const currentUser = useAuthStore((s) => s.user);

  const canCreateUser = hasPermission(currentUser, PERMISSIONS.USERS_CREATE);
  const canUpdateUser = hasPermission(currentUser, PERMISSIONS.USERS_UPDATE);
  const canResetPassword = isManagerOrAdminRole(currentUser?.role) && canUpdateUser;
  const callerIsSuperAdmin = isSuperAdminRole(currentUser?.role);

  // Create Staff Drawer
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [roleId, setRoleId] = useState('');
  const [mustChangePassword, setMustChangePassword] = useState(true);

  // Change Role Drawer
  const [roleTarget, setRoleTarget] = useState<StaffUserItem | null>(null);
  const [newRoleId, setNewRoleId] = useState('');

  // Deactivate Confirmation
  const [deactivateTarget, setDeactivateTarget] = useState<StaffUserItem | null>(null);

  // One-Time Temporary Password Display
  const [resetResult, setResetResult] = useState<ResetPasswordResponse | null>(null);
  const [copiedTempPass, setCopiedTempPass] = useState(false);

  const {
    data: usersResponse,
    isLoading: isLoadingUsers,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ['users', 'list'],
    queryFn: () => api.users.list({ page: 1, limit: 100 }),
  });

  const { data: roles = [] } = useQuery<RoleItem[]>({
    queryKey: ['roles', 'list'],
    queryFn: () => api.roles.listRoles(),
  });

  const assignableRoles = useMemo(
    () => roles.filter((r) => callerIsSuperAdmin || !isSuperAdminRole(r.name)),
    [roles, callerIsSuperAdmin]
  );

  const users = usersResponse?.users ?? [];

  const createMutation = useMutation({
    mutationFn: () =>
      api.users.create({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: email.trim(),
        password,
        roleId,
        mustChangePassword,
      }),
    onSuccess: (created) => {
      setIsCreateOpen(false);
      setFirstName('');
      setLastName('');
      setEmail('');
      setPassword('');
      setMustChangePassword(true);
      toast.success(`Created staff account for ${created.email}.`, 'Staff Added');
      queryClient.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (err) => {
      toast.error(isApiClientError(err) ? err.message : 'Unable to create user', 'Create Failed');
    },
  });

  const assignRoleMutation = useMutation({
    mutationFn: () => api.users.assignRole(roleTarget!.id, newRoleId),
    onSuccess: () => {
      setRoleTarget(null);
      toast.success('Staff member role updated.', 'Role Updated');
      queryClient.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (err) => {
      toast.error(isApiClientError(err) ? err.message : 'Unable to change role', 'Role Error');
    },
  });

  const toggleActiveMutation = useMutation({
    mutationFn: (u: StaffUserItem) =>
      u.isActive ? api.users.deactivate(u.id) : api.users.update(u.id, { isActive: true }),
    onSuccess: (updated) => {
      setDeactivateTarget(null);
      toast.success(
        updated.isActive
          ? `${updated.email} reactivated.`
          : `${updated.email} deactivated and blocked from sign-in.`,
        updated.isActive ? 'User Activated' : 'User Deactivated'
      );
      queryClient.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (err) => {
      toast.error(
        isApiClientError(err) ? err.message : 'Unable to update staff status',
        'Action Failed'
      );
    },
  });

  const resetPasswordMutation = useMutation({
    mutationFn: (u: StaffUserItem) => api.users.resetPassword(u.id),
    onSuccess: (res) => {
      setCopiedTempPass(false);
      setResetResult(res);
      toast.success(
        `One-time temporary password generated for ${res.email}.`,
        'Password Reset'
      );
      queryClient.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (err) => {
      toast.error(
        isApiClientError(err) ? err.message : 'Unable to reset password',
        'Reset Failed'
      );
    },
  });

  const handleCopyTempPassword = async () => {
    if (!resetResult?.temporaryPassword) return;
    try {
      await navigator.clipboard.writeText(resetResult.temporaryPassword);
      setCopiedTempPass(true);
      toast.info('Temporary password copied to clipboard.', 'Copied');
    } catch {
      toast.warning('Copy failed — please select and copy the password manually.', 'Clipboard');
    }
  };

  const columns: Column<StaffUserItem>[] = [
    {
      key: 'name',
      header: 'Staff Member',
      render: (u) => (
        <div>
          <div className="text-xs font-bold text-slate-900 flex items-center gap-2">
            <span>
              {u.firstName} {u.lastName}
            </span>
            {u.mustChangePassword && (
              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">
                Must change password
              </span>
            )}
          </div>
          <div className="text-[11px] text-slate-500">{u.email}</div>
        </div>
      ),
    },
    {
      key: 'role',
      header: 'Role',
      render: (u) => (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 text-xs font-semibold">
          <Shield className="w-3 h-3 text-emerald-600" />
          {u.role?.name}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (u) => (
        <StatusPill
          status={u.isActive ? 'AVAILABLE' : 'OUT_OF_SERVICE'}
          label={u.isActive ? 'Active' : 'Deactivated'}
          size="sm"
        />
      ),
    },
    {
      key: 'lastLogin',
      header: 'Last Sign In',
      render: (u) => (
        <span className="text-xs text-slate-600">
          {u.lastLogin ? formatDateTime(u.lastLogin) : 'Never'}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (u) => {
        const targetRestricted = isSuperAdminRole(u.role?.name) && !callerIsSuperAdmin;
        if (!canUpdateUser || targetRestricted) {
          return <span className="text-[11px] text-slate-400">Protected</span>;
        }
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setRoleTarget(u);
                setNewRoleId(u.roleId);
              }}
              className="px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              Change Role
            </button>

            {canResetPassword && (
              <button
                type="button"
                disabled={resetPasswordMutation.isPending}
                onClick={() => resetPasswordMutation.mutate(u)}
                className="px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-blue-200 text-blue-700 hover:bg-blue-50 inline-flex items-center gap-1"
              >
                <KeyRound className="w-3 h-3" />
                Reset Password
              </button>
            )}

            {u.isActive ? (
              u.id !== currentUser?.id && (
                <button
                  type="button"
                  onClick={() => setDeactivateTarget(u)}
                  className="px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-amber-200 text-amber-800 hover:bg-amber-50 inline-flex items-center gap-1"
                >
                  <Ban className="w-3 h-3" />
                  Deactivate
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={() => toggleActiveMutation.mutate(u)}
                className="px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-emerald-200 text-emerald-700 hover:bg-emerald-50 inline-flex items-center gap-1"
              >
                <CheckCircle2 className="w-3 h-3" />
                Reactivate
              </button>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-600" />
            Hotel Staff Accounts ({users.length})
          </h2>
          <p className="text-xs text-slate-500">
            Staff members are deactivated rather than deleted to preserve financial and audit history.
          </p>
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

          {canCreateUser && (
            <button
              type="button"
              onClick={() => {
                setRoleId(assignableRoles[0]?.id || '');
                setIsCreateOpen(true);
              }}
              className="px-4 py-2 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center gap-1.5 shadow-sm"
            >
              <UserPlus className="w-3.5 h-3.5" />
              Add Staff Member
            </button>
          )}
        </div>
      </div>

      {/* One-Time Temporary Password Banner (shown once!) */}
      {resetResult && (
        <div
          role="alert"
          className="rounded-2xl bg-blue-50 border border-blue-200 p-5 space-y-3"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <KeyRound className="w-5 h-5 text-blue-700 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-bold text-blue-950">
                  One-Time Temporary Password Generated for {resetResult.email}
                </h3>
                <p className="text-xs text-blue-800 mt-0.5">
                  Copy and share this temporary password now. It is shown <strong>only once</strong>{' '}
                  and the user will be forced to change it immediately after signing in.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setResetResult(null)}
              className="px-3 py-1 text-xs font-semibold rounded-lg border border-blue-200 bg-white text-blue-900 hover:bg-blue-100"
            >
              Dismiss
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 bg-white border border-blue-200 rounded-xl px-4 py-3">
            <code className="font-mono text-sm font-bold text-slate-900 select-all">
              {resetResult.temporaryPassword}
            </code>
            <button
              type="button"
              onClick={handleCopyTempPassword}
              className="ml-auto px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 text-white inline-flex items-center gap-1.5"
            >
              {copiedTempPass ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedTempPass ? 'Copied' : 'Copy Password'}
            </button>
          </div>
        </div>
      )}

      <DataTable
        data={users}
        columns={columns}
        isLoading={isLoadingUsers}
        emptyState={
          <div className="py-10 text-center text-xs text-slate-500">
            No staff users found for this hotel.
          </div>
        }
      />

      {/* Create Staff Drawer */}
      <SlideOverDrawer
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        title="Add Staff Member"
        description="Creates a hotel-scoped user account with an initial password (min 10 characters)."
        size="sm"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMutation.mutate();
          }}
          className="space-y-4"
        >
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="staff-first" className="block text-xs font-semibold text-slate-700 mb-1">
                First Name <span className="text-rose-500">*</span>
              </label>
              <input
                id="staff-first"
                type="text"
                required
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label htmlFor="staff-last" className="block text-xs font-semibold text-slate-700 mb-1">
                Last Name <span className="text-rose-500">*</span>
              </label>
              <input
                id="staff-last"
                type="text"
                required
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div>
            <label htmlFor="staff-email" className="block text-xs font-semibold text-slate-700 mb-1">
              Work Email <span className="text-rose-500">*</span>
            </label>
            <input
              id="staff-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label htmlFor="staff-role" className="block text-xs font-semibold text-slate-700 mb-1">
              Assigned Role <span className="text-rose-500">*</span>
            </label>
            <select
              id="staff-role"
              required
              value={roleId}
              onChange={(e) => setRoleId(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
            >
              {assignableRoles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="staff-pass" className="block text-xs font-semibold text-slate-700 mb-1">
              Initial Password (min 10 chars) <span className="text-rose-500">*</span>
            </label>
            <input
              id="staff-pass"
              type="password"
              required
              minLength={10}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={mustChangePassword}
              onChange={(e) => setMustChangePassword(e.target.checked)}
              className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            Require password change on first login
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setIsCreateOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                createMutation.isPending ||
                !firstName.trim() ||
                !lastName.trim() ||
                !email.trim() ||
                password.length < 10 ||
                !roleId
              }
              className="px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl disabled:opacity-50"
            >
              {createMutation.isPending ? 'Creating...' : 'Create Staff Member'}
            </button>
          </div>
        </form>
      </SlideOverDrawer>

      {/* Change Role Drawer */}
      <SlideOverDrawer
        isOpen={Boolean(roleTarget)}
        onClose={() => setRoleTarget(null)}
        title={`Change Role — ${roleTarget?.firstName} ${roleTarget?.lastName}`}
        description={roleTarget?.email}
        size="sm"
      >
        {roleTarget && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              assignRoleMutation.mutate();
            }}
            className="space-y-4"
          >
            <div>
              <label htmlFor="assign-role-select" className="block text-xs font-semibold text-slate-700 mb-1">
                New Role
              </label>
              <select
                id="assign-role-select"
                value={newRoleId}
                onChange={(e) => setNewRoleId(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
              >
                {assignableRoles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRoleTarget(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={assignRoleMutation.isPending || !newRoleId}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-xl disabled:opacity-50"
              >
                {assignRoleMutation.isPending ? 'Saving...' : 'Update Role'}
              </button>
            </div>
          </form>
        )}
      </SlideOverDrawer>

      {/* Deactivate Confirmation */}
      <ConfirmDialog
        isOpen={Boolean(deactivateTarget)}
        onClose={() => setDeactivateTarget(null)}
        onConfirm={() => {
          if (deactivateTarget) {
            toggleActiveMutation.mutate(deactivateTarget);
          }
        }}
        title={`Deactivate ${deactivateTarget?.firstName} ${deactivateTarget?.lastName}`}
        variant="warning"
        confirmText={toggleActiveMutation.isPending ? 'Deactivating...' : 'Deactivate User'}
        isLoading={toggleActiveMutation.isPending}
        message={
          <div className="flex items-start gap-2 text-xs">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              {deactivateTarget?.email} will immediately lose access to sign in. Their past audit
              logs and billing records are preserved.
            </span>
          </div>
        }
      />
    </div>
  );
}
