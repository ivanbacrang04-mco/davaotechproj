import React, { useEffect, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, KeyRound, ShieldAlert, UserCheck, UserPlus } from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import { findStaffSelfSnapshot, saveStaffSelfSnapshot } from '../../lib/staffVault.ts';
import { BrandLogoMark } from '../BrandMark.tsx';
import type { UserSession } from '../../shared/types.ts';

const STAFF_ROLES = ['Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff'];

export function StaffLoginPage() {
  const { user, loginSession, logoutSession, navigate, notify } = useApp();
  const [viewMode, setViewMode] = useState<'login' | 'register' | 'forgot'>('login');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showLoginPw, setShowLoginPw] = useState(false);
  const [regFullName, setRegFullName] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPw, setRegConfirmPw] = useState('');
  const [showRegPw, setShowRegPw] = useState(false);
  const [showRegConfirmPw, setShowRegConfirmPw] = useState(false);
  const [resetRequested, setResetRequested] = useState(false);
  const [resetCode, setResetCode] = useState('');
  const [newResetPw, setNewResetPw] = useState('');
  const [showResetPw, setShowResetPw] = useState(false);
  const [resetHint, setResetHint] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (user && STAFF_ROLES.includes(user.role)) {
      navigate('/staff');
    }
  }, [user, navigate]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const restoreSnapshot = findStaffSelfSnapshot(identifier);
      const res = await apiFetch<{ token: string; user: UserSession; staffSnapshot?: string }>(
        '/api/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({
            identifier,
            password,
            portal: 'staff',
            ...(restoreSnapshot ? { restoreSnapshot } : {}),
          }),
        }
      );
      if (res.staffSnapshot) {
        saveStaffSelfSnapshot(res.user, res.staffSnapshot);
      }
      loginSession(res.token, res.user);
      notify(`Signed in to Staff Portal (@${res.user.username || res.user.fullName}).`, 'success');
      navigate('/staff');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Invalid staff credentials.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (regPassword !== regConfirmPw) {
      setError('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<{ token: string; user: UserSession; staffSnapshot?: string }>(
        '/api/auth/staff/register',
        {
          method: 'POST',
          body: JSON.stringify({
            fullName: regFullName,
            username: regUsername,
            email: regEmail,
            password: regPassword,
          }),
        }
      );
      if (res.staffSnapshot) {
        saveStaffSelfSnapshot(res.user, res.staffSnapshot);
      }
      loginSession(res.token, res.user);
      notify(`Staff account @${res.user.username} created and signed in.`, 'success');
      navigate('/staff');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to create staff account.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgotRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setResetHint('');
    setSubmitting(true);
    try {
      const res = await apiFetch<{ message: string; sandboxResetCode?: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ identifier }),
      });
      setResetRequested(true);
      if (res.sandboxResetCode) {
        setResetCode(res.sandboxResetCode);
        setResetHint(`Preview Reset Code: ${res.sandboxResetCode}`);
      } else {
        setResetHint(res.message);
      }
      notify(res.message, 'info');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to request password reset.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ identifier, code: resetCode, newPassword: newResetPw }),
      });
      notify(res.message, 'success');
      setViewMode('login');
      setResetRequested(false);
      setResetCode('');
      setNewResetPw('');
      setResetHint('');
      setPassword('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setSubmitting(false);
    }
  };

  if (user && (user.role === 'Super Admin' || user.role === 'Admin')) {
    return (
      <div className="min-h-screen bg-[#07090E] text-[#F4F6FA] flex items-center justify-center px-4">
        <div className="max-w-md w-full bg-[#0F131C] border border-white/12 rounded-xl p-6 sm:p-8 space-y-4 text-center">
          <ShieldAlert className="w-6 h-6 text-[#0088FF] mx-auto" />
          <h1 className="font-display text-xl font-bold text-white">Signed In as Store Admin</h1>
          <p className="text-xs text-slate-400">
            You are currently authenticated as <strong>{user.fullName}</strong> ({user.role}). Use the full Admin Console or sign out to log into a Staff account.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            <button
              onClick={() => navigate('/admin')}
              className="flex-1 py-2.5 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB]"
            >
              Open Admin Console
            </button>
            <button
              onClick={() => logoutSession()}
              className="px-4 py-2.5 rounded-lg border border-white/15 text-xs text-slate-300 hover:bg-white/5"
            >
              Switch Account
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#07090E] text-[#F4F6FA] flex flex-col justify-center items-center px-4 py-12">
      <div className="w-full max-w-md space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BrandLogoMark className="w-5 h-5" />
            <span className="font-display text-sm sm:text-base font-bold tracking-tight">
              DAVAO TECH BARGAIN
            </span>
          </div>
          <button
            onClick={() => navigate('/')}
            className="text-xs text-slate-400 hover:text-white inline-flex items-center gap-1"
          >
            <ArrowLeft className="w-3 h-3" />
            Storefront
          </button>
        </div>

        <div className="bg-[#0F131C] border border-emerald-500/25 rounded-xl p-6 sm:p-8 space-y-6">
          {viewMode === 'forgot' ? (
            <>
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-2 text-xs font-medium text-emerald-400">
                  <KeyRound className="w-3.5 h-3.5" />
                  Staff Password Recovery
                </div>
                <h1 className="font-display text-2xl font-bold text-white">
                  Forgot Staff Password
                </h1>
                <p className="text-xs text-slate-400">
                  Enter your assigned Staff Username or Gmail / Email to generate a reset code.
                </p>
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
                  {error}
                </div>
              )}

              {resetHint && (
                <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 font-mono">
                  {resetHint}
                </div>
              )}

              {!resetRequested ? (
                <form onSubmit={handleForgotRequest} className="space-y-4">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Staff Username or Gmail / Email
                    </label>
                    <input
                      type="text"
                      required
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="staff_juan or staff@gmail.com"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-400"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-2.5 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {submitting ? 'Generating...' : 'Send Reset Code'}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleResetSubmit} className="space-y-4">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Reset Code</label>
                    <input
                      type="text"
                      required
                      value={resetCode}
                      onChange={(e) => setResetCode(e.target.value)}
                      placeholder="8-character code"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white font-mono uppercase focus:outline-none focus:border-emerald-400"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      New Password (min. 8 characters)
                    </label>
                    <div className="relative">
                      <input
                        type={showResetPw ? 'text' : 'password'}
                        required
                        minLength={8}
                        value={newResetPw}
                        onChange={(e) => setNewResetPw(e.target.value)}
                        className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-10 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-400"
                      />
                      <button
                        type="button"
                        onClick={() => setShowResetPw((v) => !v)}
                        aria-label={showResetPw ? 'Hide password' : 'Show password'}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                      >
                        {showResetPw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-2.5 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {submitting ? 'Updating...' : 'Reset Staff Password'}
                  </button>
                </form>
              )}

              <button
                type="button"
                onClick={() => {
                  setViewMode('login');
                  setError('');
                  setResetRequested(false);
                  setResetHint('');
                }}
                className="text-xs text-slate-400 hover:text-white"
              >
                Back to Staff Sign In
              </button>
            </>
          ) : viewMode === 'register' ? (
            <>
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-2 text-xs font-medium text-emerald-400">
                  <UserPlus className="w-3.5 h-3.5" />
                  New Staff Registration
                </div>
                <h1 className="font-display text-2xl font-bold text-white">
                  Create Staff Account
                </h1>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Direct access to Inventory, Sales & Orders, Payments, and Customer Inquiries.
                </p>
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
                  {error}
                </div>
              )}

              <form onSubmit={handleRegister} className="space-y-3.5">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    value={regFullName}
                    onChange={(e) => setRegFullName(e.target.value)}
                    placeholder="Maria Santos"
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3.5 py-2 text-sm text-white focus:outline-none focus:border-emerald-400"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Username *</label>
                    <input
                      type="text"
                      required
                      value={regUsername}
                      onChange={(e) => setRegUsername(e.target.value)}
                      placeholder="staff_maria"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3.5 py-2 text-sm text-white font-mono focus:outline-none focus:border-emerald-400"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Gmail / Email *</label>
                    <input
                      type="email"
                      required
                      value={regEmail}
                      onChange={(e) => setRegEmail(e.target.value)}
                      placeholder="staff@gmail.com"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3.5 py-2 text-sm text-white focus:outline-none focus:border-emerald-400"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Password (min 8 chars) *</label>
                    <div className="relative">
                      <input
                        type={showRegPw ? 'text' : 'password'}
                        required
                        minLength={8}
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-9 py-2 text-sm text-white focus:outline-none focus:border-emerald-400"
                      />
                      <button
                        type="button"
                        onClick={() => setShowRegPw((v) => !v)}
                        aria-label={showRegPw ? 'Hide password' : 'Show password'}
                        title={showRegPw ? 'Hide password' : 'View password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                      >
                        {showRegPw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Confirm Password *</label>
                    <div className="relative">
                      <input
                        type={showRegConfirmPw ? 'text' : 'password'}
                        required
                        minLength={8}
                        value={regConfirmPw}
                        onChange={(e) => setRegConfirmPw(e.target.value)}
                        className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-9 py-2 text-sm text-white focus:outline-none focus:border-emerald-400"
                      />
                      <button
                        type="button"
                        onClick={() => setShowRegConfirmPw((v) => !v)}
                        aria-label={showRegConfirmPw ? 'Hide confirm password' : 'Show confirm password'}
                        title={showRegConfirmPw ? 'Hide password' : 'View password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                      >
                        {showRegConfirmPw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                </div>
                {regConfirmPw.length > 0 && (
                  <p
                    className={`text-[11px] font-medium ${
                      regPassword === regConfirmPw ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {regPassword === regConfirmPw
                      ? 'Passwords match'
                      : 'Passwords do not match — click the eye icon to check'}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-500 disabled:opacity-50"
                >
                  {submitting ? 'Creating Staff Account...' : 'Create Staff Account'}
                </button>
              </form>

              <div className="pt-3 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <button
                  type="button"
                  onClick={() => {
                    setViewMode('login');
                    setError('');
                  }}
                  className="text-slate-300 hover:text-white"
                >
                  ← Back to Staff Sign In
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/admin/login')}
                  className="text-[#0088FF] hover:underline font-medium"
                >
                  Store Admin Login →
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-2 text-xs font-medium text-emerald-400">
                  <UserCheck className="w-3.5 h-3.5" />
                  Staff Operations Portal · Inventory, Sales & Payments
                </div>
                <h1 className="font-display text-2xl font-bold text-white">
                  Store Staff Sign In
                </h1>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Sign in with your Staff Username or Gmail / Email, or create a Staff account below.
                </p>
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
                  {error}
                </div>
              )}

              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">
                    Staff Username or Gmail / Email
                  </label>
                  <input
                    type="text"
                    required
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="staff_username or staff@gmail.com"
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-400"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs text-slate-300">Password</label>
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setViewMode('forgot');
                      }}
                      className="text-xs text-emerald-400 hover:underline"
                    >
                      Forgot Password?
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showLoginPw ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-10 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-400"
                    />
                    <button
                      type="button"
                      onClick={() => setShowLoginPw((v) => !v)}
                      aria-label={showLoginPw ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                    >
                      {showLoginPw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-500 disabled:opacity-50"
                >
                  {submitting ? 'Verifying...' : 'Sign In to Staff Portal'}
                </button>
              </form>

              <button
                type="button"
                onClick={() => {
                  setError('');
                  setViewMode('register');
                }}
                className="w-full py-2.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm font-semibold hover:bg-emerald-500/20 inline-flex items-center justify-center gap-2"
              >
                <UserPlus className="w-3.5 h-3.5" />
                Create Account
              </button>

              <div className="pt-4 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <span>Monitored by Store Admin</span>
                <button
                  type="button"
                  onClick={() => navigate('/admin/login')}
                  className="text-[#0088FF] hover:underline font-medium"
                >
                  Store Admin Login →
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
