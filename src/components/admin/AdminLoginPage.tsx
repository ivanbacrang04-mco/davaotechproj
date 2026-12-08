import React, { useEffect, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import { BrandLogoMark } from '../BrandMark.tsx';
import type { UserSession } from '../../shared/types.ts';

export function AdminLoginPage() {
  const { user, loginSession, navigate, notify } = useApp();
  const [bootstrapStatus, setBootstrapStatus] = useState<{
    needsFirstRunSetup: boolean;
    envPasscodeConfigured: boolean;
    superAdminExists: boolean;
  } | null>(null);

  const [viewMode, setViewMode] = useState<'login' | 'forgot'>('login');
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [resetRequested, setResetRequested] = useState(false);
  const [resetCode, setResetCode] = useState('');
  const [newResetPw, setNewResetPw] = useState('');
  const [showResetPw, setShowResetPw] = useState(false);
  const [resetHint, setResetHint] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (user && (user.role === 'Super Admin' || user.role === 'Admin')) {
      navigate('/admin');
      return;
    }
    apiFetch<typeof bootstrapStatus>('/api/auth/bootstrap-status')
      .then(setBootstrapStatus)
      .catch(() => setBootstrapStatus({ needsFirstRunSetup: false, envPasscodeConfigured: false, superAdminExists: true }));
  }, [user, navigate]);

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await apiFetch<{ token: string; user: UserSession }>('/api/auth/admin/bootstrap', {
        method: 'POST',
        body: JSON.stringify({ fullName, username, email, password }),
      });
      loginSession(res.token, res.user);
      notify('Super Admin account initialized and signed in.', 'success');
      navigate('/admin');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to initialize Super Admin.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await apiFetch<{ token: string; user: UserSession }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password, portal: 'admin' }),
      });
      loginSession(res.token, res.user);
      notify(`Signed in to Admin Console as ${res.user.role}.`, 'success');
      navigate('/admin');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Invalid admin credentials.');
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

        <div className="bg-[#0F131C] border border-white/12 rounded-xl p-6 sm:p-8 space-y-6">
          {bootstrapStatus?.needsFirstRunSetup ? (
            <>
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-2 text-xs font-medium text-[#0088FF]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  First-Run Owner Setup
                </div>
                <h1 className="font-display text-2xl font-bold text-white">
                  Claim Super Admin Account
                </h1>
                <p className="text-xs text-slate-400 leading-relaxed">
                  No Super Admin account exists yet. Create the sole store owner account below to lock initial setup and access the private Admin Dashboard.
                </p>
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
                  {error}
                </div>
              )}

              <form onSubmit={handleBootstrap} className="space-y-4">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">Owner Full Name</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Store Owner"
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[#0088FF]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">Admin Username</label>
                  <input
                    type="text"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="admin_owner"
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[#0088FF]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">Admin Gmail / Email</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="owner@gmail.com"
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[#0088FF]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">
                    Password (min. 8 characters)
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Choose a strong password"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-10 py-2.5 text-sm text-white focus:outline-none focus:border-[#0088FF]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                    >
                      {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB] disabled:opacity-50"
                >
                  {submitting ? 'Initializing...' : 'Claim Super Admin & Enter Dashboard'}
                </button>
              </form>
            </>
          ) : viewMode === 'forgot' ? (
            <>
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-2 text-xs font-medium text-[#0088FF]">
                  <KeyRound className="w-3.5 h-3.5" />
                  Admin Password Recovery
                </div>
                <h1 className="font-display text-2xl font-bold text-white">
                  Forgot Admin Password
                </h1>
                <p className="text-xs text-slate-400">
                  Enter your Admin Username or Gmail / Email to generate a reset code.
                </p>
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
                  {error}
                </div>
              )}

              {resetHint && (
                <div className="p-3 rounded-lg bg-[#0088FF]/10 border border-[#0088FF]/30 text-xs text-slate-200 font-mono">
                  {resetHint}
                </div>
              )}

              {!resetRequested ? (
                <form onSubmit={handleForgotRequest} className="space-y-4">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Username or Gmail / Email
                    </label>
                    <input
                      type="text"
                      required
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="owner or owner@gmail.com"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[#0088FF]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB] disabled:opacity-50"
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
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white font-mono uppercase focus:outline-none focus:border-[#0088FF]"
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
                        className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-10 py-2.5 text-sm text-white focus:outline-none focus:border-[#0088FF]"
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
                    className="w-full py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB] disabled:opacity-50"
                  >
                    {submitting ? 'Updating...' : 'Reset Admin Password'}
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
                Back to Admin Sign In
              </button>
            </>
          ) : (
            <>
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-2 text-xs font-medium text-[#0088FF]">
                  <Lock className="w-3.5 h-3.5" />
                  Single Store Admin Only
                </div>
                <h1 className="font-display text-2xl font-bold text-white">
                  Store Admin Sign In
                </h1>
                <p className="text-xs text-slate-400">
                  Sign in with your Admin Username or Gmail / Email.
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
                    Username or Gmail / Email
                  </label>
                  <input
                    type="text"
                    required
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="owner or owner@gmail.com"
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[#0088FF]"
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
                      className="text-xs text-[#0088FF] hover:underline"
                    >
                      Forgot Password?
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-10 py-2.5 text-sm text-white focus:outline-none focus:border-[#0088FF]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                    >
                      {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB] disabled:opacity-50"
                >
                  {submitting ? 'Verifying...' : 'Sign In to Admin Dashboard'}
                </button>
              </form>

              <div className="pt-4 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <span>Store Staff Member?</span>
                <button
                  type="button"
                  onClick={() => navigate('/staff/login')}
                  className="text-emerald-400 hover:underline font-medium"
                >
                  Staff Portal Login →
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

