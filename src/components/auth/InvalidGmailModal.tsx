import React from 'react';
import { AlertTriangle, CheckCircle2, MailWarning, ShieldAlert, X } from 'lucide-react';

interface InvalidGmailModalProps {
  open: boolean;
  title?: string;
  message: string;
  attemptedEmail?: string;
  onClose: () => void;
  onConnectGoogle?: () => void;
  connectingGoogle?: boolean;
}

export function InvalidGmailModal({
  open,
  title = 'Invalid or Unverified Gmail Account',
  message,
  attemptedEmail,
  onClose,
  onConnectGoogle,
  connectingGoogle = false,
}: InvalidGmailModalProps) {
  if (!open) return null;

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
            <div className="w-9 h-9 rounded-xl bg-red-500/20 border border-red-500/40 flex items-center justify-center shrink-0">
              <MailWarning className="w-4 h-4 text-red-400" />
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-red-300">
                Account Verification Blocked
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
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-4 h-4" />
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
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span>{message}</span>
          </div>

          <div className="rounded-xl bg-[#07090E] border border-white/10 p-3.5 space-y-2">
            <p className="font-semibold text-white inline-flex items-center gap-1.5">
              <ShieldAlert className="w-3.5 h-3.5 text-[#0088FF]" />
              Gmail Requirements for Admin &amp; Staff
            </p>
            <ul className="space-y-1.5 text-slate-300">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                Must be a real, active <span className="font-mono text-white">@gmail.com</span> account
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                Username must follow Google rules (6–30 chars, no fake/test names)
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                Must be connected &amp; verified directly via Google Sign-In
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
                {connectingGoogle ? 'Connecting Google...' : 'Connect Real Gmail via Google'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className={`py-2.5 px-4 rounded-lg border border-white/15 text-slate-200 font-medium hover:bg-white/5 ${
                onConnectGoogle ? '' : 'w-full bg-white/8'
              }`}
            >
              Fix Email &amp; Retry
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
