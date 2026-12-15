'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Eye, EyeOff, Hotel, KeyRound, Lock, LogOut, ShieldAlert } from 'lucide-react';
import { useToast } from '@ehms/ui';
import { api, apiClient, isApiClientError } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';

export default function ChangePasswordPage() {
  const router = useRouter();
  const toast = useToast();
  const { user, token, setAuth, logout } = useAuthStore();

  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;

    async function verifySession() {
      let activeToken = token;
      try {
        if (!activeToken) {
          const refreshRes = await apiClient.post(
            '/auth/refresh',
            {},
            {
              headers: { 'X-Requested-With': 'XMLHttpRequest' },
              withCredentials: true,
            }
          );
          const payload = refreshRes.data?.data ?? refreshRes.data;
          activeToken = payload?.accessToken ?? null;
        }

        if (!activeToken) {
          if (mounted) router.replace('/login');
          return;
        }

        const meRes = await apiClient.get('/auth/me', {
          headers: { Authorization: `Bearer ${activeToken}` },
        });
        const freshUser = meRes.data?.data ?? meRes.data;

        if (mounted && freshUser) {
          setAuth(freshUser, activeToken);
          setIsCheckingAuth(false);
        }
      } catch {
        if (mounted) {
          logout();
          router.replace('/login');
        }
      }
    }

    verifySession();
    return () => {
      mounted = false;
    };
  }, [token, setAuth, logout, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (newPassword.length < 10) {
      setErrorMessage('New password must be at least 10 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMessage('New password and confirmation do not match.');
      return;
    }
    if (newPassword === currentPassword) {
      setErrorMessage('New password must be different from your current password.');
      return;
    }

    setIsSubmitting(true);
    try {
      await api.auth.changePassword({ currentPassword, newPassword });

      // Refresh session tokens because password change revokes prior refresh families
      if (user?.email) {
        try {
          const loginRes = await apiClient.post('/auth/login', {
            email: user.email,
            password: newPassword,
          });
          const loginData = loginRes.data?.data ?? loginRes.data;
          const freshToken = loginData?.accessToken;
          if (freshToken) {
            const meRes = await apiClient.get('/auth/me', {
              headers: { Authorization: `Bearer ${freshToken}` },
            });
            const freshUser = meRes.data?.data ?? meRes.data ?? loginData.user;
            setAuth({ ...freshUser, mustChangePassword: false }, freshToken);
            toast.success('Your password has been updated.', 'Password Changed');
            router.replace('/dashboard');
            return;
          }
        } catch {
          // Fall back to explicit login if background re-auth fails
        }
      }

      logout();
      toast.success(
        'Password updated. Please sign in with your new password.',
        'Password Changed'
      );
      router.replace('/login');
    } catch (err) {
      const msg = isApiClientError(err)
        ? err.message
        : 'Unable to update password. Verify your current password and try again.';
      setErrorMessage(msg);
      toast.error(msg, 'Password Change Failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await api.auth.logout();
    } catch {
      // Ignore logout network issues
    } finally {
      logout();
      router.replace('/login');
    }
  };

  if (isCheckingAuth) {
    return (
      <div className="min-h-screen bg-slate-900 flex flex-col items-center justify-center p-6 text-white">
        <div className="w-10 h-10 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin mb-3" />
        <p className="text-xs text-slate-400">Verifying security session...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-emerald-950 flex flex-col justify-center items-center p-4">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <div className="inline-flex items-center justify-center p-3 bg-emerald-500/10 border border-emerald-500/20 rounded-2xl text-emerald-400">
            <Hotel className="w-7 h-7" />
          </div>
          <h1 className="text-2xl font-bold text-white">Update Your Password</h1>
          <p className="text-xs text-slate-400">
            Signed in as <strong className="text-slate-200">{user?.email}</strong>
          </p>
        </div>

        <div className="bg-white rounded-2xl shadow-2xl border border-white/20 p-7 space-y-5">
          {user?.mustChangePassword && (
            <div
              role="alert"
              className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 flex items-start gap-2.5 text-xs text-amber-950"
            >
              <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">Password Change Required</div>
                <p className="mt-0.5 text-amber-900">
                  Before accessing dashboard operations, set a new personal password of at least 10
                  characters.
                </p>
              </div>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-800"
            >
              {errorMessage}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="cp-current"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Current / Temporary Password <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="cp-current"
                  type={showPasswords ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full pl-9 pr-10 py-2.5 text-sm border border-slate-300 rounded-xl"
                />
                <button
                  type="button"
                  onClick={() => setShowPasswords((v) => !v)}
                  aria-label={showPasswords ? 'Hide passwords' : 'Show passwords'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                >
                  {showPasswords ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="cp-new" className="block text-xs font-semibold text-slate-700 mb-1">
                New Password <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="cp-new"
                  type={showPasswords ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  minLength={10}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 10 characters"
                  className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-xl"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="cp-confirm"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Confirm New Password <span className="text-rose-500">*</span>
              </label>
              <input
                id="cp-confirm"
                type={showPasswords ? 'text' : 'password'}
                autoComplete="new-password"
                required
                minLength={10}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl"
              />
            </div>

            <button
              type="submit"
              disabled={isSubmitting || !currentPassword || newPassword.length < 10}
              className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition disabled:opacity-50"
            >
              {isSubmitting ? 'Updating Password...' : 'Save New Password'}
            </button>
          </form>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
            {!user?.mustChangePassword ? (
              <button
                type="button"
                onClick={() => router.push('/dashboard')}
                className="text-slate-600 hover:text-slate-900 font-medium"
              >
                ← Back to Dashboard
              </button>
            ) : (
              <span className="text-slate-400">Required security step</span>
            )}
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 text-rose-700 hover:text-rose-900 font-semibold"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
