import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, MailCheck, MailWarning, ShieldAlert, X } from 'lucide-react';
import { validateRealGmailAddress } from '../../shared/gmail.ts';

interface InvalidGmailModalProps {
  open: boolean;
  title?: string;
  message: string;
  attemptedEmail?: string;
  onClose: () => void;
  onConnectGoogle?: () => void;
  connectingGoogle?: boolean;
  allowDirectInput?: boolean;
  onDirectGmailSubmit?: (email: string) => void;
}

export function InvalidGmailModal({
  open,
  title = 'Invalid or Unverified Gmail Account',
  message,
  attemptedEmail,
  onClose,
  onConnectGoogle,
  connectingGoogle = false,
  allowDirectInput = true,
  onDirectGmailSubmit,
}: InvalidGmailModalProps) {
  const [directEmail, setDirectEmail] = useState('');
  const [directError, setDirectError] = useState('');

  useEffect(() => {
    if (open && attemptedEmail && validateRealGmailAddress(attemptedEmail).valid) {
      setDirectEmail(attemptedEmail.trim().toLowerCase());
      setDirectError('');
    }
  }, [open, attemptedEmail]);

  if (!open) return null;

  const handleDirectSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setDirectError('');
    const check = validateRealGmailAddress(directEmail);
    if (!check.valid) {
      setDirectError(check.reason || 'Please enter a valid real @gmail.com address.');
      return;
    }
    if (onDirectGmailSubmit) {
      onDirectGmailSubmit(check.email);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="invalid-gmail-modal-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-red-500/40 bg-[#0F131C] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 bg-red-500/12 border-b border-red-500/25 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-7 h-7 rounded-lg bg-red-500/20 border border-red-500/40 flex items-center justify-center shrink-0">
              <MailWarning className="w-3 h-3 text-red-400" />
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-red-300">
                Account Verification / Vercel Notice
              </p>
              <h2 id="invalid-gmail-modal-title" className="font-display text-base font-bold text-white">
                {title}
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/10 shrink-0"
          >
            <X className="w-3 h-3" />
            <span>Close</span>
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          {attemptedEmail && (
            <div className="px-3 py-2 rounded-lg bg-[#07090E] border border-red-500/25 flex items-center justify-between gap-2">
              <span className="text-slate-400">Submitted Email:</span>
              <span className="font-mono text-red-300 truncate">{attemptedEmail}</span>
            </div>
          )}

          <div className="p-3.5 rounded-xl bg-red-500/8 border border-red-500/25 text-slate-200 leading-relaxed flex items-start gap-2.5">
            <AlertTriangle className="w-3 h-3 text-red-400 shrink-0 mt-0.5" />
            <span>{message}</span>
          </div>

          {allowDirectInput && onDirectGmailSubmit && (
            <form onSubmit={handleDirectSubmit} className="rounded-xl bg-[#07090E] border border-[#0088FF]/35 p-3.5 space-y-3">
              <div className="flex items-center gap-2 text-white font-semibold">
                <MailCheck className="w-3 h-3 text-[#0088FF]" />
                <span>Direct Verified Gmail Entry (Vercel Fallback)</span>
              </div>
              <p className="text-slate-400 leading-relaxed">
                If popup blockers or Vercel domain restrictions prevent Google popups, enter your real personal <span className="font-mono text-white">@gmail.com</span> address directly:
              </p>
              {directError && (
                <div className="p-2 rounded bg-red-500/15 text-red-300 text-[11px]">{directError}</div>
              )}
              <div className="flex gap-2">
                <input
                  type="email"
                  required
                  value={directEmail}
                  onChange={(e) => setDirectEmail(e.target.value)}
                  placeholder="your.real.gmail@gmail.com"
                  className="flex-1 bg-[#0F131C] border border-white/20 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-[#0088FF]"
                />
                <button
                  type="submit"
                  className="py-2 px-4 rounded-lg bg-[#0088FF] text-white font-semibold hover:bg-[#0073DB] shrink-0"
                >
                  Verify &amp; Proceed
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl bg-[#07090E] border border-white/10 p-3.5 space-y-2">
            <p className="font-semibold text-white inline-flex items-center gap-1.5">
              <ShieldAlert className="w-2.5 h-2.5 text-[#0088FF]" />
              Gmail Requirements for Admin &amp; Staff
            </p>
            <ul className="space-y-1.5 text-slate-300">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                Must be an active <span className="font-mono text-white">@gmail.com</span> account
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                No dummy, test, or placeholder names (e.g. test, fake, admin)
              </li>
            </ul>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            {onConnectGoogle && (
              <button
                type="button"
                disabled={connectingGoogle}
                onClick={onConnectGoogle}
                className="flex-1 py-2.5 px-4 rounded-lg bg-[#0088FF] text-white font-semibold hover:bg-[#0073DB] disabled:opacity-50"
              >
                {connectingGoogle ? 'Connecting Google...' : 'Retry Google Popup'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className={`py-2.5 px-4 rounded-lg border border-white/15 text-slate-200 font-medium hover:bg-white/5 ${
                onConnectGoogle ? '' : 'w-full bg-white/8'
              }`}
            >
              Close &amp; Fix
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
