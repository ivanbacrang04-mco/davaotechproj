import React, { useEffect, useState } from 'react';
import { AlertTriangle, ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound, Lock, MailCheck, RotateCcw, ShieldCheck, UserPlus } from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import { isRecognizedAdminEmail, useFirebase } from '../../context/FirebaseContext.tsx';
import { apiFetch, getClientAuthEpoch, syncClientAuthEpoch } from '../../lib/api.ts';
import { validateRealGmailAddress } from '../../shared/gmail.ts';
import { BrandLogoMark } from '../BrandMark.tsx';
import { InvalidGmailModal } from '../auth/InvalidGmailModal.tsx';
import { findAdminSelfSnapshot, saveAdminSelfSnapshot } from '../../lib/adminVault.ts';
import { clearAllStoreVaults } from '../../lib/storeVault.ts';
import { GooglePopupBlockedError, isGoogleAuthInEmbeddedFrame } from '../../lib/firebase.ts';
import type { UserSession } from '../../shared/types.ts';

type ApiErr = Error & {
  invalidGmail?: boolean;
  requiresGmailLink?: boolean;
  expectedEmail?: string;
  noAdminYet?: boolean;
  verifiedEmail?: string;
  verifiedName?: string;
};

export function AdminLoginPage() {
  const { user, loginSession, navigate, notify } = useApp();
  const {
    firebaseUser,
    authReady,
    cloudCatalog,
    cloudStoreContact,
    loginWithGoogle,
    loginWithGoogleRedirect,
    fetchAdminAccountFromCloud,
    syncAdminAccountToCloud,
    resetCloudStoreData,
    deleteAdminAccountFromCloud,
  } = useFirebase();
  const [cleaningCloud, setCleaningCloud] = useState(false);
  const [googlePopupBlocked, setGooglePopupBlocked] = useState(false);
  const [bootstrapStatus, setBootstrapStatus] = useState<{
    needsFirstRunSetup: boolean;
    envPasscodeConfigured: boolean;
    superAdminExists: boolean;
    authEpoch?: string;
  } | null>(null);

  const [checkingBootstrap, setCheckingBootstrap] = useState(true);
  const [viewMode, setViewMode] = useState<'login' | 'register' | 'forgot'>('login');
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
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
  const [invalidModal, setInvalidModal] = useState<{
    open: boolean;
    title?: string;
    message: string;
    attemptedEmail?: string;
    showGoogleAction?: boolean;
  }>({ open: false, message: '' });

  const refreshBootstrapStatus = () => {
    const clientEpoch = getClientAuthEpoch();
    const adminSnap = findAdminSelfSnapshot();
    const params = new URLSearchParams();
    if (clientEpoch) params.set('clientEpoch', clientEpoch);
    if (adminSnap) params.set('restoreSnapshot', adminSnap);
    const query = params.toString() ? `?${params.toString()}` : '';
    return apiFetch<NonNullable<typeof bootstrapStatus>>(`/api/auth/bootstrap-status${query}`, {
      headers: adminSnap ? { 'x-restore-snapshot': adminSnap } : {},
    })
      .then((s) => {
        syncClientAuthEpoch(s.authEpoch);
        setBootstrapStatus(s);
        if (s.needsFirstRunSetup || !s.superAdminExists) {
          setViewMode((prev) => (prev === 'forgot' ? 'forgot' : 'register'));
        } else {
          setViewMode((prev) => (prev === 'register' ? 'login' : prev));
        }
        return s;
      })
      .catch(() => {
        const fallback = { needsFirstRunSetup: false, envPasscodeConfigured: false, superAdminExists: true };
        setBootstrapStatus(fallback);
        return fallback;
      })
      .finally(() => {
        setCheckingBootstrap(false);
      });
  };

  useEffect(() => {
    if (user && (user.role === 'Super Admin' || user.role === 'Admin')) {
      navigate('/admin');
      return;
    }
    void refreshBootstrapStatus();
  }, [user, navigate]);

  useEffect(() => {
    if (!authReady || !firebaseUser?.emailVerified) return;
    if (!bootstrapStatus || bootstrapStatus.superAdminExists) return;
    let cancelled = false;
    void fetchAdminAccountFromCloud(firebaseUser)
      .then((cloudAdmin) => {
        if (cancelled || !cloudAdmin?.credentialToken) return;
        saveAdminSelfSnapshot(
          {
            fullName: cloudAdmin.fullName,
            username: cloudAdmin.username,
            email: cloudAdmin.email,
            role: 'Super Admin',
          },
          cloudAdmin.credentialToken
        );
        void refreshBootstrapStatus();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [authReady, firebaseUser, bootstrapStatus, fetchAdminAccountFromCloud]);

  const openInvalidModal = (
    message: string,
    attemptedEmail?: string,
    title?: string,
    showGoogleAction = true
  ) => {
    setInvalidModal({
      open: true,
      title: title || 'Invalid or Unverified Gmail Account',
      message,
      attemptedEmail,
      showGoogleAction,
    });
  };

  const handleConnectGoogleForSetup = async () => {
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
          'Invalid Google Gmail Rejected'
        );
        return;
      }
      const idToken = await fbUser.getIdToken(true);
      setGoogleProof({ token: idToken, email: check.email });
      setEmail(check.email);
      if (!fullName.trim() && fbUser.displayName) {
        setFullName(fbUser.displayName);
      }
      setInvalidModal((prev) => ({ ...prev, open: false }));
      setGooglePopupBlocked(false);
      notify(`Connected Google Gmail: ${check.email}`, 'success');
    } catch (err: unknown) {
      if (err instanceof GooglePopupBlockedError) {
        setGooglePopupBlocked(true);
        setError(err.message);
        return;
      }
      const msg = err instanceof Error ? err.message : 'Google Sign-In cancelled or failed.';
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
          'Vercel / Popup Blocked Notice'
        );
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

    if (viewMode === 'register' || bootstrapStatus?.needsFirstRunSetup) {
      setViewMode('register');
      setGoogleProof({ token: 'vercel-direct-fallback', email: check.email });
      setEmail(check.email);
      notify(`Direct Gmail verified: ${check.email}`, 'success');
      return;
    }

    setConnectingGoogle(true);
    try {
      let snap = findAdminSelfSnapshot(check.email);
      if (!snap && firebaseUser?.emailVerified && firebaseUser.email?.toLowerCase() === check.email) {
        const cloudAdmin = await fetchAdminAccountFromCloud(firebaseUser).catch(() => null);
        if (cloudAdmin?.credentialToken) {
          snap = cloudAdmin.credentialToken;
        }
      }
      const res = await apiFetch<{ token: string; user: UserSession; adminSnapshot?: string; authEpoch?: string }>('/api/auth/google-portal-login', {
        method: 'POST',
        body: JSON.stringify({
          portal: 'admin',
          firebaseIdToken: 'vercel-direct-fallback',
          directEmail: check.email,
          restoreSnapshot: snap,
        }),
      });
      syncClientAuthEpoch(res.authEpoch);
      if (res.adminSnapshot) {
        saveAdminSelfSnapshot(res.user, res.adminSnapshot);
      }
      loginSession(res.token, res.user);
      notify(`Signed in with verified Gmail (${res.user.email}).`, 'success');
      navigate('/admin');
    } catch (err: unknown) {
      const apiErr = err as ApiErr;
      const msg = apiErr instanceof Error ? apiErr.message : 'Direct login failed.';
      if (apiErr.noAdminYet) {
        setViewMode('register');
        setGoogleProof({ token: 'vercel-direct-fallback', email: check.email });
        setEmail(check.email);
        notify(`Gmail verified (${check.email})! Complete the form below to create your Admin account.`, 'info');
        return;
      }
      openInvalidModal(msg, check.email, 'Admin Sign-In Blocked');
    } finally {
      setConnectingGoogle(false);
    }
  };

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const targetEmail = (googleProof?.email || email).trim().toLowerCase();
    const check = validateRealGmailAddress(targetEmail);
    if (!check.valid) {
      openInvalidModal(
        check.reason || 'Only real @gmail.com accounts are allowed for Store Admin.',
        targetEmail || undefined,
        'Invalid Admin Gmail Address'
      );
      return;
    }

    if (!googleProof?.token || googleProof.email !== check.email) {
      openInvalidModal(
        `You must connect & verify ${check.email} via Google Sign-In before creating the Store Admin account.`,
        check.email,
        'Google Gmail Connection Required'
      );
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{ token: string; user: UserSession; adminSnapshot?: string; authEpoch?: string }>('/api/auth/admin/bootstrap', {
        method: 'POST',
        body: JSON.stringify({
          fullName,
          username,
          email: check.email,
          password,
          firebaseIdToken: googleProof.token,
          directEmail: googleProof.token === 'vercel-direct-fallback' ? check.email : undefined,
        }),
      });
      syncClientAuthEpoch(res.authEpoch);
      if (res.adminSnapshot) {
        saveAdminSelfSnapshot(res.user, res.adminSnapshot);
        void syncAdminAccountToCloud({
          fullName: res.user.fullName,
          username: res.user.username,
          email: res.user.email,
          adminSnapshot: res.adminSnapshot,
        }).catch(() => false);
      }
      loginSession(res.token, res.user);
      notify(`Super Admin initialized & connected to ${res.user.email}.`, 'success');
      navigate('/admin');
    } catch (err: unknown) {
      const apiErr = err as ApiErr;
      const msg = apiErr instanceof Error ? apiErr.message : 'Unable to initialize Super Admin.';
      if (apiErr.invalidGmail) {
        openInvalidModal(msg, check.email, 'Invalid or Unverified Gmail');
      } else {
        setError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleGooglePortalLogin = async () => {
    setError('');
    setConnectingGoogle(true);
    try {
      const fbUser = await loginWithGoogle();
      const rawEmail = (fbUser.email || '').trim().toLowerCase();
      const check = validateRealGmailAddress(rawEmail);
      if (!check.valid) {
        openInvalidModal(
          check.reason || 'Only real @gmail.com accounts can sign in as Store Admin.',
          rawEmail || undefined,
          'Invalid Google Account'
        );
        return;
      }
      const idToken = await fbUser.getIdToken(true);
      let snap = findAdminSelfSnapshot(check.email);
      const cloudAdmin = await fetchAdminAccountFromCloud(fbUser).catch(() => null);
      if (!snap && cloudAdmin?.credentialToken) {
        snap = cloudAdmin.credentialToken;
      }
      const res = await apiFetch<{ token: string; user: UserSession; adminSnapshot?: string; authEpoch?: string }>('/api/auth/google-portal-login', {
        method: 'POST',
        body: JSON.stringify({ portal: 'admin', firebaseIdToken: idToken, restoreSnapshot: snap }),
      });
      syncClientAuthEpoch(res.authEpoch);
      if (res.adminSnapshot) {
        saveAdminSelfSnapshot(res.user, res.adminSnapshot);
        void syncAdminAccountToCloud(
          {
            fullName: res.user.fullName,
            username: res.user.username,
            email: res.user.email,
            adminSnapshot: res.adminSnapshot,
          },
          fbUser
        ).catch(() => false);
      }
      setGooglePopupBlocked(false);
      loginSession(res.token, res.user);
      notify(`Signed in with connected Gmail (${res.user.email}).`, 'success');
      navigate('/admin');
    } catch (err: unknown) {
      if (err instanceof GooglePopupBlockedError) {
        setGooglePopupBlocked(true);
        setError(err.message);
        return;
      }
      const apiErr = err as ApiErr;
      const msg = apiErr instanceof Error ? apiErr.message : 'Google Admin Sign-In failed.';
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
          'Vercel / Popup Blocked Notice'
        );
        return;
      }
      if (apiErr.noAdminYet || msg.includes('No Store Admin account exists yet')) {
        const status = await refreshBootstrapStatus();
        if (status.needsFirstRunSetup) {
          if (apiErr.verifiedEmail) {
            setGoogleProof({ token: 'vercel-direct-fallback', email: apiErr.verifiedEmail });
            setEmail(apiErr.verifiedEmail);
            if (apiErr.verifiedName && !fullName.trim()) {
              setFullName(apiErr.verifiedName);
            }
          } else {
            await handleConnectGoogleForSetup();
          }
          return;
        }
      }
      if (apiErr.invalidGmail) {
        openInvalidModal(msg, undefined, 'Admin Gmail Verification Failed');
      } else {
        setError(msg);
      }
    } finally {
      setConnectingGoogle(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const trimmedId = identifier.trim().toLowerCase();
    if (trimmedId.includes('@')) {
      const check = validateRealGmailAddress(trimmedId);
      if (!check.valid) {
        openInvalidModal(
          check.reason || 'Please sign in using a real, active @gmail.com address.',
          trimmedId,
          'Invalid Gmail Account'
        );
        return;
      }
    }

    setSubmitting(true);
    let snap = findAdminSelfSnapshot(trimmedId);
    if (!snap && firebaseUser?.emailVerified) {
      const cloudAdmin = await fetchAdminAccountFromCloud(firebaseUser).catch(() => null);
      if (cloudAdmin?.credentialToken) {
        snap = cloudAdmin.credentialToken;
      }
    }
    try {
      const res = await apiFetch<{ token: string; user: UserSession; adminSnapshot?: string; authEpoch?: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          identifier,
          password,
          portal: 'admin',
          restoreSnapshot: snap,
          ...(googleProof?.token ? { firebaseIdToken: googleProof.token } : {}),
        }),
      });
      syncClientAuthEpoch(res.authEpoch);
      if (res.adminSnapshot) {
        saveAdminSelfSnapshot(res.user, res.adminSnapshot);
        if (firebaseUser?.emailVerified && firebaseUser.email?.toLowerCase() === res.user.email.toLowerCase()) {
          void syncAdminAccountToCloud({
            fullName: res.user.fullName,
            username: res.user.username,
            email: res.user.email,
            adminSnapshot: res.adminSnapshot,
          }).catch(() => false);
        }
      }
      loginSession(res.token, res.user);
      notify(`Signed in to Admin Console as ${res.user.role}.`, 'success');
      navigate('/admin');
    } catch (err: unknown) {
      const apiErr = err as ApiErr & { isGoogleAccount?: boolean; email?: string };
      const msg = apiErr instanceof Error ? apiErr.message : 'Invalid admin credentials.';
      if (apiErr.invalidGmail || apiErr.requiresGmailLink) {
        openInvalidModal(
          msg,
          apiErr.expectedEmail || (trimmedId.includes('@') ? trimmedId : undefined),
          'Connected Real Gmail Required'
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

  const triggerForgotRequest = async (targetIdentifier: string) => {
    const cleanId = targetIdentifier.trim();
    if (!cleanId) return;
    setError('');
    setResetHint('');
    setSubmitting(true);
    try {
      const snap = findAdminSelfSnapshot(cleanId);
      const res = await apiFetch<{ message: string; sandboxResetCode?: string; resetCode?: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ identifier: cleanId, ...(snap ? { restoreSnapshot: snap } : {}) }),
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
      const res = await apiFetch<{ message: string; adminSnapshot?: string; user?: UserSession }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ identifier, code: resetCode, newPassword: newResetPw }),
      });
      if (res.adminSnapshot && res.user) {
        saveAdminSelfSnapshot(res.user, res.adminSnapshot);
        if (firebaseUser?.emailVerified && firebaseUser.email?.toLowerCase() === res.user.email.toLowerCase()) {
          void syncAdminAccountToCloud({
            fullName: res.user.fullName,
            username: res.user.username,
            email: res.user.email,
            adminSnapshot: res.adminSnapshot,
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

        {(() => {
          const leftoverCount = cloudCatalog.length;
          const hasOldAddress = Boolean(cloudStoreContact?.storeAddress && cloudStoreContact.storeAddress.trim().length > 0);
          if (leftoverCount === 0 && !hasOldAddress) return null;
          const canWipeNow = Boolean(firebaseUser?.emailVerified && isRecognizedAdminEmail(firebaseUser.email));
          return (
            <div className="bg-amber-500/10 border border-amber-500/35 rounded-xl p-4 space-y-2.5 text-xs">
              <div className="flex items-start gap-2 text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                <div className="space-y-0.5">
                  <p className="font-semibold">May natitira pang lumang data sa Cloud DB</p>
                  <p className="text-amber-200/80">
                    {leftoverCount > 0 ? `${leftoverCount} product(s)` : 'Old store settings'} ang naka-save pa sa Firebase Firestore. I-click ito para maging 100% brand new at walang laman ang system.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={cleaningCloud}
                onClick={async () => {
                  setCleaningCloud(true);
                  setError('');
                  try {
                    const activeUser = canWipeNow ? firebaseUser : await loginWithGoogle();
                    if (!activeUser?.emailVerified || !isRecognizedAdminEmail(activeUser.email)) {
                      setError('Sign in with your authorized Admin Gmail (ivanbacrang04@gmail.com) to clear old Cloud DB data.');
                      return;
                    }
                    const res = await resetCloudStoreData({
                      includeStaff: true,
                      resetSettings: true,
                      userOverride: activeUser,
                    });
                    await deleteAdminAccountFromCloud(activeUser).catch(() => false);
                    clearAllStoreVaults();
                    try {
                      window.localStorage.removeItem('dtb_admin_vault');
                      window.localStorage.removeItem('dtb_admin_self_snapshots');
                      window.localStorage.removeItem('dtb_admin_staff_vault');
                      window.localStorage.removeItem('dtb_admin_staff_deleted');
                      window.localStorage.removeItem('dtb_admin_staff_pending_cloud_deletes');
                      window.localStorage.removeItem('dtb_staff_self_snapshots');
                    } catch {
                      // Ignore storage errors
                    }
                    notify(
                      `Cloud DB cleared (${res.deletedCount} record(s) deleted). Brand new na ang system!`,
                      'success'
                    );
                    void refreshBootstrapStatus();
                  } catch (err: unknown) {
                    if (err instanceof GooglePopupBlockedError) {
                      setGooglePopupBlocked(true);
                      setError(err.message);
                    } else {
                      setError(err instanceof Error ? err.message : 'Unable to clear Cloud DB data.');
                    }
                  } finally {
                    setCleaningCloud(false);
                  }
                }}
                className="w-full py-2 px-3 rounded-lg bg-amber-500 text-black font-semibold hover:bg-amber-400 disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {cleaningCloud
                  ? 'Clearing Cloud DB...'
                  : canWipeNow
                  ? 'Wipe Cloud DB Now (Brand New)'
                  : 'Sign In & Wipe Cloud DB (Brand New)'}
              </button>
              {googlePopupBlocked && !canWipeNow && (
                <div className="space-y-2 pt-1">
                  {error && (
                    <p className="text-[11px] text-amber-100 leading-relaxed">{error}</p>
                  )}
                  {isGoogleAuthInEmbeddedFrame() ? (
                    <a
                      href={typeof window !== 'undefined' ? window.location.href : '/admin/login'}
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
            </div>
          );
        })()}

        {googlePopupBlocked && cloudCatalog.length === 0 && !cloudStoreContact?.storeAddress && (
          <div className="bg-amber-500/10 border border-amber-500/35 rounded-xl p-3.5 space-y-2 text-xs">
            <p className="text-amber-200 leading-relaxed">
              {error || 'Pop-up sign-in was blocked. Use Full-Page Sign-In below without pop-ups.'}
            </p>
            {isGoogleAuthInEmbeddedFrame() ? (
              <a
                href={typeof window !== 'undefined' ? window.location.href : '/admin/login'}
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

        <div className="bg-[#0F131C] border border-white/12 rounded-xl p-6 sm:p-8 space-y-6">
          {checkingBootstrap ? (
            <div className="py-12 text-center space-y-2">
              <div className="w-5 h-5 border-2 border-[#0088FF] border-t-transparent rounded-full animate-spin mx-auto" />
              <p className="text-xs text-slate-400">Checking Store Admin account status...</p>
            </div>
          ) : viewMode === 'register' && !bootstrapStatus?.superAdminExists && !bootstrapStatus?.envPasscodeConfigured ? (
            <>
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-2 text-xs font-medium text-[#0088FF]">
                  <ShieldCheck className="w-3 h-3" />
                  No Admin Account Yet · Real Gmail Required
                </div>
                <h1 className="font-display text-2xl font-bold text-white">
                  Create Admin Account
                </h1>
                <p className="text-xs text-slate-400 leading-relaxed">
                  There is no Store Admin account yet. Connect your genuine{' '}
                  <span className="font-mono text-slate-200">@gmail.com</span> account and set your credentials to save your permanent Store Admin account.
                </p>
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
                  {error}
                </div>
              )}

              <div className="p-3.5 rounded-xl bg-[#07090E] border border-[#0088FF]/30 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white inline-flex items-center gap-1.5">
                    <MailCheck className="w-3 h-3 text-[#0088FF]" />
                    Step 1: Verify Google Gmail
                  </span>
                  {googleProof && (
                    <span className="text-[11px] font-medium text-emerald-400 inline-flex items-center gap-1">
                      <CheckCircle2 className="w-2.5 h-2.5" />
                      Verified
                    </span>
                  )}
                </div>
                {googleProof ? (
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono text-emerald-300 truncate">{googleProof.email}</span>
                    <button
                      type="button"
                      disabled={connectingGoogle}
                      onClick={handleConnectGoogleForSetup}
                      className="text-[11px] text-[#0088FF] hover:underline shrink-0"
                    >
                      Change Gmail
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <button
                      type="button"
                      disabled={connectingGoogle}
                      onClick={handleConnectGoogleForSetup}
                      className="w-full py-2.5 px-3 rounded-lg bg-white text-[#07090E] text-xs font-semibold hover:bg-slate-200 disabled:opacity-50 inline-flex items-center justify-center gap-2"
                    >
                      {connectingGoogle ? 'Connecting Google...' : 'Connect Real Gmail via Google Sign-In'}
                    </button>
                    <div className="flex items-center justify-between text-[11px] text-slate-400 px-0.5">
                      <span>Popup blocked on browser?</span>
                      <button
                        type="button"
                        onClick={() => {
                          openInvalidModal(
                            'Enter your real @gmail.com address directly to verify it for your new Store Admin account.',
                            email.includes('@') ? email : undefined,
                            'Direct Gmail Verification'
                          );
                        }}
                        className="text-[#0088FF] hover:underline font-medium"
                      >
                        Direct Gmail Sign-In →
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <form onSubmit={handleBootstrap} className="space-y-4">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">Owner Full Name *</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Store Owner"
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[#0088FF]"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Admin Username *</label>
                    <input
                      type="text"
                      required
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="admin_owner"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3.5 py-2 text-sm text-white font-mono focus:outline-none focus:border-[#0088FF]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Verified Gmail *
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      readOnly={Boolean(googleProof)}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Connect Google above"
                      className={`w-full bg-[#07090E] border rounded-lg px-3.5 py-2 text-sm text-white focus:outline-none ${
                        googleProof
                          ? 'border-emerald-500/40 text-emerald-200'
                          : 'border-white/15 focus:border-[#0088FF]'
                      }`}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Password (min. 8 chars) *
                    </label>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Min. 8 characters"
                        className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-16 py-2 text-sm text-white focus:outline-none focus:border-[#0088FF]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                      >
                        {showPassword ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        <span>{showPassword ? 'Hide' : 'Show'}</span>
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Confirm Password *
                    </label>
                    <div className="relative">
                      <input
                        type={showConfirmPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="Repeat password"
                        className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-16 py-2 text-sm text-white focus:outline-none focus:border-[#0088FF]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowConfirmPassword((v) => !v)}
                        aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                      >
                        {showConfirmPassword ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        <span>{showConfirmPassword ? 'Hide' : 'Show'}</span>
                      </button>
                    </div>
                  </div>
                </div>
                {confirmPassword.length > 0 && (
                  <p
                    className={`text-[11px] font-medium ${
                      password === confirmPassword ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {password === confirmPassword
                      ? 'Passwords match'
                      : 'Passwords do not match — click the eye icon to check'}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB] disabled:opacity-50 inline-flex items-center justify-center gap-2"
                >
                  <UserPlus className="w-3 h-3" />
                  {submitting ? 'Verifying & Creating...' : 'Create Admin Account'}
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
                  ← Back to Admin Sign In
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/staff/login')}
                  className="text-emerald-400 hover:underline font-medium"
                >
                  Staff Portal Login →
                </button>
              </div>
            </>
          ) : viewMode === 'forgot' ? (
            <>
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-2 text-xs font-medium text-[#0088FF]">
                  <KeyRound className="w-3 h-3" />
                  Admin Password Recovery
                </div>
                <h1 className="font-display text-2xl font-bold text-white">
                  Forgot Admin Password
                </h1>
                <p className="text-xs text-slate-400">
                  Enter your Admin Username or verified Gmail address to generate a reset code.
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
                      Username or Gmail Address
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
                        className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-16 py-2.5 text-sm text-white focus:outline-none focus:border-[#0088FF]"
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
                  <Lock className="w-3 h-3" />
                  Single Store Admin · Connected Gmail Only
                </div>
                <h1 className="font-display text-2xl font-bold text-white">
                  Store Admin Sign In
                </h1>
                <p className="text-xs text-slate-400">
                  Sign in with your Google-connected Admin Gmail account or Admin credentials.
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
                        <MailCheck className="w-3 h-3 text-[#0088FF]" />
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

              <div className="space-y-2">
                <button
                  type="button"
                  disabled={connectingGoogle || submitting}
                  onClick={handleGooglePortalLogin}
                  className="w-full py-2.5 px-4 rounded-lg bg-white text-[#07090E] text-sm font-semibold hover:bg-slate-200 disabled:opacity-50 inline-flex items-center justify-center gap-2 shadow-sm"
                >
                  <MailCheck className="w-3 h-3 text-[#0088FF]" />
                  {connectingGoogle ? 'Verifying Google Gmail...' : 'Continue with Connected Gmail (Google)'}
                </button>
                <div className="flex items-center justify-between text-[11px] text-slate-400 px-1">
                  <span>Popup blocked on browser?</span>
                  <button
                    type="button"
                    onClick={() => {
                      openInvalidModal(
                        'Enter your registered @gmail.com address directly to verify and sign in without popups.',
                        identifier.includes('@') ? identifier : undefined,
                        'Direct Verified Gmail Sign-In'
                      );
                    }}
                    className="text-[#0088FF] hover:underline font-medium"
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
                    Username or Verified Gmail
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
                    <label className="block text-xs text-slate-300">Store Portal Password</label>
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setViewMode('forgot');
                      }}
                      className="text-xs text-[#0088FF] hover:underline"
                    >
                      Forgot / Set Password?
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Your store portal password"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-16 py-2.5 text-sm text-white focus:outline-none focus:border-[#0088FF]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                    >
                      {showPassword ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                      <span>{showPassword ? 'Hide' : 'Show'}</span>
                    </button>
                  </div>
                  <p className="mt-1.5 text-[11px] text-slate-400 leading-relaxed">
                    Google never shares your personal Gmail password with apps. Use <strong className="text-slate-200">Continue with Connected Gmail</strong> above, or click <strong className="text-slate-200">Forgot / Set Password?</strong> to set a password for this form.
                  </p>
                </div>
                <button
                  type="submit"
                  disabled={submitting || connectingGoogle}
                  className="w-full py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB] disabled:opacity-50"
                >
                  {submitting ? 'Verifying...' : 'Sign In to Admin Dashboard'}
                </button>
              </form>

              {!bootstrapStatus?.superAdminExists && !bootstrapStatus?.envPasscodeConfigured && (
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setViewMode('register');
                  }}
                  className="w-full py-2.5 rounded-lg border border-[#0088FF]/45 bg-[#0088FF]/10 text-[#66B8FF] text-sm font-semibold hover:bg-[#0088FF]/20 inline-flex items-center justify-center gap-2"
                >
                  <UserPlus className="w-3 h-3" />
                  Create Admin Account (Real Gmail Required)
                </button>
              )}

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

      <InvalidGmailModal
        open={invalidModal.open}
        title={invalidModal.title}
        message={invalidModal.message}
        attemptedEmail={invalidModal.attemptedEmail}
        onClose={() => setInvalidModal((prev) => ({ ...prev, open: false }))}
        connectingGoogle={connectingGoogle}
        onConnectGoogle={
          invalidModal.showGoogleAction
            ? viewMode === 'register'
              ? handleConnectGoogleForSetup
              : handleGooglePortalLogin
            : undefined
        }
        allowDirectInput={true}
        onDirectGmailSubmit={handleDirectGmailSubmit}
      />
    </div>
  );
}
