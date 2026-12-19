import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  MailCheck,
  ShieldAlert,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import { useFirebase } from '../../context/FirebaseContext.tsx';
import { apiFetch, getClientAuthEpoch, syncClientAuthEpoch } from '../../lib/api.ts';
import { findStaffSelfSnapshot, saveStaffSelfSnapshot } from '../../lib/staffVault.ts';
import { validateRealGmailAddress } from '../../shared/gmail.ts';
import { BrandLogoMark } from '../BrandMark.tsx';
import { InvalidGmailModal } from '../auth/InvalidGmailModal.tsx';
import { GooglePopupBlockedError, isGoogleAuthInEmbeddedFrame } from '../../lib/firebase.ts';
import type { UserSession } from '../../shared/types.ts';

const STAFF_ROLES = ['Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff'];

type ApiErr = Error & {
  invalidGmail?: boolean;
  requiresGmailLink?: boolean;
  expectedEmail?: string;
  noStaffYet?: boolean;
  verifiedEmail?: string;
  verifiedName?: string;
};

export function StaffLoginPage() {
  const { user, loginSession, logoutSession, navigate, notify } = useApp();
  const {
    firebaseUser,
    loginWithGoogle,
    loginWithGoogleRedirect,
    fetchStaffAccountFromCloudByEmail,
    syncOwnStaffAccountToCloud,
  } = useFirebase();
  const [staffPopupBlocked, setStaffPopupBlocked] = useState(false);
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
  const [googleAccountPrompt, setGoogleAccountPrompt] = useState<{ email?: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [connectingGoogle, setConnectingGoogle] = useState(false);
  const [googleProof, setGoogleProof] = useState<{ token: string; email: string } | null>(null);
  const [pendingGmailLink, setPendingGmailLink] = useState<{
    identifier: string;
    expectedEmail: string;
  } | null>(null);
  const [invalidModal, setInvalidModal] = useState<{
    open: boolean;
    title?: string;
    message: string;
    attemptedEmail?: string;
    actionType?: 'register' | 'login' | 'link';
  }>({ open: false, message: '' });

  useEffect(() => {
    if (user && STAFF_ROLES.includes(user.role)) {
      navigate('/staff');
      return;
    }
    const clientEpoch = getClientAuthEpoch();
    const query = clientEpoch ? `?clientEpoch=${encodeURIComponent(clientEpoch)}` : '';
    apiFetch<{ authEpoch?: string }>(`/api/auth/bootstrap-status${query}`)
      .then((s) => {
        syncClientAuthEpoch(s.authEpoch);
      })
      .catch(() => {});
  }, [user, navigate]);

  const openInvalidModal = (
    message: string,
    attemptedEmail?: string,
    title?: string,
    actionType: 'register' | 'login' | 'link' = 'login'
  ) => {
    setInvalidModal({
      open: true,
      title: title || 'Invalid or Unverified Gmail Account',
      message,
      attemptedEmail,
      actionType,
    });
  };

  const handleConnectGoogleForRegister = async () => {
    setError('');
    setConnectingGoogle(true);
    try {
      const fbUser = await loginWithGoogle();
      const rawEmail = (fbUser.email || '').trim().toLowerCase();
      const check = validateRealGmailAddress(rawEmail);
      if (!check.valid) {
        setGoogleProof(null);
        openInvalidModal(
          check.reason || 'This Google account does not have a valid real @gmail.com address.',
          rawEmail || undefined,
          'Invalid Google Gmail Rejected',
          'register'
        );
        return;
      }
      const idToken = await fbUser.getIdToken(true);
      setGoogleProof({ token: idToken, email: check.email });
      setRegEmail(check.email);
      if (!regFullName.trim() && fbUser.displayName) {
        setRegFullName(fbUser.displayName);
      }
      setInvalidModal((prev) => ({ ...prev, open: false }));
      setStaffPopupBlocked(false);
      notify(`Verified Gmail connected: ${check.email}`, 'success');
    } catch (err: unknown) {
      if (err instanceof GooglePopupBlockedError) {
        setStaffPopupBlocked(true);
        setError(err.message);
        return;
      }
      const msg = err instanceof Error ? err.message : 'Google Sign-In failed.';
      if (
        msg.includes('popup') ||
        msg.includes('domain') ||
        msg.includes('unauthorized') ||
        msg.includes('blocked') ||
        msg.includes('auth/') ||
        msg.includes('Firebase')
      ) {
        openInvalidModal(
          `Google popup was blocked or domain is unauthorized on Vercel (${msg}). Please enter your real @gmail.com address directly below to verify and sign in.`,
          undefined,
          'Vercel / Popup Blocked Notice',
          'register'
        );
      } else {
        setError(msg);
      }
    } finally {
      setConnectingGoogle(false);
    }
  };

  const handleGooglePortalLogin = async () => {
    setError('');
    setConnectingGoogle(true);
    let verifiedIdToken = '';
    try {
      const fbUser = await loginWithGoogle();
      const rawEmail = (fbUser.email || '').trim().toLowerCase();
      const check = validateRealGmailAddress(rawEmail);
      if (!check.valid) {
        openInvalidModal(
          check.reason || 'Only real, active @gmail.com accounts can access the Staff Portal.',
          rawEmail || undefined,
          'Invalid Google Gmail Rejected',
          'login'
        );
        return;
      }
      verifiedIdToken = await fbUser.getIdToken(true);
      let restoreSnapshot = findStaffSelfSnapshot(check.email);
      const cloudStaff = await fetchStaffAccountFromCloudByEmail(check.email, fbUser).catch(() => null);
      if (!restoreSnapshot && cloudStaff?.credentialToken) {
        restoreSnapshot = cloudStaff.credentialToken;
      }
      const res = await apiFetch<{ token: string; user: UserSession; staffSnapshot?: string; authEpoch?: string }>(
        '/api/auth/google-portal-login',
        {
          method: 'POST',
          body: JSON.stringify({
            portal: 'staff',
            firebaseIdToken: verifiedIdToken,
            ...(restoreSnapshot ? { restoreSnapshot } : {}),
          }),
        }
      );
      syncClientAuthEpoch(res.authEpoch);
      if (res.staffSnapshot) {
        saveStaffSelfSnapshot(res.user, res.staffSnapshot);
        void syncOwnStaffAccountToCloud(
          {
            fullName: res.user.fullName,
            username: res.user.username,
            email: res.user.email,
            role: res.user.role,
            staffSnapshot: res.staffSnapshot,
          },
          fbUser
        ).catch(() => false);
      }
      setStaffPopupBlocked(false);
      loginSession(res.token, res.user);
      notify(`Signed in with connected Gmail (${res.user.email}).`, 'success');
      navigate('/staff');
    } catch (err: unknown) {
      if (err instanceof GooglePopupBlockedError) {
        setStaffPopupBlocked(true);
        setError(err.message);
        return;
      }
      const apiErr = err as ApiErr;
      const msg = err instanceof Error ? err.message : 'Google Staff Sign-In failed.';
      if (
        msg.includes('popup') ||
        msg.includes('domain') ||
        msg.includes('unauthorized') ||
        msg.includes('blocked') ||
        msg.includes('auth/') ||
        msg.includes('Firebase')
      ) {
        openInvalidModal(
          `Google popup was blocked or domain is unauthorized on Vercel (${msg}). Please enter your real @gmail.com address directly below to verify and sign in.`,
          undefined,
          'Vercel / Popup Blocked Notice',
          'login'
        );
        return;
      }
      if (apiErr.noStaffYet && apiErr.verifiedEmail) {
        setViewMode('register');
        setGoogleProof({ token: verifiedIdToken || 'vercel-direct-fallback', email: apiErr.verifiedEmail });
        setRegEmail(apiErr.verifiedEmail);
        if (apiErr.verifiedName && !regFullName.trim()) {
          setRegFullName(apiErr.verifiedName);
        }
        setError('');
        notify(
          `Gmail verified (${apiErr.verifiedEmail})! Set a Staff username & Store Portal Password below to save your permanent Staff account.`,
          'info'
        );
        return;
      }
      if (apiErr.invalidGmail) {
        openInvalidModal(msg, undefined, 'Staff Gmail Verification Failed', 'login');
      } else {
        setError(msg);
      }
    } finally {
      setConnectingGoogle(false);
    }
  };

  const handleCompletePendingGmailLink = async () => {
    if (!pendingGmailLink) return;
    setError('');
    setConnectingGoogle(true);
    try {
      const fbUser = await loginWithGoogle();
      const rawEmail = (fbUser.email || '').trim().toLowerCase();
      const check = validateRealGmailAddress(rawEmail);
      if (!check.valid) {
        openInvalidModal(
          check.reason || 'Must verify with a real @gmail.com Google account.',
          rawEmail || undefined,
          'Invalid Gmail Account',
          'link'
        );
        return;
      }
      const idToken = await fbUser.getIdToken(true);
      const res = await apiFetch<{ token: string; user: UserSession; staffSnapshot?: string }>(
        '/api/auth/staff/connect-gmail',
        {
          method: 'POST',
          body: JSON.stringify({
            identifier: pendingGmailLink.identifier,
            password,
            firebaseIdToken: idToken,
          }),
        }
      );
      if (res.staffSnapshot) {
        saveStaffSelfSnapshot(res.user, res.staffSnapshot);
        void syncOwnStaffAccountToCloud(
          {
            fullName: res.user.fullName,
            username: res.user.username,
            email: res.user.email,
            role: res.user.role,
            staffSnapshot: res.staffSnapshot,
          },
          fbUser
        ).catch(() => false);
      }
      setPendingGmailLink(null);
      setInvalidModal((prev) => ({ ...prev, open: false }));
      setStaffPopupBlocked(false);
      loginSession(res.token, res.user);
      notify(`Gmail ${res.user.email} verified & linked. Welcome!`, 'success');
      navigate('/staff');
    } catch (err: unknown) {
      if (err instanceof GooglePopupBlockedError) {
        setStaffPopupBlocked(true);
        setError(err.message);
        return;
      }
      const apiErr = err as ApiErr;
      const msg = err instanceof Error ? err.message : 'Unable to connect Google Gmail.';
      if (apiErr.invalidGmail) {
        openInvalidModal(msg, pendingGmailLink.expectedEmail, 'Gmail Mismatch / Invalid', 'link');
      } else {
        setError(msg);
      }
    } finally {
      setConnectingGoogle(false);
    }
  };

  const handleDirectGmailSubmit = async (validEmail: string) => {
    setInvalidModal((prev) => ({ ...prev, open: false }));
    const check = validateRealGmailAddress(validEmail);
    if (!check.valid) return;

    if (viewMode === 'register') {
      setGoogleProof({ token: 'vercel-direct-fallback', email: check.email });
      setRegEmail(check.email);
      notify(`Direct Gmail verified for registration: ${check.email}`, 'success');
      return;
    }

    if (pendingGmailLink) {
      setConnectingGoogle(true);
      try {
        const res = await apiFetch<{ token: string; user: UserSession; staffSnapshot?: string }>(
          '/api/auth/staff/connect-gmail',
          {
            method: 'POST',
            body: JSON.stringify({
              identifier: pendingGmailLink.identifier,
              password,
              firebaseIdToken: 'vercel-direct-fallback',
              directEmail: check.email,
            }),
          }
        );
        if (res.staffSnapshot) {
          saveStaffSelfSnapshot(res.user, res.staffSnapshot);
        }
        setPendingGmailLink(null);
        loginSession(res.token, res.user);
        notify(`Staff Gmail linked: ${res.user.email}`, 'success');
        navigate('/staff');
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Linking failed.';
        openInvalidModal(msg, check.email, 'Gmail Link Failed', 'link');
      } finally {
        setConnectingGoogle(false);
      }
      return;
    }

    setConnectingGoogle(true);
    try {
      let restoreSnapshot = findStaffSelfSnapshot(check.email);
      if (!restoreSnapshot && firebaseUser?.emailVerified) {
        const cloudStaff = await fetchStaffAccountFromCloudByEmail(check.email, firebaseUser).catch(() => null);
        if (cloudStaff?.credentialToken) {
          restoreSnapshot = cloudStaff.credentialToken;
        }
      }
      const res = await apiFetch<{ token: string; user: UserSession; staffSnapshot?: string; authEpoch?: string }>(
        '/api/auth/google-portal-login',
        {
          method: 'POST',
          body: JSON.stringify({
            portal: 'staff',
            firebaseIdToken: 'vercel-direct-fallback',
            directEmail: check.email,
            ...(restoreSnapshot ? { restoreSnapshot } : {}),
          }),
        }
      );
      syncClientAuthEpoch(res.authEpoch);
      if (res.staffSnapshot) {
        saveStaffSelfSnapshot(res.user, res.staffSnapshot);
      }
      loginSession(res.token, res.user);
      notify(`Signed in with verified Gmail (${res.user.email}).`, 'success');
      navigate('/staff');
    } catch (err: unknown) {
      const apiErr = err as ApiErr;
      const msg = err instanceof Error ? err.message : 'Staff sign-in failed.';
      if (apiErr.noStaffYet && apiErr.verifiedEmail) {
        setViewMode('register');
        setGoogleProof({ token: 'vercel-direct-fallback', email: apiErr.verifiedEmail });
        setRegEmail(apiErr.verifiedEmail);
        if (apiErr.verifiedName && !regFullName.trim()) {
          setRegFullName(apiErr.verifiedName);
        }
        setError('');
        notify(
          `Gmail verified (${apiErr.verifiedEmail})! Set a Staff username & Store Portal Password below to save your permanent Staff account.`,
          'info'
        );
        return;
      }
      openInvalidModal(msg, check.email, 'Staff Sign-In Blocked', 'login');
    } finally {
      setConnectingGoogle(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setPendingGmailLink(null);

    const trimmedId = identifier.trim().toLowerCase();
    if (trimmedId.includes('@')) {
      const check = validateRealGmailAddress(trimmedId);
      if (!check.valid) {
        openInvalidModal(
          check.reason || 'Please use a valid, real @gmail.com address.',
          trimmedId,
          'Invalid Staff Gmail Rejected',
          'login'
        );
        return;
      }
    }

    setSubmitting(true);
    try {
      let restoreSnapshot = findStaffSelfSnapshot(identifier);
      if (!restoreSnapshot && trimmedId.includes('@') && firebaseUser?.emailVerified) {
        const cloudStaff = await fetchStaffAccountFromCloudByEmail(trimmedId, firebaseUser).catch(() => null);
        if (cloudStaff?.credentialToken) {
          restoreSnapshot = cloudStaff.credentialToken;
        }
      }
      const res = await apiFetch<{ token: string; user: UserSession; staffSnapshot?: string; authEpoch?: string }>(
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
      syncClientAuthEpoch(res.authEpoch);
      if (res.staffSnapshot) {
        saveStaffSelfSnapshot(res.user, res.staffSnapshot);
        if (firebaseUser?.emailVerified && firebaseUser.email?.toLowerCase() === res.user.email.toLowerCase()) {
          void syncOwnStaffAccountToCloud({
            fullName: res.user.fullName,
            username: res.user.username,
            email: res.user.email,
            role: res.user.role,
            staffSnapshot: res.staffSnapshot,
          }).catch(() => false);
        }
      }
      loginSession(res.token, res.user);
      notify(`Signed in to Staff Portal (@${res.user.username || res.user.fullName}).`, 'success');
      navigate('/staff');
    } catch (err: unknown) {
      const apiErr = err as ApiErr & { isGoogleAccount?: boolean; email?: string };
      const msg = err instanceof Error ? err.message : 'Invalid staff credentials.';
      if (apiErr.requiresGmailLink) {
        setGoogleAccountPrompt(null);
        setPendingGmailLink({
          identifier,
          expectedEmail: apiErr.expectedEmail || identifier,
        });
        openInvalidModal(
          msg,
          apiErr.expectedEmail || identifier,
          'Verify & Connect Your Real Gmail',
          'link'
        );
      } else if (apiErr.invalidGmail) {
        setGoogleAccountPrompt(null);
        openInvalidModal(
          msg,
          trimmedId.includes('@') ? trimmedId : undefined,
          'Invalid Staff Gmail Account',
          'login'
        );
      } else {
        if (apiErr.isGoogleAccount || msg.toLowerCase().includes('google')) {
          setGoogleAccountPrompt({ email: apiErr.email || trimmedId });
        } else {
          setGoogleAccountPrompt(null);
        }
        setError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const targetEmail = (googleProof?.email || regEmail).trim().toLowerCase();
    const check = validateRealGmailAddress(targetEmail);
    if (!check.valid) {
      openInvalidModal(
        check.reason || 'Only real, active @gmail.com accounts can register as Staff.',
        targetEmail || undefined,
        'Invalid Staff Gmail Rejected',
        'register'
      );
      return;
    }

    if (!googleProof?.token || googleProof.email !== check.email) {
      openInvalidModal(
        `You must connect & verify ${check.email} via Google Sign-In before creating a Staff account.`,
        check.email,
        'Google Gmail Connection Required',
        'register'
      );
      return;
    }

    if (regPassword !== regConfirmPw) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{ token: string; user: UserSession; staffSnapshot?: string; authEpoch?: string }>(
        '/api/auth/staff/register',
        {
          method: 'POST',
          body: JSON.stringify({
            fullName: regFullName,
            username: regUsername,
            email: check.email,
            password: regPassword,
            firebaseIdToken: googleProof.token,
            directEmail: googleProof.token === 'vercel-direct-fallback' ? check.email : undefined,
          }),
        }
      );
      syncClientAuthEpoch(res.authEpoch);
      if (res.staffSnapshot) {
        saveStaffSelfSnapshot(res.user, res.staffSnapshot);
        if (firebaseUser?.emailVerified && firebaseUser.email?.toLowerCase() === res.user.email.toLowerCase()) {
          void syncOwnStaffAccountToCloud({
            fullName: res.user.fullName,
            username: res.user.username,
            email: res.user.email,
            role: res.user.role,
            staffSnapshot: res.staffSnapshot,
          }).catch(() => false);
        }
      }
      loginSession(res.token, res.user);
      notify(`Staff account @${res.user.username} connected to ${res.user.email}.`, 'success');
      navigate('/staff');
    } catch (err: unknown) {
      const apiErr = err as ApiErr;
      const msg = err instanceof Error ? err.message : 'Unable to create staff account.';
      if (apiErr.invalidGmail) {
        openInvalidModal(msg, check.email, 'Invalid or Unverified Gmail', 'register');
      } else {
        setError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const triggerForgotRequest = async (targetIdentifier: string) => {
    const cleanId = targetIdentifier.trim();
    if (!cleanId) return;
    setError('');
    setResetHint('');
    setSubmitting(true);
    try {
      const restoreSnapshot = findStaffSelfSnapshot(cleanId);
      const res = await apiFetch<{ message: string; sandboxResetCode?: string; resetCode?: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ identifier: cleanId, ...(restoreSnapshot ? { restoreSnapshot } : {}) }),
      });
      setResetRequested(true);
      const code = res.resetCode || res.sandboxResetCode;
      if (code) {
        setResetCode(code);
        setResetHint(`Verification code: ${code} (Enter your new password below)`);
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

  const handleForgotRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    await triggerForgotRequest(identifier);
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await apiFetch<{ message: string; staffSnapshot?: string; user?: UserSession }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ identifier, code: resetCode, newPassword: newResetPw }),
      });
      if (res.staffSnapshot && res.user) {
        saveStaffSelfSnapshot(res.user, res.staffSnapshot);
        if (firebaseUser?.emailVerified && firebaseUser.email?.toLowerCase() === res.user.email.toLowerCase()) {
          void syncOwnStaffAccountToCloud({
            fullName: res.user.fullName,
            username: res.user.username,
            email: res.user.email,
            role: res.user.role,
            staffSnapshot: res.staffSnapshot,
          }).catch(() => false);
        }
      }
      notify(res.message, 'success');
      setPassword(newResetPw);
      setViewMode('login');
      setResetRequested(false);
      setResetCode('');
      setNewResetPw('');
      setResetHint('');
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
          <ShieldAlert className="w-3.5 h-3.5 text-[#0088FF] mx-auto" />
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
            <BrandLogoMark className="w-4 h-4" />
            <span className="font-display text-sm sm:text-base font-bold tracking-tight">
              DAVAO TECH BARGAIN
            </span>
          </div>
          <button
            onClick={() => navigate('/')}
            className="text-xs text-slate-400 hover:text-white inline-flex items-center gap-1"
          >
            <ArrowLeft className="w-2.5 h-2.5" />
            Storefront
          </button>
        </div>

        {staffPopupBlocked && (
          <div className="bg-amber-500/10 border border-amber-500/35 rounded-xl p-3.5 space-y-2 text-xs">
            <p className="text-amber-200 leading-relaxed">
              {error || 'Pop-up sign-in was blocked. Use Full-Page Sign-In below without pop-ups.'}
            </p>
            {isGoogleAuthInEmbeddedFrame() ? (
              <a
                href={typeof window !== 'undefined' ? window.location.href : '/staff/login'}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-2 px-3 rounded-lg bg-[#0088FF] text-white font-semibold hover:bg-[#0077E0] inline-flex items-center justify-center gap-1.5"
              >
                Open in New Tab
              </a>
            ) : (
              <button
                type="button"
                onClick={() =>
                  void loginWithGoogleRedirect().catch((err: unknown) => {
                    setError(err instanceof Error ? err.message : 'Full-page sign-in failed.');
                  })
                }
                className="w-full py-2 px-3 rounded-lg bg-[#0088FF] text-white font-semibold hover:bg-[#0077E0] inline-flex items-center justify-center gap-1.5"
              >
                Use Full-Page Sign-In
              </button>
            )}
          </div>
        )}

        <div className="bg-[#0F131C] border border-emerald-500/25 rounded-xl p-6 sm:p-8 space-y-6">
          {viewMode === 'forgot' ? (
            <>
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-2 text-xs font-medium text-emerald-400">
                  <KeyRound className="w-3 h-3" />
                  Staff Password Recovery
                </div>
                <h1 className="font-display text-2xl font-bold text-white">
                  Forgot Staff Password
                </h1>
                <p className="text-xs text-slate-400">
                  Enter your assigned Staff Username or verified Gmail address to generate a reset code.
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
                      Staff Username or Verified Gmail
                    </label>
                    <input
                      type="text"
                      required
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="staff_juan or juan@gmail.com"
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
                        className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-16 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-400"
                      />
                      <button
                        type="button"
                        onClick={() => setShowResetPw((v) => !v)}
                        aria-label={showResetPw ? 'Hide password' : 'Show password'}
                        className="absolute right-3 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                      >
                        {showResetPw ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        <span>{showResetPw ? 'Hide' : 'Show'}</span>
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
                  <UserPlus className="w-3 h-3" />
                  New Staff Registration · Real Gmail Required
                </div>
                <h1 className="font-display text-2xl font-bold text-white">
                  Create Staff Account
                </h1>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Connect an authentic <span className="font-mono text-slate-200">@gmail.com</span> account via Google Sign-In. Fake or unverified emails are automatically rejected.
                </p>
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
                  {error}
                </div>
              )}

              <div className="p-3.5 rounded-xl bg-[#07090E] border border-emerald-500/30 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white inline-flex items-center gap-1.5">
                    <MailCheck className="w-3 h-3 text-emerald-400" />
                    Step 1: Verify Google Gmail
                  </span>
                  {googleProof && (
                    <span className="text-[11px] font-medium text-emerald-400 inline-flex items-center gap-1">
                      <CheckCircle2 className="w-2.5 h-2.5" />
                      Connected
                    </span>
                  )}
                </div>
                {googleProof ? (
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono text-emerald-300 truncate">{googleProof.email}</span>
                    <button
                      type="button"
                      disabled={connectingGoogle}
                      onClick={handleConnectGoogleForRegister}
                      className="text-[11px] text-emerald-400 hover:underline shrink-0"
                    >
                      Switch Gmail
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={connectingGoogle}
                    onClick={handleConnectGoogleForRegister}
                    className="w-full py-2.5 px-3 rounded-lg bg-white text-[#07090E] text-xs font-semibold hover:bg-slate-200 disabled:opacity-50 inline-flex items-center justify-center gap-2"
                  >
                    {connectingGoogle ? 'Connecting Google...' : 'Connect Real Gmail via Google Sign-In'}
                  </button>
                )}
              </div>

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
                    <label className="block text-xs text-slate-300 mb-1">Verified Gmail *</label>
                    <input
                      type="email"
                      required
                      value={regEmail}
                      readOnly={Boolean(googleProof)}
                      onChange={(e) => setRegEmail(e.target.value)}
                      placeholder="Connect Google above"
                      className={`w-full bg-[#07090E] border rounded-lg px-3.5 py-2 text-sm text-white focus:outline-none ${
                        googleProof
                          ? 'border-emerald-500/40 text-emerald-200'
                          : 'border-white/15 focus:border-emerald-400'
                      }`}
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
                        className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-16 py-2 text-sm text-white focus:outline-none focus:border-emerald-400"
                      />
                      <button
                        type="button"
                        onClick={() => setShowRegPw((v) => !v)}
                        aria-label={showRegPw ? 'Hide password' : 'Show password'}
                        title={showRegPw ? 'Hide password' : 'View password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                      >
                        {showRegPw ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        <span>{showRegPw ? 'Hide' : 'Show'}</span>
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
                        className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-16 py-2 text-sm text-white focus:outline-none focus:border-emerald-400"
                      />
                      <button
                        type="button"
                        onClick={() => setShowRegConfirmPw((v) => !v)}
                        aria-label={showRegConfirmPw ? 'Hide confirm password' : 'Show confirm password'}
                        title={showRegConfirmPw ? 'Hide password' : 'View password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                      >
                        {showRegConfirmPw ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        <span>{showRegConfirmPw ? 'Hide' : 'Show'}</span>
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
                  {submitting ? 'Verifying & Creating...' : 'Create Staff Account'}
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
                  <UserCheck className="w-3 h-3" />
                  Staff Operations Portal · Connected Gmail Only
                </div>
                <h1 className="font-display text-2xl font-bold text-white">
                  Store Staff Sign In
                </h1>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Sign in with your Google-connected Staff Gmail, or create a verified Staff account below.
                </p>
              </div>

              {error && (
                <div className="p-3.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300 space-y-2.5">
                  <p className="leading-relaxed">{error}</p>
                  {googleAccountPrompt && (
                    <div className="pt-2 border-t border-red-500/20 flex flex-col sm:flex-row gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setError('');
                          setGoogleAccountPrompt(null);
                          handleGooglePortalLogin();
                        }}
                        className="flex-1 py-1.5 px-2.5 rounded bg-white text-[#07090E] font-semibold text-xs hover:bg-slate-200 inline-flex items-center justify-center gap-1.5"
                      >
                        <MailCheck className="w-3 h-3 text-emerald-600" />
                        Sign In with Google
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const target = googleAccountPrompt.email || identifier;
                          setError('');
                          setGoogleAccountPrompt(null);
                          setViewMode('forgot');
                          if (target) {
                            setIdentifier(target);
                            void triggerForgotRequest(target);
                          }
                        }}
                        className="flex-1 py-1.5 px-2.5 rounded border border-white/20 bg-white/5 text-slate-200 font-semibold text-xs hover:bg-white/10 inline-flex items-center justify-center gap-1.5"
                      >
                        <KeyRound className="w-3 h-3 text-amber-400" />
                        Set / Reset Password
                      </button>
                    </div>
                  )}
                </div>
              )}

              {pendingGmailLink && (
                <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/35 space-y-2.5 text-xs">
                  <p className="font-semibold text-amber-200">
                    Connect Your Real Gmail to Activate Account
                  </p>
                  <p className="text-slate-300 leading-relaxed">
                    Your account requires Google verification matching{' '}
                    <span className="font-mono text-white">{pendingGmailLink.expectedEmail}</span>.
                  </p>
                  <button
                    type="button"
                    disabled={connectingGoogle}
                    onClick={handleCompletePendingGmailLink}
                    className="w-full py-2 px-3 rounded-lg bg-amber-400 text-[#07090E] font-semibold hover:bg-amber-300 disabled:opacity-50 inline-flex items-center justify-center gap-2"
                  >
                    <MailCheck className="w-3 h-3" />
                    {connectingGoogle ? 'Connecting Google...' : 'Verify Gmail via Google Sign-In'}
                  </button>
                </div>
              )}

              <div className="space-y-2">
                <button
                  type="button"
                  disabled={connectingGoogle || submitting}
                  onClick={handleGooglePortalLogin}
                  className="w-full py-2.5 px-4 rounded-lg bg-white text-[#07090E] text-sm font-semibold hover:bg-slate-200 disabled:opacity-50 inline-flex items-center justify-center gap-2 shadow-sm"
                >
                  <MailCheck className="w-3 h-3 text-emerald-600" />
                  {connectingGoogle ? 'Verifying Google Gmail...' : 'Sign in with Connected Gmail (Google)'}
                </button>
                <div className="flex items-center justify-between text-[11px] text-slate-400 px-1">
                  <span>Popup blocked on browser?</span>
                  <button
                    type="button"
                    onClick={() => {
                      openInvalidModal(
                        'Enter your registered @gmail.com address directly to verify and sign in without popups.',
                        identifier.includes('@') ? identifier : undefined,
                        'Direct Verified Gmail Sign-In',
                        'login'
                      );
                    }}
                    className="text-emerald-400 hover:underline font-medium"
                  >
                    Direct Gmail Sign-In →
                  </button>
                </div>
              </div>

              <div className="relative flex items-center py-0.5">
                <div className="flex-grow border-t border-white/10" />
                <span className="shrink mx-3 text-[11px] uppercase tracking-wider text-slate-500">
                  or store portal password
                </span>
                <div className="flex-grow border-t border-white/10" />
              </div>

              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">
                    Staff Username or Verified Gmail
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
                    <label className="block text-xs text-slate-300">Store Portal Password</label>
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setViewMode('forgot');
                      }}
                      className="text-xs text-emerald-400 hover:underline"
                    >
                      Forgot / Set Password?
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showLoginPw ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Your store portal password"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-16 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-400"
                    />
                    <button
                      type="button"
                      onClick={() => setShowLoginPw((v) => !v)}
                      aria-label={showLoginPw ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                    >
                      {showLoginPw ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                      <span>{showLoginPw ? 'Hide' : 'Show'}</span>
                    </button>
                  </div>
                  <p className="mt-1.5 text-[11px] text-slate-400 leading-relaxed">
                    Google never shares your personal Gmail password with apps. Use <strong className="text-slate-200">Sign in with Connected Gmail</strong> above, or click <strong className="text-slate-200">Forgot / Set Password?</strong> to set a password for this form.
                  </p>
                </div>
                <button
                  type="submit"
                  disabled={submitting || connectingGoogle}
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
                <UserPlus className="w-3 h-3" />
                Create Account (Real Gmail Required)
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

      <InvalidGmailModal
        open={invalidModal.open}
        title={invalidModal.title}
        message={invalidModal.message}
        attemptedEmail={invalidModal.attemptedEmail}
        onClose={() => setInvalidModal((prev) => ({ ...prev, open: false }))}
        connectingGoogle={connectingGoogle}
        onConnectGoogle={invalidModal.actionType === 'register' ? handleConnectGoogleForRegister : handleGooglePortalLogin}
        allowDirectInput={true}
        onDirectGmailSubmit={handleDirectGmailSubmit}
      />
    </div>
  );
}
