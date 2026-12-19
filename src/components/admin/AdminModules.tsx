import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  EyeOff,
  KeyRound,
  Landmark,
  MailCheck,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Truck,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { useApp, useLiveSync } from '../../context/AppContext.tsx';
import {
  useFirebase,
  type CloudCatalogProduct,
  type CloudOrderRecord,
  type CloudPaymentRecord,
  type CloudSupportInquiry,
} from '../../context/FirebaseContext.tsx';
import {
  firebaseProjectInfo,
  GooglePopupBlockedError,
  isGoogleAuthInEmbeddedFrame,
} from '../../lib/firebase.ts';
import {
  apiFetch,
  exportReportToExcel,
  exportReportToPDF,
  formatPHP,
} from '../../lib/api.ts';
import { prepareUploadImageDataUrl } from '../../lib/imageUpload.ts';
import {
  clearStaffDeletedTombstone,
  markStaffDeletedInVault,
  upsertAdminStaffVault,
} from '../../lib/staffVault.ts';
import {
  clearAllStoreVaults,
  getAdminSettingsVault,
  markSettingsPendingCloudSync,
  normalizeWebUrlClient,
  saveAdminSettingsVault,
} from '../../lib/storeVault.ts';
import { ProductImage } from '../BrandMark.tsx';
import { clearAdminVault, saveAdminSelfSnapshot } from '../../lib/adminVault.ts';
import { InvalidGmailModal } from '../auth/InvalidGmailModal.tsx';
import { validateRealGmailAddress } from '../../shared/gmail.ts';
import type { Product } from '../../shared/types.ts';

export function AdminPaymentsModule({ canVerify, canRefund }: { canVerify: boolean; canRefund: boolean }) {
  const { notify, settings, refreshSettings } = useApp();
  const {
    isBootstrapAdmin,
    syncStoreContactToCloud,
    cloudPayments,
    updateCloudPaymentStatus,
  } = useFirebase();
  const [sqlData, setSqlData] = useState<{
    transactions: Record<string, unknown>[];
    refunds: Record<string, unknown>[];
    methodBreakdown: { payment_method: string; tx_count: number; paid_centavos: number }[];
    paymongoConfigured: boolean;
  } | null>(null);
  const [sqlLoaded, setSqlLoaded] = useState(false);
  const [selectedTx, setSelectedTx] = useState<Record<string, unknown> | null>(null);
  const [refundTarget, setRefundTarget] = useState<Record<string, unknown> | null>(null);
  const [refundReason, setRefundReason] = useState('');
  const [refundAmountPeso, setRefundAmountPeso] = useState('');
  const [verifyingKey, setVerifyingKey] = useState<string | null>(null);

  // Online Payment & QR Code Editor Modal State
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editTab, setEditTab] = useState<'gcash' | 'bpi' | 'cash'>('gcash');
  const [savingConfig, setSavingConfig] = useState(false);
  const [uploadingQrFor, setUploadingQrFor] = useState<'gcash' | 'bpi' | null>(null);

  const [gcashEnabled, setGcashEnabled] = useState(true);
  const [gcashMode, setGcashMode] = useState<'direct_qr' | 'paymongo'>('direct_qr');
  const [gcashAccountName, setGcashAccountName] = useState('');
  const [gcashAccountNumber, setGcashAccountNumber] = useState('');
  const [gcashQrUrl, setGcashQrUrl] = useState('');
  const [gcashInstructions, setGcashInstructions] = useState('');

  const [bpiEnabled, setBpiEnabled] = useState(true);
  const [bpiAccountName, setBpiAccountName] = useState('');
  const [bpiAccountNumber, setBpiAccountNumber] = useState('');
  const [bpiQrUrl, setBpiQrUrl] = useState('');
  const [bpiInstructions, setBpiInstructions] = useState('');

  const [codEnabled, setCodEnabled] = useState(true);
  const [cashPaymentEnabled, setCashPaymentEnabled] = useState(true);

  const load = () => {
    apiFetch<typeof sqlData>('/api/admin/payments')
      .then((res) => {
        setSqlData(res);
        setSqlLoaded(true);
      })
      .catch(() => {
        setSqlLoaded(true);
      });
  };

  useEffect(() => {
    load();
  }, []);

  useLiveSync(['payments', 'orders', 'settings'], () => {
    load();
    void refreshSettings();
  });

  const data = useMemo(() => {
    if (!sqlLoaded && cloudPayments.length === 0) return null;
    const byKey = new Map<string, Record<string, unknown>>();
    for (const tx of sqlData?.transactions || []) {
      const k = String(tx.transaction_ref || `${String(tx.order_number || '')}::${String(tx.payment_method || '')}`);
      byKey.set(k, tx);
    }
    for (const cp of cloudPayments as CloudPaymentRecord[]) {
      const k = cp.transactionRef || `${cp.orderNumber}::${cp.paymentMethod}`;
      const existing = byKey.get(k);
      if (existing) {
        byKey.set(k, {
          ...existing,
          cloud_payment_id: cp.paymentId,
        });
      } else {
        byKey.set(k, {
          id: 0,
          cloud_payment_id: cp.paymentId,
          transaction_ref: cp.transactionRef,
          order_number: cp.orderNumber,
          customer_name: cp.customerName,
          customer_email: cp.customerEmail,
          payment_method: cp.paymentMethod,
          provider: cp.provider,
          checkout_session_id: cp.checkoutSessionId,
          amount_centavos: cp.amountCentavos,
          status: cp.status,
          is_simulated: cp.isSimulated ? 1 : 0,
          raw_metadata_json: cp.rawMetadataJson,
          created_at: cp.createdAtIso,
        });
      }
    }
    const transactions = Array.from(byKey.values()).sort((a, b) =>
      String(b.created_at || '').localeCompare(String(a.created_at || ''))
    );

    const breakdownMap = new Map<
      string,
      { payment_method: string; tx_count: number; paid_centavos: number }
    >();
    for (const t of transactions) {
      const method = String(t.payment_method || 'Other');
      const cur = breakdownMap.get(method) || {
        payment_method: method,
        tx_count: 0,
        paid_centavos: 0,
      };
      cur.tx_count += 1;
      if (t.status === 'Paid') {
        cur.paid_centavos += Number(t.amount_centavos || 0);
      }
      breakdownMap.set(method, cur);
    }

    const useSqlBreakdown =
      Boolean(sqlData?.methodBreakdown?.length) &&
      transactions.length <= (sqlData?.transactions?.length || 0);

    return {
      transactions,
      refunds: sqlData?.refunds || [],
      methodBreakdown: useSqlBreakdown
        ? sqlData!.methodBreakdown
        : Array.from(breakdownMap.values()),
      paymongoConfigured: Boolean(sqlData?.paymongoConfigured),
    };
  }, [sqlLoaded, sqlData, cloudPayments]);

  const openPaymentEditor = (initialTab: 'gcash' | 'bpi' | 'cash' = 'gcash') => {
    setGcashEnabled(settings.gcash_enabled !== '0');
    setGcashMode(settings.gcash_mode === 'paymongo' ? 'paymongo' : 'direct_qr');
    setGcashAccountName(settings.gcash_account_name || '');
    setGcashAccountNumber(settings.gcash_account_number || '');
    setGcashQrUrl(settings.gcash_qr_url || '');
    setGcashInstructions(
      settings.gcash_instructions ||
        'Scan the GCash QR code or send exact amount, then enter your GCash Reference No. below.'
    );

    setBpiEnabled(settings.bpi_enabled !== '0');
    setBpiAccountName(settings.bpi_account_name || '');
    setBpiAccountNumber(settings.bpi_account_number || '');
    setBpiQrUrl(settings.bpi_qr_url || '');
    setBpiInstructions(
      settings.bpi_instructions ||
        'Scan the BPI QR code or transfer to our BPI account, then enter your BPI Reference No. below.'
    );

    setCodEnabled(settings.cod_enabled !== '0');
    setCashPaymentEnabled(settings.cash_payment_enabled !== '0');
    setEditTab(initialTab);
    setEditModalOpen(true);
  };

  const handleQrUpload = async (target: 'gcash' | 'bpi', e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    if (!file) return;
    const lowerName = file.name.toLowerCase();
    const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/webp', 'image/gif'];
    const allowedExt = /\.(png|jpe?g|jfif|webp|gif)$/.test(lowerName);
    if (!allowedTypes.includes(file.type) && !allowedExt) {
      notify('Please select a PNG, JPG, WEBP, or GIF QR code image.', 'error');
      inputEl.value = '';
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      notify('Selected QR image must be smaller than 10 MB.', 'error');
      inputEl.value = '';
      return;
    }
    setUploadingQrFor(target);
    try {
      const dataUrl = await prepareUploadImageDataUrl(file);
      let qrUrl = dataUrl;
      try {
        const payload = await apiFetch<{ imageUrl: string }>('/api/admin/upload-image', {
          method: 'POST',
          body: JSON.stringify({ dataUrl, filename: file.name }),
        });
        if (payload?.imageUrl) {
          qrUrl = payload.imageUrl;
        }
      } catch {
        // Fallback to inline compressed dataUrl so QR uploads always work on Vercel
      }
      if (target === 'gcash') {
        setGcashQrUrl(qrUrl);
        setGcashMode('direct_qr');
      } else {
        setBpiQrUrl(qrUrl);
      }
      notify(`${target === 'gcash' ? 'GCash' : 'BPI'} QR code image uploaded.`, 'success');
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to upload QR code image.', 'error');
    } finally {
      setUploadingQrFor(null);
      inputEl.value = '';
    }
  };

  const handleSavePaymentConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uploadingQrFor || savingConfig) return;
    setSavingConfig(true);
    try {
      const paymentPayload = {
        gcash_enabled: gcashEnabled ? '1' : '0',
        gcash_mode: gcashMode,
        gcash_account_name: gcashAccountName.trim(),
        gcash_account_number: gcashAccountNumber.trim(),
        gcash_qr_url: gcashQrUrl.trim(),
        gcash_instructions: gcashInstructions.trim(),
        bpi_enabled: bpiEnabled ? '1' : '0',
        bpi_account_name: bpiAccountName.trim(),
        bpi_account_number: bpiAccountNumber.trim(),
        bpi_qr_url: bpiQrUrl.trim(),
        bpi_instructions: bpiInstructions.trim(),
        cod_enabled: codEnabled ? '1' : '0',
        cash_payment_enabled: cashPaymentEnabled ? '1' : '0',
      };
      let res: { message?: string; settings?: Record<string, string> } = {};
      try {
        res = await apiFetch<{ message: string; settings?: Record<string, string> }>('/api/admin/settings', {
          method: 'PUT',
          body: JSON.stringify(paymentPayload),
        });
      } catch {
        // Vercel serverless cold-start fallback: persist via vault + Firestore Cloud DB
      }
      const mergedSnapshot: Record<string, string> = {
        ...(getAdminSettingsVault()?.settings || {}),
        ...(Object.fromEntries(
          Object.entries(settings).map(([k, v]) => [k, String(v ?? '')])
        ) as Record<string, string>),
        ...(res.settings || {}),
        ...paymentPayload,
      };
      saveAdminSettingsVault(mergedSnapshot);
      markSettingsPendingCloudSync(true);
      let cloudSynced = false;
      let cloudErrMsg = '';
      if (isBootstrapAdmin) {
        try {
          cloudSynced = await syncStoreContactToCloud(mergedSnapshot);
          if (cloudSynced) markSettingsPendingCloudSync(false);
        } catch (cloudErr: unknown) {
          cloudErrMsg = cloudErr instanceof Error ? cloudErr.message : 'Cloud sync failed';
        }
      }
      await refreshSettings();
      if (cloudSynced) {
        notify('Online payment accounts & QR codes saved & synced to all devices.', 'success');
      } else if (isBootstrapAdmin) {
        notify(
          `Saved locally, but Cloud DB sync failed: ${cloudErrMsg || 'Check connection and retry.'}`,
          'info'
        );
      } else {
        notify(
          'Saved on this device only. Connect Cloud DB above to sync payment accounts to Customer & Staff devices.',
          'info'
        );
      }
      setEditModalOpen(false);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to save payment settings.', 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  if (!data) return <div className="text-sm text-slate-400">Loading payment ledger...</div>;

  const totalReceived = data.transactions
    .filter((t) => t.status === 'Paid')
    .reduce((s, t) => s + Number(t.amount_centavos), 0);
  const pendingCount = data.transactions.filter((t) => t.status === 'Pending').length;
  const paidCount = data.transactions.filter((t) => t.status === 'Paid').length;
  const failedCount = data.transactions.filter((t) => t.status === 'Failed').length;
  const refundedCount = data.transactions.filter(
    (t) => t.status === 'Refunded' || t.status === 'Partially Refunded'
  ).length;

  const handleVerify = async (tx: Record<string, unknown>) => {
    const pid = Number(tx.id || 0);
    const key = String(tx.cloud_payment_id || tx.transaction_ref || pid);
    setVerifyingKey(key);
    let sqlMsg = '';
    let sqlOk = false;
    try {
      if (Number.isFinite(pid) && pid > 0) {
        const res = await apiFetch<{ message: string }>(`/api/admin/payments/${pid}/verify`, {
          method: 'POST',
        });
        sqlMsg = res.message;
        sqlOk = true;
      }
    } catch {
      sqlOk = false;
    }

    const cloudOk = await updateCloudPaymentStatus({
      paymentId: tx.cloud_payment_id ? String(tx.cloud_payment_id) : undefined,
      orderNumber: String(tx.order_number || ''),
      status: 'Paid',
      alsoUpdateOrderStatus: 'Processing',
    }).catch(() => false);

    setVerifyingKey(null);
    if (sqlOk || cloudOk) {
      notify(sqlMsg || `Payment ${String(tx.transaction_ref || '')} confirmed Paid.`, 'success');
      load();
    } else {
      notify('Verification failed.', 'error');
    }
  };

  const handleRefundSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundTarget) return;
    const pid = Number(refundTarget.id || 0);
    const totalCentavos = Number(refundTarget.amount_centavos || 0);
    const refundCentavos = refundAmountPeso
      ? Math.round(Number(refundAmountPeso) * 100)
      : totalCentavos;
    const isPartial = refundCentavos > 0 && refundCentavos < totalCentavos;

    let sqlMsg = '';
    let sqlOk = false;
    try {
      if (Number.isFinite(pid) && pid > 0) {
        const res = await apiFetch<{ message: string; refundRef: string }>(
          `/api/admin/payments/${pid}/refund`,
          {
            method: 'POST',
            body: JSON.stringify({
              reason: refundReason,
              amountPeso: refundAmountPeso ? Number(refundAmountPeso) : undefined,
            }),
          }
        );
        sqlMsg = `${res.message} (${res.refundRef})`;
        sqlOk = true;
      }
    } catch {
      sqlOk = false;
    }

    const cloudOk = await updateCloudPaymentStatus({
      paymentId: refundTarget.cloud_payment_id ? String(refundTarget.cloud_payment_id) : undefined,
      orderNumber: String(refundTarget.order_number || ''),
      status: isPartial ? 'Partially Refunded' : 'Refunded',
      alsoUpdateOrderStatus: isPartial ? undefined : 'Refunded',
    }).catch(() => false);

    if (sqlOk || cloudOk) {
      notify(
        sqlMsg || `Refund recorded for ${String(refundTarget.order_number || '')}.`,
        'success'
      );
      setRefundTarget(null);
      setRefundReason('');
      setRefundAmountPeso('');
      load();
    } else {
      notify('Refund failed.', 'error');
    }
  };

  const exportRows = data.transactions.map((t) => ({
    Transaction_ID: t.transaction_ref,
    Order_No: t.order_number,
    Customer: t.customer_name,
    Method: t.payment_method,
    Amount_PHP: (Number(t.amount_centavos) / 100).toFixed(2),
    Status: t.status,
    Mode:
      String(t.provider || '') === 'PayMongo'
        ? Number(t.is_simulated) === 1
          ? 'PayMongo Simulated'
          : 'PayMongo Live'
        : String(t.provider || 'Direct / Cash'),
    Date: t.created_at,
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-white">
            Payment & Store Accounts Management
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Direct GCash & BPI QR Accounts, Cash on Delivery, Cash Payment{data.paymongoConfigured ? ' + PayMongo Active' : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => openPaymentEditor('gcash')}
            className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <QrCode className="w-2.5 h-2.5" />
            Edit GCash Payment (QR)
          </button>
          <button
            type="button"
            onClick={() => openPaymentEditor('bpi')}
            className="px-3.5 py-2 rounded-lg border border-[#0088FF]/50 text-[#0088FF] hover:bg-[#0088FF]/10 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Edit3 className="w-2.5 h-2.5" />
            Edit Online Payments & QR
          </button>
          <button
            onClick={() => exportReportToExcel('Store_Transactions', exportRows, 'csv')}
            className="px-3.5 py-2 rounded-lg border border-white/15 text-xs font-medium text-slate-200 hover:bg-white/5 inline-flex items-center gap-1.5"
          >
            <Download className="w-2.5 h-2.5" />
            Export CSV
          </button>
          <button
            onClick={() => exportReportToPDF('Store Transactions Ledger', exportRows)}
            className="px-3.5 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] inline-flex items-center gap-1.5"
          >
            <Download className="w-2.5 h-2.5" />
            Export PDF
          </button>
        </div>
      </div>

      {/* Store Payment Accounts & QR Quick Overview */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-4 flex flex-col justify-between gap-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                <Smartphone className="w-3 h-3 text-[#0088FF]" />
                <span className="text-sm font-semibold text-white">GCash (Admin Direct)</span>
              </div>
              <p className={`text-[11px] font-medium ${settings.gcash_enabled !== '0' ? 'text-emerald-400' : 'text-red-400'}`}>
                {settings.gcash_enabled !== '0'
                  ? settings.gcash_mode === 'paymongo'
                    ? 'Active · PayMongo Mode'
                    : 'Active · Direct Admin QR'
                  : 'Disabled'}
              </p>
              <p className="text-xs text-slate-300 truncate">
                {settings.gcash_account_name || 'No account name set'}
              </p>
              <p className="text-xs font-mono text-slate-400">
                {settings.gcash_account_number || 'No GCash number set'}
              </p>
            </div>
            <div className="w-12 h-12 rounded-lg bg-white p-1 shrink-0 flex items-center justify-center overflow-hidden border border-white/15">
              {settings.gcash_qr_url ? (
                <ProductImage
                  src={settings.gcash_qr_url}
                  alt="GCash QR Code"
                  className="w-full h-full object-contain"
                />
              ) : (
                <QrCode className="w-4 h-4 text-slate-400" />
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => openPaymentEditor('gcash')}
            className="w-full py-1.5 rounded-lg border border-white/15 text-xs font-medium text-[#0088FF] hover:bg-[#0088FF]/10 inline-flex items-center justify-center gap-1.5"
          >
            <Edit3 className="w-2.5 h-2.5" />
            Edit GCash QR & Account
          </button>
        </div>

        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-4 flex flex-col justify-between gap-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                <Landmark className="w-3 h-3 text-rose-400" />
                <span className="text-sm font-semibold text-white">BPI Online / QR</span>
              </div>
              <p className={`text-[11px] font-medium ${settings.bpi_enabled !== '0' ? 'text-emerald-400' : 'text-red-400'}`}>
                {settings.bpi_enabled !== '0' ? 'Active · Store BPI Account' : 'Disabled'}
              </p>
              <p className="text-xs text-slate-300 truncate">
                {settings.bpi_account_name || 'No account name set'}
              </p>
              <p className="text-xs font-mono text-slate-400">
                {settings.bpi_account_number || 'No BPI account # set'}
              </p>
            </div>
            <div className="w-12 h-12 rounded-lg bg-white p-1 shrink-0 flex items-center justify-center overflow-hidden border border-white/15">
              {settings.bpi_qr_url ? (
                <ProductImage
                  src={settings.bpi_qr_url}
                  alt="BPI QR Code"
                  className="w-full h-full object-contain"
                />
              ) : (
                <QrCode className="w-4 h-4 text-slate-400" />
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => openPaymentEditor('bpi')}
            className="w-full py-1.5 rounded-lg border border-white/15 text-xs font-medium text-[#0088FF] hover:bg-[#0088FF]/10 inline-flex items-center justify-center gap-1.5"
          >
            <Edit3 className="w-2.5 h-2.5" />
            Edit BPI QR & Account
          </button>
        </div>

        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-4 flex flex-col justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Truck className="w-3 h-3 text-emerald-400" />
              <span className="text-sm font-semibold text-white">Cash on Delivery</span>
            </div>
            <p className={`text-[11px] font-medium ${settings.cod_enabled !== '0' ? 'text-emerald-400' : 'text-red-400'}`}>
              {settings.cod_enabled !== '0' ? 'Active · Delivery Orders' : 'Disabled'}
            </p>
            <p className="text-xs text-slate-400">
              Customer pays cash to the courier upon Door-to-Door Delivery.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openPaymentEditor('cash')}
            className="w-full py-1.5 rounded-lg border border-white/15 text-xs font-medium text-slate-200 hover:bg-white/5 inline-flex items-center justify-center gap-1.5"
          >
            <Edit3 className="w-2.5 h-2.5" />
            Configure COD
          </button>
        </div>

        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-4 flex flex-col justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Banknote className="w-3 h-3 text-amber-400" />
              <span className="text-sm font-semibold text-white">Cash Payment</span>
            </div>
            <p className={`text-[11px] font-medium ${settings.cash_payment_enabled !== '0' ? 'text-emerald-400' : 'text-red-400'}`}>
              {settings.cash_payment_enabled !== '0' ? 'Active · Store Counter / Cash' : 'Disabled'}
            </p>
            <p className="text-xs text-slate-400">
              Customer pays cash directly at Store Pick Up counter or upon handover.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openPaymentEditor('cash')}
            className="w-full py-1.5 rounded-lg border border-white/15 text-xs font-medium text-slate-200 hover:bg-white/5 inline-flex items-center justify-center gap-1.5"
          >
            <Edit3 className="w-2.5 h-2.5" />
            Configure Cash Payment
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-4">
          <p className="text-xs text-slate-400">Received Payments</p>
          <p className="font-mono text-xl font-bold tabular-nums text-white mt-1">
            {formatPHP(totalReceived)}
          </p>
        </div>
        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-4">
          <p className="text-xs text-slate-400">Successful</p>
          <p className="font-mono text-xl font-bold tabular-nums text-emerald-400 mt-1">
            {paidCount}
          </p>
        </div>
        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-4">
          <p className="text-xs text-slate-400">Pending</p>
          <p className="font-mono text-xl font-bold tabular-nums text-amber-400 mt-1">
            {pendingCount}
          </p>
        </div>
        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-4">
          <p className="text-xs text-slate-400">Failed</p>
          <p className="font-mono text-xl font-bold tabular-nums text-red-400 mt-1">
            {failedCount}
          </p>
        </div>
        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-4">
          <p className="text-xs text-slate-400">Refunded</p>
          <p className="font-mono text-xl font-bold tabular-nums text-slate-200 mt-1">
            {refundedCount}
          </p>
        </div>
      </div>

      {/* Payment Method Breakdown */}
      <div className="bg-[#0F131C] border border-white/10 rounded-xl p-5">
        <h3 className="text-sm font-semibold text-white mb-4">
          Payment Method Breakdown (PHP)
        </h3>
        <div className="h-52">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={data.methodBreakdown.map((m) => ({
                method: m.payment_method,
                amountPhp: Math.round(m.paid_centavos / 100),
              }))}
            >
              <XAxis dataKey="method" stroke="#94A3B8" fontSize={12} />
              <YAxis stroke="#94A3B8" fontSize={12} />
              <Tooltip
                contentStyle={{ backgroundColor: '#0F131C', border: '1px solid rgba(255,255,255,0.12)' }}
              />
              <Bar dataKey="amountPhp" fill="#0088FF" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Mobile, Tablet & Compact Laptop Stacked Transactions Cards */}
      <div className="xl:hidden grid grid-cols-1 md:grid-cols-2 gap-3">
        {data.transactions.map((t, idx) => {
          let meta: { paymentReference?: string } = {};
          try {
            meta = JSON.parse(String(t.raw_metadata_json || '{}'));
          } catch {
            meta = {};
          }
          return (
            <div
              key={String(t.cloud_payment_id || t.transaction_ref || t.order_number || t.id || idx)}
              className="bg-[#0F131C] border border-white/10 rounded-xl p-4 space-y-2.5 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-mono text-white font-semibold truncate">
                    {String(t.transaction_ref)}
                    {Number(t.is_simulated) === 1 && (
                      <span className="ml-1.5 text-[11px] text-amber-400">(Sim)</span>
                    )}
                  </p>
                  <p className="font-mono text-[11px] text-slate-300">{String(t.order_number)}</p>
                  <p className="text-slate-300 truncate">{String(t.customer_name)}</p>
                </div>
                <div className="text-right shrink-0">
                  <p className="font-mono font-bold text-white tabular-nums">
                    {formatPHP(Number(t.amount_centavos))}
                  </p>
                  <p className="text-[11px] text-slate-200">{String(t.status)}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                <span>
                  {String(t.payment_method)}
                  {meta.paymentReference ? ` · Ref: ${meta.paymentReference}` : ''}
                </span>
                <span className="tabular-nums">
                  {new Date(String(t.created_at)).toLocaleDateString('en-PH')}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-white/8">
                <button
                  type="button"
                  onClick={() => setSelectedTx(t)}
                  className="px-3 py-1.5 rounded border border-[#0088FF]/45 text-[#0088FF] hover:bg-[#0088FF]/10 font-medium"
                >
                  Details
                </button>
                {canVerify && t.status === 'Pending' && (
                  <button
                    type="button"
                    onClick={() => handleVerify(t)}
                    disabled={verifyingKey === String(t.cloud_payment_id || t.transaction_ref || t.id)}
                    className="px-3 py-1.5 rounded border border-emerald-500/45 text-emerald-400 hover:bg-emerald-500/10 inline-flex items-center gap-1 font-medium"
                  >
                    <RefreshCw className="w-2.5 h-2.5" />
                    {t.checkout_session_id ? 'Verify' : 'Confirm Paid'}
                  </button>
                )}
                {canRefund && (t.status === 'Paid' || t.status === 'Partially Refunded') && (
                  <button
                    type="button"
                    onClick={() => {
                      setRefundTarget(t);
                      setRefundAmountPeso(String(Number(t.amount_centavos) / 100));
                    }}
                    className="px-3 py-1.5 rounded border border-amber-500/45 text-amber-400 hover:bg-amber-500/10 inline-flex items-center gap-1 font-medium"
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                    Refund
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Transactions Table */}
      <div className="hidden xl:block bg-[#0F131C] border border-white/10 rounded-xl overflow-hidden">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 text-slate-400">
            <tr>
              <th className="py-3 px-4">Transaction ID</th>
              <th className="py-3 px-4">Order ID</th>
              <th className="py-3 px-4">Customer</th>
              <th className="py-3 px-4">Method & Ref #</th>
              <th className="py-3 px-4 text-right">Amount</th>
              <th className="py-3 px-4">Date</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/8">
            {data.transactions.map((t, idx) => {
              let meta: { paymentReference?: string } = {};
              try {
                meta = JSON.parse(String(t.raw_metadata_json || '{}'));
              } catch {
                meta = {};
              }
              return (
                <tr key={String(t.cloud_payment_id || t.transaction_ref || t.order_number || t.id || idx)} className="hover:bg-white/[0.02]">
                  <td className="py-3 px-4 font-mono text-white">
                    {String(t.transaction_ref)}
                    {Number(t.is_simulated) === 1 && (
                      <span className="ml-1.5 text-[11px] text-amber-400">(Simulated)</span>
                    )}
                  </td>
                  <td className="py-3 px-4 font-mono text-slate-300">{String(t.order_number)}</td>
                  <td className="py-3 px-4 text-slate-200">{String(t.customer_name)}</td>
                  <td className="py-3 px-4 text-slate-300">
                    <span>{String(t.payment_method)}</span>
                    {meta.paymentReference && (
                      <span className="block text-[11px] font-mono text-emerald-400">
                        Ref: {meta.paymentReference}
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-white">
                    {formatPHP(Number(t.amount_centavos))}
                  </td>
                  <td className="py-3 px-4 text-slate-400 tabular-nums">
                    {new Date(String(t.created_at)).toLocaleDateString('en-PH')}
                  </td>
                  <td className="py-3 px-4 text-slate-200">{String(t.status)}</td>
                  <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                    <button
                      onClick={() => setSelectedTx(t)}
                      className="text-[#0088FF] hover:underline"
                    >
                      Details
                    </button>
                    {canVerify && t.status === 'Pending' && (
                      <button
                        onClick={() => handleVerify(t)}
                        disabled={verifyingKey === String(t.cloud_payment_id || t.transaction_ref || t.id)}
                        className="text-emerald-400 hover:underline inline-flex items-center gap-1 font-medium"
                      >
                        <RefreshCw className="w-2.5 h-2.5" />
                        {t.checkout_session_id ? 'Verify' : 'Confirm Paid'}
                      </button>
                    )}
                    {canRefund && (t.status === 'Paid' || t.status === 'Partially Refunded') && (
                      <button
                        onClick={() => {
                          setRefundTarget(t);
                          setRefundAmountPeso(String(Number(t.amount_centavos) / 100));
                        }}
                        className="text-amber-400 hover:underline inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-2.5 h-2.5" />
                        Refund
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Edit Online Payments & QR Code Modal */}
      {editModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75">
          <form
            onSubmit={handleSavePaymentConfig}
            className="w-full max-w-2xl bg-[#0F131C] border border-white/15 rounded-xl p-6 space-y-5 max-h-[92vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div>
                <h3 className="font-display text-lg font-bold text-white">
                  Edit Online Payment Accounts & QR Codes
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Connect Admin GCash QR, Store BPI QR, Cash on Delivery, and Cash Payment directly to Customer Checkout.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditModalOpen(false)}
                aria-label="Close payment settings modal"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
              >
                <X className="w-3 h-3" />
                <span>Close</span>
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setEditTab('gcash')}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold border ${
                  editTab === 'gcash'
                    ? 'bg-[#0088FF] border-[#0088FF] text-white'
                    : 'bg-[#07090E] border-white/15 text-slate-300 hover:text-white'
                }`}
              >
                GCash (Admin Direct QR)
              </button>
              <button
                type="button"
                onClick={() => setEditTab('bpi')}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold border ${
                  editTab === 'bpi'
                    ? 'bg-[#0088FF] border-[#0088FF] text-white'
                    : 'bg-[#07090E] border-white/15 text-slate-300 hover:text-white'
                }`}
              >
                BPI (Store Bank & QR)
              </button>
              <button
                type="button"
                onClick={() => setEditTab('cash')}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold border ${
                  editTab === 'cash'
                    ? 'bg-[#0088FF] border-[#0088FF] text-white'
                    : 'bg-[#07090E] border-white/15 text-slate-300 hover:text-white'
                }`}
              >
                Cash on Delivery & Cash Payment
              </button>
            </div>

            {editTab === 'gcash' && (
              <div className="space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg bg-[#07090E] border border-white/10">
                  <label className="inline-flex items-center gap-2 text-sm font-medium text-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={gcashEnabled}
                      onChange={(e) => setGcashEnabled(e.target.checked)}
                      className="rounded border-white/20"
                    />
                    Enable GCash Payment on Checkout
                  </label>
                  <select
                    value={gcashMode}
                    onChange={(e) =>
                      setGcashMode(e.target.value === 'paymongo' ? 'paymongo' : 'direct_qr')
                    }
                    className="bg-[#0F131C] border border-white/15 rounded-lg px-3 py-1.5 text-xs text-white"
                  >
                    <option value="direct_qr">Direct Admin GCash (QR Code & Number)</option>
                    <option value="paymongo">PayMongo Gateway</option>
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-400 mb-1">Admin GCash Account Name</label>
                    <input
                      type="text"
                      value={gcashAccountName}
                      onChange={(e) => setGcashAccountName(e.target.value)}
                      placeholder="e.g. DAVE M. / DAVAO TECH BARGAIN"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Admin GCash Mobile Number</label>
                    <input
                      type="text"
                      value={gcashAccountNumber}
                      onChange={(e) => setGcashAccountNumber(e.target.value)}
                      placeholder="e.g. 09XX XXX XXXX"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white font-mono"
                    />
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-[#07090E] border border-white/10 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-white">Admin GCash QR Code Image</p>
                      <p className="text-[11px] text-slate-400">
                        Upload your GCash QR screenshot or insert an image link so customers can scan directly.
                      </p>
                    </div>
                    <label className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5">
                      <Upload className="w-2.5 h-2.5" />
                      {uploadingQrFor === 'gcash' ? 'Uploading QR...' : 'Insert GCash QR Image'}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        onChange={(e) => handleQrUpload('gcash', e)}
                        className="hidden"
                      />
                    </label>
                  </div>

                  <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
                    <div className="w-32 h-32 rounded-xl bg-white p-2 border border-white/20 shrink-0 flex items-center justify-center overflow-hidden">
                      {gcashQrUrl ? (
                        <ProductImage
                          src={gcashQrUrl}
                          alt="GCash QR Preview"
                          className="w-full h-full object-contain"
                        />
                      ) : (
                        <div className="text-center text-slate-500">
                          <QrCode className="w-4 h-4 mx-auto mb-1" />
                          <span className="text-[10px] block">No QR Code</span>
                        </div>
                      )}
                    </div>
                    <div className="flex-1 w-full space-y-2">
                      <label className="block text-slate-400">QR Image Path / URL</label>
                      <input
                        type="text"
                        value={gcashQrUrl}
                        onChange={(e) => setGcashQrUrl(e.target.value)}
                        placeholder="/uploads/products/... or https://..."
                        className="w-full bg-[#0F131C] border border-white/15 rounded-lg px-3 py-2 text-xs text-white font-mono"
                      />
                      {gcashQrUrl && (
                        <button
                          type="button"
                          onClick={() => setGcashQrUrl('')}
                          className="text-xs text-red-400 hover:underline"
                        >
                          Remove GCash QR Image
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">Customer GCash Instructions</label>
                  <textarea
                    rows={2}
                    value={gcashInstructions}
                    onChange={(e) => setGcashInstructions(e.target.value)}
                    placeholder="Instructions displayed to customers when paying via GCash..."
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                </div>
              </div>
            )}

            {editTab === 'bpi' && (
              <div className="space-y-4 text-xs">
                <div className="p-3.5 rounded-lg bg-[#07090E] border border-white/10">
                  <label className="inline-flex items-center gap-2 text-sm font-medium text-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bpiEnabled}
                      onChange={(e) => setBpiEnabled(e.target.checked)}
                      className="rounded border-white/20"
                    />
                    Enable BPI Online / QR Bank Transfer on Checkout
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-400 mb-1">Store BPI Account Name</label>
                    <input
                      type="text"
                      value={bpiAccountName}
                      onChange={(e) => setBpiAccountName(e.target.value)}
                      placeholder="e.g. DAVAO TECH BARGAIN"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Store BPI Account Number</label>
                    <input
                      type="text"
                      value={bpiAccountNumber}
                      onChange={(e) => setBpiAccountNumber(e.target.value)}
                      placeholder="e.g. XXXX-XXXX-XX"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white font-mono"
                    />
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-[#07090E] border border-white/10 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-white">Store BPI QR Code Image</p>
                      <p className="text-[11px] text-slate-400">
                        Upload your BPI QR code or insert an image URL connected to the store BPI account.
                      </p>
                    </div>
                    <label className="px-3.5 py-2 rounded-lg bg-[#0088FF] hover:bg-[#0073DB] text-white text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5">
                      <Upload className="w-2.5 h-2.5" />
                      {uploadingQrFor === 'bpi' ? 'Uploading QR...' : 'Insert BPI QR Image'}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        onChange={(e) => handleQrUpload('bpi', e)}
                        className="hidden"
                      />
                    </label>
                  </div>

                  <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
                    <div className="w-32 h-32 rounded-xl bg-white p-2 border border-white/20 shrink-0 flex items-center justify-center overflow-hidden">
                      {bpiQrUrl ? (
                        <ProductImage
                          src={bpiQrUrl}
                          alt="BPI QR Preview"
                          className="w-full h-full object-contain"
                        />
                      ) : (
                        <div className="text-center text-slate-500">
                          <QrCode className="w-4 h-4 mx-auto mb-1" />
                          <span className="text-[10px] block">No QR Code</span>
                        </div>
                      )}
                    </div>
                    <div className="flex-1 w-full space-y-2">
                      <label className="block text-slate-400">QR Image Path / URL</label>
                      <input
                        type="text"
                        value={bpiQrUrl}
                        onChange={(e) => setBpiQrUrl(e.target.value)}
                        placeholder="/uploads/products/... or https://..."
                        className="w-full bg-[#0F131C] border border-white/15 rounded-lg px-3 py-2 text-xs text-white font-mono"
                      />
                      {bpiQrUrl && (
                        <button
                          type="button"
                          onClick={() => setBpiQrUrl('')}
                          className="text-xs text-red-400 hover:underline"
                        >
                          Remove BPI QR Image
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">Customer BPI Instructions</label>
                  <textarea
                    rows={2}
                    value={bpiInstructions}
                    onChange={(e) => setBpiInstructions(e.target.value)}
                    placeholder="Instructions displayed to customers when paying via BPI..."
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                </div>
              </div>
            )}

            {editTab === 'cash' && (
              <div className="space-y-3 text-xs">
                <div className="p-4 rounded-xl bg-[#07090E] border border-white/10">
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={codEnabled}
                      onChange={(e) => setCodEnabled(e.target.checked)}
                      className="mt-0.5 rounded border-white/20"
                    />
                    <div>
                      <p className="text-sm font-semibold text-white">Enable Cash on Delivery (COD)</p>
                      <p className="text-slate-400 mt-0.5">
                        Allows customers selecting Door-to-Door Delivery to pay cash to the courier upon delivery.
                      </p>
                    </div>
                  </label>
                </div>

                <div className="p-4 rounded-xl bg-[#07090E] border border-white/10">
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cashPaymentEnabled}
                      onChange={(e) => setCashPaymentEnabled(e.target.checked)}
                      className="mt-0.5 rounded border-white/20"
                    />
                    <div>
                      <p className="text-sm font-semibold text-white">Enable Cash Payment</p>
                      <p className="text-slate-400 mt-0.5">
                        Allows customers to pay cash directly at the store counter or upon handover.
                      </p>
                    </div>
                  </label>
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 border-t border-white/10 pt-4">
              <button
                type="button"
                onClick={() => setEditModalOpen(false)}
                className="px-4 py-2 rounded-lg border border-white/15 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingConfig || Boolean(uploadingQrFor)}
                className="px-5 py-2 rounded-lg bg-[#0088FF] hover:bg-[#0073DB] text-white text-xs font-semibold disabled:opacity-50"
              >
                {savingConfig ? 'Saving...' : 'Save Payment Settings'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Transaction Details Modal */}
      {selectedTx && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75">
          <div className="w-full max-w-md bg-[#0F131C] border border-white/15 rounded-xl p-4 sm:p-6 space-y-4 max-h-[92dvh] overflow-y-auto">
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-display text-base sm:text-lg font-bold text-white break-all">
                Transaction {String(selectedTx.transaction_ref)}
              </h3>
              <button
                type="button"
                onClick={() => setSelectedTx(null)}
                aria-label="Close transaction details"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
              >
                <X className="w-3 h-3" />
                <span>Close</span>
              </button>
            </div>
            {(() => {
              let meta: { paymentReference?: string } = {};
              try {
                meta = JSON.parse(String(selectedTx.raw_metadata_json || '{}'));
              } catch {
                meta = {};
              }
              return (
                <div className="space-y-2 text-xs text-slate-300 break-words">
                  <p>Order Number: <span className="font-mono text-white break-all">{String(selectedTx.order_number)}</span></p>
                  <p>Method: <span className="text-white font-medium">{String(selectedTx.payment_method)}</span></p>
                  {meta.paymentReference && (
                    <p>Customer Reference #: <span className="font-mono text-emerald-400 break-all">{meta.paymentReference}</span></p>
                  )}
                  <p>Session ID: <span className="font-mono text-white break-all">{String(selectedTx.checkout_session_id || 'Direct / Cash')}</span></p>
                  <p>Amount: <span className="font-mono text-white">{formatPHP(Number(selectedTx.amount_centavos))}</span></p>
                  <p>Status: <span className="text-white">{String(selectedTx.status)}</span></p>
                  <p>Mode: <span className="text-white">{String(selectedTx.provider || (Number(selectedTx.is_simulated) === 1 ? 'Simulated Sandbox' : 'PayMongo API'))}</span></p>
                </div>
              );
            })()}
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                onClick={() =>
                  exportReportToPDF(`Receipt_${String(selectedTx.transaction_ref)}`, [
                    {
                      Transaction: selectedTx.transaction_ref,
                      Order: selectedTx.order_number,
                      Customer: selectedTx.customer_name,
                      Method: selectedTx.payment_method,
                      Amount_PHP: (Number(selectedTx.amount_centavos) / 100).toFixed(2),
                      Status: selectedTx.status,
                    },
                  ])
                }
                className="px-4 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold"
              >
                Download Receipt PDF
              </button>
              <button
                onClick={() => setSelectedTx(null)}
                className="px-4 py-2 rounded-lg border border-white/15 text-xs text-slate-300"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Refund Modal */}
      {refundTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75">
          <form
            onSubmit={handleRefundSubmit}
            className="w-full max-w-md bg-[#0F131C] border border-white/15 rounded-xl p-4 sm:p-6 space-y-4 max-h-[92dvh] overflow-y-auto"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-lg font-bold text-white">
                Process Refund
              </h3>
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                aria-label="Close refund modal"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
              >
                <X className="w-3 h-3" />
                <span>Close</span>
              </button>
            </div>
            <p className="text-xs text-slate-400 break-words">
              Order {String(refundTarget.order_number)} · Max {formatPHP(Number(refundTarget.amount_centavos))}
            </p>
            <div>
              <label className="block text-xs text-slate-300 mb-1">Refund Amount (PHP)</label>
              <input
                type="number"
                step="0.01"
                required
                value={refundAmountPeso}
                onChange={(e) => setRefundAmountPeso(e.target.value)}
                className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-300 mb-1">Refund Reason</label>
              <input
                type="text"
                required
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="e.g. Customer cancellation before dispatch"
                className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
              />
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="px-4 py-2 rounded-lg border border-white/15 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-500"
              >
                Confirm Refund
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

export function AdminCustomersModule() {
  const { notify } = useApp();
  const { cloudOrders, cloudPayments } = useFirebase();
  const [sqlCustomers, setSqlCustomers] = useState<Record<string, unknown>[]>([]);
  const [q, setQ] = useState('');
  const [history, setHistory] = useState<{
    customer: Record<string, unknown>;
    orders: Record<string, unknown>[];
    payments: Record<string, unknown>[];
  } | null>(null);

  const load = () => {
    apiFetch<Record<string, unknown>[]>('/api/admin/customers').then(setSqlCustomers).catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useLiveSync(['orders', 'payments'], load);

  const customers = useMemo(() => {
    const byEmail = new Map<string, Record<string, unknown>>();
    for (const c of sqlCustomers) {
      const email = String(c.email || '').trim().toLowerCase();
      if (email) byEmail.set(email, c);
    }
    const cloudAgg = new Map<
      string,
      { full_name: string; email: string; phone: string; order_count: number; total_spent_centavos: number }
    >();
    for (const o of cloudOrders as CloudOrderRecord[]) {
      const email = String(o.customerEmail || '').trim().toLowerCase();
      if (!email) continue;
      const prev = cloudAgg.get(email) || {
        full_name: o.customerName || email,
        email,
        phone: o.customerPhone || '',
        order_count: 0,
        total_spent_centavos: 0,
      };
      prev.order_count += 1;
      if (o.orderStatus !== 'Cancelled' && o.orderStatus !== 'Refunded') {
        prev.total_spent_centavos += Number(o.totalCentavos || 0);
      }
      cloudAgg.set(email, prev);
    }
    for (const [email, agg] of cloudAgg.entries()) {
      const existing = byEmail.get(email);
      if (existing) {
        byEmail.set(email, {
          ...existing,
          order_count: Math.max(Number(existing.order_count || 0), agg.order_count),
          total_spent_centavos: Math.max(
            Number(existing.total_spent_centavos || 0),
            agg.total_spent_centavos
          ),
        });
      } else {
        byEmail.set(email, {
          id: 0,
          full_name: agg.full_name,
          email: agg.email,
          phone: agg.phone,
          order_count: agg.order_count,
          total_spent_centavos: agg.total_spent_centavos,
          status: 'active',
        });
      }
    }
    return Array.from(byEmail.values());
  }, [sqlCustomers, cloudOrders]);

  const openCustomerHistory = async (c: Record<string, unknown>) => {
    const email = String(c.email || '').trim().toLowerCase();
    const cid = Number(c.id || 0);
    let sqlRes: typeof history = null;
    if (Number.isFinite(cid) && cid > 0) {
      sqlRes = await apiFetch<typeof history>(`/api/admin/customers/${cid}/history`).catch(() => null);
    }
    const matchingCloudOrders = (cloudOrders as CloudOrderRecord[])
      .filter((o) => String(o.customerEmail || '').trim().toLowerCase() === email)
      .map((o) => ({
        id: o.orderNumber,
        order_number: o.orderNumber,
        order_status: o.orderStatus,
        total_centavos: o.totalCentavos,
        created_at: o.createdAtIso,
      }));
    const orderByNum = new Map<string, Record<string, unknown>>();
    for (const o of sqlRes?.orders || []) {
      orderByNum.set(String(o.order_number || ''), o);
    }
    for (const co of matchingCloudOrders) {
      const num = String(co.order_number || '');
      if (!orderByNum.has(num)) orderByNum.set(num, co);
    }

    const matchingCloudPayments = (cloudPayments as CloudPaymentRecord[])
      .filter((p) => String(p.customerEmail || '').trim().toLowerCase() === email)
      .map((p) => ({
        id: p.paymentId,
        transaction_ref: p.transactionRef,
        order_number: p.orderNumber,
        amount_centavos: p.amountCentavos,
        status: p.status,
      }));
    const payByRef = new Map<string, Record<string, unknown>>();
    for (const p of sqlRes?.payments || []) {
      payByRef.set(String(p.transaction_ref || p.id || ''), p);
    }
    for (const cp of matchingCloudPayments) {
      const ref = String(cp.transaction_ref || cp.id || '');
      if (!payByRef.has(ref)) payByRef.set(ref, cp);
    }

    setHistory({
      customer: sqlRes?.customer || c,
      orders: Array.from(orderByNum.values()),
      payments: Array.from(payByRef.values()),
    });
  };

  const filtered = customers.filter(
    (c) =>
      String(c.full_name).toLowerCase().includes(q.toLowerCase()) ||
      String(c.email).toLowerCase().includes(q.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="font-display text-2xl font-bold text-white">Customer Management</h2>
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search customer name or email..."
          className="bg-[#0F131C] border border-white/15 rounded-lg px-3.5 py-2 text-sm text-white w-full sm:w-72"
        />
      </div>

      {/* Mobile, Tablet & Compact Laptop Stacked Customer Cards */}
      <div className="xl:hidden grid grid-cols-1 md:grid-cols-2 gap-3">
        {filtered.map((c) => (
          <div
            key={String(c.email || c.id)}
            className="bg-[#0F131C] border border-white/10 rounded-xl p-4 space-y-2.5 text-xs"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-semibold text-white truncate">{String(c.full_name)}</p>
                <p className="text-slate-400 truncate">{String(c.email)}</p>
              </div>
              <div className="text-right shrink-0">
                <p className="font-mono font-bold text-white tabular-nums">
                  {formatPHP(Number(c.total_spent_centavos))}
                </p>
                <p className="text-[11px] text-slate-400 tabular-nums">{String(c.order_count)} orders</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/8">
              <span className={c.status === 'active' ? 'text-emerald-400 uppercase font-medium' : 'text-red-400 uppercase font-medium'}>
                {String(c.status)}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void openCustomerHistory(c)}
                  className="px-3 py-1.5 rounded border border-[#0088FF]/45 text-[#0088FF] hover:bg-[#0088FF]/10 font-medium"
                >
                  History
                </button>
                {Number(c.id || 0) > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      const next = c.status === 'active' ? 'suspended' : 'active';
                      try {
                        await apiFetch(`/api/admin/customers/${String(c.id)}/status`, {
                          method: 'PUT',
                          body: JSON.stringify({ status: next }),
                        });
                        notify(`Customer account ${next}.`, 'info');
                        load();
                      } catch (err: unknown) {
                        notify(err instanceof Error ? err.message : 'Unable to update customer status.', 'error');
                      }
                    }}
                    className="px-3 py-1.5 rounded border border-white/15 text-slate-200 hover:bg-white/5 font-medium"
                  >
                    {c.status === 'active' ? 'Suspend' : 'Activate'}
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="hidden xl:block bg-[#0F131C] border border-white/10 rounded-xl overflow-hidden">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 text-slate-400">
            <tr>
              <th className="py-3 px-4">Customer</th>
              <th className="py-3 px-4">Email</th>
              <th className="py-3 px-4">Orders</th>
              <th className="py-3 px-4 text-right">Total Spent</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/8">
            {filtered.map((c) => (
              <tr key={String(c.email || c.id)}>
                <td className="py-3 px-4 font-medium text-white">{String(c.full_name)}</td>
                <td className="py-3 px-4 text-slate-300">{String(c.email)}</td>
                <td className="py-3 px-4 font-mono tabular-nums text-slate-300">
                  {String(c.order_count)}
                </td>
                <td className="py-3 px-4 text-right font-mono tabular-nums text-white">
                  {formatPHP(Number(c.total_spent_centavos))}
                </td>
                <td className="py-3 px-4">
                  <span className={c.status === 'active' ? 'text-emerald-400' : 'text-red-400'}>
                    {String(c.status)}
                  </span>
                </td>
                <td className="py-3 px-4 text-right space-x-3">
                  <button
                    onClick={() => void openCustomerHistory(c)}
                    className="text-[#0088FF] hover:underline"
                  >
                    History
                  </button>
                  {Number(c.id || 0) > 0 && (
                    <button
                      onClick={async () => {
                        const next = c.status === 'active' ? 'suspended' : 'active';
                        try {
                          await apiFetch(`/api/admin/customers/${String(c.id)}/status`, {
                            method: 'PUT',
                            body: JSON.stringify({ status: next }),
                          });
                          notify(`Customer account ${next}.`, 'info');
                          load();
                        } catch (err: unknown) {
                          notify(err instanceof Error ? err.message : 'Unable to update customer status.', 'error');
                        }
                      }}
                      className="text-slate-300 hover:text-white"
                    >
                      {c.status === 'active' ? 'Suspend' : 'Activate'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {history && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75">
          <div className="w-full max-w-2xl bg-[#0F131C] border border-white/15 rounded-xl p-4 sm:p-6 space-y-4 max-h-[92dvh] overflow-y-auto">
            <div className="flex justify-between items-center gap-2">
              <h3 className="font-display text-base sm:text-lg font-bold text-white break-words">
                {String(history.customer.full_name)} — Purchase History
              </h3>
              <button
                type="button"
                onClick={() => setHistory(null)}
                aria-label="Close customer history"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
              >
                <X className="w-3 h-3" />
                <span>Close</span>
              </button>
            </div>
            <p className="text-xs text-slate-400 break-words">
              {String(history.customer.email)} · {history.orders.length} Orders ·{' '}
              {history.payments.length} Payments
            </p>
            <div className="space-y-2">
              {history.orders.map((o, idx) => (
                <div
                  key={String(o.order_number || o.id || idx)}
                  className="p-3 rounded-lg bg-[#07090E] border border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <span className="font-mono text-white break-all">{String(o.order_number)}</span>
                  <span className="text-slate-300">{String(o.order_status)}</span>
                  <span className="font-mono text-[#0088FF]">
                    {formatPHP(Number(o.total_centavos))}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function AdminReportsModule() {
  const { cloudOrders, cloudCatalog, cloudPayments } = useFirebase();
  const [reportType, setReportType] = useState('daily');
  const [sqlRows, setSqlRows] = useState<Record<string, unknown>[]>([]);

  const reportTypes = [
    { id: 'daily', label: 'Daily Sales' },
    { id: 'weekly', label: 'Weekly Sales' },
    { id: 'monthly', label: 'Monthly Sales' },
    { id: 'annual', label: 'Annual Sales' },
    { id: 'product_sales', label: 'Product Sales' },
    { id: 'inventory', label: 'Inventory Stock' },
    { id: 'customer_purchases', label: 'Customer Purchases' },
    { id: 'payments', label: 'Payment Transactions' },
    { id: 'orders', label: 'Order History' },
    { id: 'refunds', label: 'Refund History' },
  ];

  const loadReport = () => {
    apiFetch<{ rows: Record<string, unknown>[] }>(`/api/admin/reports?type=${reportType}`)
      .then((res) => setSqlRows(res.rows))
      .catch(() => setSqlRows([]));
  };

  useEffect(() => {
    loadReport();
  }, [reportType]);

  useLiveSync(['orders', 'payments', 'inventory', 'products'], loadReport);

  const rows = useMemo<Record<string, unknown>[]>(() => {
    if (sqlRows.length > 0) return sqlRows;

    const orders = cloudOrders as CloudOrderRecord[];
    const catalog = cloudCatalog as CloudCatalogProduct[];
    const payments = cloudPayments as CloudPaymentRecord[];

    const aggregateSales = (periodFn: (iso: string) => string) => {
      const map = new Map<string, { period: string; orders: number; revenue_php: string }>();
      const totals = new Map<string, { orders: number; centavos: number }>();
      for (const o of orders) {
        if (o.orderStatus === 'Cancelled' || o.orderStatus === 'Refunded') continue;
        const p = periodFn(o.createdAtIso || new Date().toISOString());
        const prev = totals.get(p) || { orders: 0, centavos: 0 };
        prev.orders += 1;
        prev.centavos += Number(o.totalCentavos || 0);
        totals.set(p, prev);
      }
      for (const [p, v] of totals.entries()) {
        map.set(p, { period: p, orders: v.orders, revenue_php: (v.centavos / 100).toFixed(2) });
      }
      return Array.from(map.values()).sort((a, b) => b.period.localeCompare(a.period));
    };

    switch (reportType) {
      case 'daily':
        return aggregateSales((iso) => iso.slice(0, 10));
      case 'weekly':
        return aggregateSales((iso) => {
          const d = new Date(iso);
          if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
          const jan1 = new Date(d.getFullYear(), 0, 1);
          const wk = Math.ceil((((d.getTime() - jan1.getTime()) / 86400000) + jan1.getDay() + 1) / 7);
          return `${d.getFullYear()}-W${String(wk).padStart(2, '0')}`;
        });
      case 'monthly':
        return aggregateSales((iso) => iso.slice(0, 7));
      case 'annual':
        return aggregateSales((iso) => iso.slice(0, 4));
      case 'product_sales': {
        const prodMap = new Map<string, { sku: string; product: string; units: number; centavos: number }>();
        for (const o of orders) {
          if (o.orderStatus === 'Cancelled') continue;
          let items: Array<Record<string, unknown>> = [];
          try {
            const parsed = JSON.parse(o.itemsJson || '[]');
            if (Array.isArray(parsed)) items = parsed;
          } catch {
            items = [];
          }
          for (const it of items) {
            const sku = String(it.sku || it.product_name || '');
            if (!sku) continue;
            const prev = prodMap.get(sku) || {
              sku,
              product: String(it.product_name || sku),
              units: 0,
              centavos: 0,
            };
            prev.units += Number(it.quantity || 1);
            prev.centavos += Number(it.line_total_centavos || 0);
            prodMap.set(sku, prev);
          }
        }
        return Array.from(prodMap.values()).map((v) => ({
          sku: v.sku,
          product: v.product,
          units_sold: v.units,
          revenue_php: (v.centavos / 100).toFixed(2),
        }));
      }
      case 'inventory':
        return catalog.map((c) => ({
          sku: c.sku,
          product: c.name,
          category: c.categoryName,
          stock_qty: c.stockQty,
          price_php: ((c.salePriceCentavos || c.priceCentavos) / 100).toFixed(2),
          status: c.status,
        }));
      case 'customer_purchases': {
        const custMap = new Map<string, { name: string; email: string; orders: number; centavos: number }>();
        for (const o of orders) {
          const email = String(o.customerEmail || '').toLowerCase();
          if (!email) continue;
          const prev = custMap.get(email) || {
            name: o.customerName,
            email,
            orders: 0,
            centavos: 0,
          };
          prev.orders += 1;
          prev.centavos += Number(o.totalCentavos || 0);
          custMap.set(email, prev);
        }
        return Array.from(custMap.values()).map((c) => ({
          customer: c.name,
          email: c.email,
          orders: c.orders,
          total_spent_php: (c.centavos / 100).toFixed(2),
        }));
      }
      case 'payments':
        return payments.map((p) => ({
          transaction_ref: p.transactionRef,
          order_number: p.orderNumber,
          customer: p.customerName,
          method: p.paymentMethod,
          amount_php: (p.amountCentavos / 100).toFixed(2),
          status: p.status,
          date: p.createdAtIso,
        }));
      case 'refunds':
        return payments
          .filter((p) => p.status === 'Refunded' || p.status === 'Partially Refunded')
          .map((p) => ({
            transaction_ref: p.transactionRef,
            order_number: p.orderNumber,
            customer: p.customerName,
            amount_php: (p.amountCentavos / 100).toFixed(2),
            status: p.status,
            date: p.createdAtIso,
          }));
      case 'orders':
      default:
        return orders.map((o) => ({
          order_number: o.orderNumber,
          customer: o.customerName,
          status: o.orderStatus,
          payment_status: o.paymentStatus,
          total_php: (o.totalCentavos / 100).toFixed(2),
          created_at: o.createdAtIso,
        }));
    }
  }, [sqlRows, reportType, cloudOrders, cloudCatalog, cloudPayments]);

  const activeLabel = reportTypes.find((r) => r.id === reportType)?.label || reportType;
  const cols = rows.length > 0 ? Object.keys(rows[0]) : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="font-display text-2xl font-bold text-white">Reports & Analytics Export</h2>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => exportReportToExcel(activeLabel, rows, 'csv')}
            className="px-3.5 py-2 rounded-lg border border-white/15 text-xs font-medium text-slate-200 hover:bg-white/5 inline-flex items-center gap-1.5"
          >
            <Download className="w-2.5 h-2.5" />
            Export CSV
          </button>
          <button
            onClick={() => exportReportToExcel(activeLabel, rows, 'xlsx')}
            className="px-3.5 py-2 rounded-lg border border-white/15 text-xs font-medium text-slate-200 hover:bg-white/5 inline-flex items-center gap-1.5"
          >
            <Download className="w-2.5 h-2.5" />
            Export Excel (.xlsx)
          </button>
          <button
            onClick={() => exportReportToPDF(`${activeLabel} Report`, rows)}
            className="px-3.5 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] inline-flex items-center gap-1.5"
          >
            <Download className="w-2.5 h-2.5" />
            Export PDF
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {reportTypes.map((r) => (
          <button
            key={r.id}
            onClick={() => setReportType(r.id)}
            className={`px-3.5 py-2 rounded-lg text-xs font-medium ${
              reportType === r.id
                ? 'bg-[#0088FF] text-white'
                : 'bg-[#0F131C] border border-white/10 text-slate-300 hover:text-white'
            }`}
          >
            {r.label}
          </button>
        ))}
      </div>

      {rows.length === 0 ? (
        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-8 text-center text-sm text-slate-400">
          No records available for {activeLabel}.
        </div>
      ) : (
        <>
          <div className="xl:hidden grid grid-cols-1 md:grid-cols-2 gap-3">
            {rows.slice(0, 50).map((row, idx) => (
              <div key={idx} className="bg-[#0F131C] border border-white/10 rounded-xl p-4 space-y-1.5 text-xs">
                {cols.map((c) => (
                  <div key={c} className="flex items-start justify-between gap-3">
                    <span className="text-[11px] text-slate-400 capitalize shrink-0">{c.replace(/_/g, ' ')}</span>
                    <span className="font-mono text-slate-200 text-right break-all">{String(row[c] ?? '')}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
          <div className="hidden xl:block bg-[#0F131C] border border-white/10 rounded-xl overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/10 text-slate-400">
                <tr>
                  {cols.map((c) => (
                    <th key={c} className="py-3 px-3">
                      {c.replace(/_/g, ' ')}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-white/8">
                {rows.map((row, idx) => (
                  <tr key={idx}>
                    {cols.map((c) => (
                      <td key={c} className="py-3 px-3 font-mono tabular-nums text-slate-200 break-words">
                        {String(row[c] ?? '')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

export function AdminStaffModule() {
  const { notify, refreshMe, navigate } = useApp();
  const {
    isBootstrapAdmin,
    loginWithGoogle,
    loginWithGoogleRedirect,
    syncStaffAccountsToCloud,
    deleteStaffAccountsFromCloud,
    syncAdminAccountToCloud,
  } = useFirebase();
  const [staffPopupBlocked, setStaffPopupBlocked] = useState(false);
  const [staffPopupMsg, setStaffPopupMsg] = useState('');
  const [data, setData] = useState<{
    staff: Record<string, unknown>[];
    staffMembers?: Record<string, unknown>[];
    permissionsMatrix: { role: string; permission: string; description: string }[];
  }>({ staff: [], staffMembers: [], permissionsMatrix: [] });
  const [adminName, setAdminName] = useState('');
  const [adminUsername, setAdminUsername] = useState('');

  // New Staff Account Form State
  const [staffFullName, setStaffFullName] = useState('');
  const [staffUsername, setStaffUsername] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffPassword, setStaffPassword] = useState('');
  const [staffConfirmPassword, setStaffConfirmPassword] = useState('');
  const [showStaffPassword, setShowStaffPassword] = useState(false);
  const [showStaffConfirmPassword, setShowStaffConfirmPassword] = useState(false);
  const [creatingStaff, setCreatingStaff] = useState(false);
  const [staffGoogleProof, setStaffGoogleProof] = useState<{ token: string; email: string } | null>(null);
  const [verifyingStaffGoogle, setVerifyingStaffGoogle] = useState(false);
  const [invalidModal, setInvalidModal] = useState<{
    open: boolean;
    title?: string;
    message: string;
    attemptedEmail?: string;
  }>({ open: false, message: '' });

  // Staff Deletion Controls State
  const [selectedStaffIds, setSelectedStaffIds] = useState<number[]>([]);
  const [confirmDeleteStaffId, setConfirmDeleteStaffId] = useState<number | null>(null);
  const [confirmBulkDeleteStaff, setConfirmBulkDeleteStaff] = useState(false);
  const [deletingStaff, setDeletingStaff] = useState(false);

  const load = () => {
    apiFetch<typeof data>('/api/admin/staff')
      .then((res) => {
        setData(res);
        const first = res.staff[0];
        if (first) {
          setAdminName(String(first.full_name || ''));
          setAdminUsername(String(first.username || ''));
        }
        const list = res.staffMembers || [];
        const validIds = new Set(list.map((m) => Number(m.id)));
        setSelectedStaffIds((prev) => prev.filter((id) => validIds.has(id)));
        const vaultEntries = upsertAdminStaffVault(list);
        if (isBootstrapAdmin && vaultEntries.length > 0) {
          void syncStaffAccountsToCloud(vaultEntries).catch(() => {});
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    load();
    const onSynced = () => load();
    window.addEventListener('dtb:staff-synced', onSynced);
    return () => window.removeEventListener('dtb:staff-synced', onSynced);
  }, []);

  const primaryAdmin = data.staff[0];
  const staffMembers = data.staffMembers || [];
  const allStaffSelected =
    staffMembers.length > 0 &&
    staffMembers.every((m) => selectedStaffIds.includes(Number(m.id)));

  const handleVerifyStaffGoogle = async () => {
    setVerifyingStaffGoogle(true);
    try {
      const fbUser = await loginWithGoogle();
      const rawEmail = (fbUser.email || '').trim().toLowerCase();
      const check = validateRealGmailAddress(rawEmail);
      if (!check.valid) {
        setStaffGoogleProof(null);
        setInvalidModal({
          open: true,
          title: 'Invalid Staff Gmail Rejected',
          message: check.reason || 'Only active real @gmail.com accounts are allowed for Staff.',
          attemptedEmail: rawEmail || undefined,
        });
        return;
      }
      const idToken = await fbUser.getIdToken(true);
      setStaffGoogleProof({ token: idToken, email: check.email });
      setStaffEmail(check.email);
      if (!staffFullName.trim() && fbUser.displayName) {
        setStaffFullName(fbUser.displayName);
      }
      setInvalidModal((prev) => ({ ...prev, open: false }));
      setStaffPopupBlocked(false);
      setStaffPopupMsg('');
      notify(`Staff Gmail verified via Google: ${check.email}`, 'success');
    } catch (err: unknown) {
      if (err instanceof GooglePopupBlockedError) {
        setStaffPopupBlocked(true);
        setStaffPopupMsg(err.message);
        notify(err.message, 'error');
      } else {
        notify(err instanceof Error ? err.message : 'Google verification cancelled.', 'error');
      }
    } finally {
      setVerifyingStaffGoogle(false);
    }
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateRealGmailAddress(staffEmail);
    if (!check.valid) {
      setInvalidModal({
        open: true,
        title: 'Invalid Staff Gmail Rejected',
        message: check.reason || 'Please enter a valid real @gmail.com address.',
        attemptedEmail: staffEmail.trim() || undefined,
      });
      return;
    }
    if (staffGoogleProof && staffGoogleProof.email !== check.email) {
      setInvalidModal({
        open: true,
        title: 'Google Gmail Mismatch',
        message: `Verified Google account is ${staffGoogleProof.email}, which does not match ${check.email}.`,
        attemptedEmail: check.email,
      });
      return;
    }
    if (staffPassword !== staffConfirmPassword) {
      notify('Passwords do not match.', 'error');
      return;
    }
    setCreatingStaff(true);
    try {
      clearStaffDeletedTombstone(staffUsername, check.email);
      const res = await apiFetch<{ message: string; staffMember?: Record<string, unknown> | null }>(
        '/api/admin/staff-members',
        {
          method: 'POST',
          body: JSON.stringify({
            fullName: staffFullName,
            username: staffUsername,
            email: check.email,
            password: staffPassword,
            ...(staffGoogleProof?.token ? { firebaseIdToken: staffGoogleProof.token } : {}),
          }),
        }
      );
      if (res.staffMember) {
        const upserted = upsertAdminStaffVault([res.staffMember]);
        if (isBootstrapAdmin && upserted.length > 0) {
          void syncStaffAccountsToCloud(upserted).catch(() => {});
        }
      }
      notify(res.message, 'success');
      setStaffFullName('');
      setStaffUsername('');
      setStaffEmail('');
      setStaffPassword('');
      setStaffConfirmPassword('');
      setStaffGoogleProof(null);
      load();
    } catch (err: unknown) {
      const apiErr = err as Error & { invalidGmail?: boolean };
      const msg = apiErr instanceof Error ? apiErr.message : 'Unable to create staff account.';
      if (apiErr.invalidGmail) {
        setInvalidModal({
          open: true,
          title: 'Invalid Staff Gmail Rejected',
          message: msg,
          attemptedEmail: check.email,
        });
      } else {
        notify(msg, 'error');
      }
    } finally {
      setCreatingStaff(false);
    }
  };

  const handleUpdateStaff = async (
    id: number,
    payload: { role?: string; status?: 'active' | 'suspended'; newPassword?: string }
  ) => {
    try {
      const target = staffMembers.find((m) => Number(m.id) === id);
      let sqlOk = false;
      let updatedMember: Record<string, unknown> | null = null;
      try {
        const res = await apiFetch<{ message: string; staffMember?: Record<string, unknown> | null }>(
          `/api/admin/staff-members/${id}`,
          {
            method: 'PUT',
            body: JSON.stringify(payload),
          }
        );
        sqlOk = true;
        updatedMember = res.staffMember || null;
      } catch {
        sqlOk = false;
      }
      const nextMemberRecord = updatedMember || (target ? { ...target, ...(payload.role ? { role: payload.role } : {}), ...(payload.status ? { status: payload.status } : {}) } : null);
      let cloudSynced = false;
      if (nextMemberRecord) {
        const upserted = upsertAdminStaffVault([nextMemberRecord]);
        if (isBootstrapAdmin && upserted.length > 0) {
          try {
            const count = await syncStaffAccountsToCloud(upserted);
            cloudSynced = count > 0;
          } catch {
            cloudSynced = false;
          }
        }
      }
      if (!sqlOk && !cloudSynced) {
        throw new Error('Unable to update staff account. Connect Cloud DB above and try again.');
      }
      notify('Staff account updated.', 'success');
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Failed to update staff account.', 'error');
    }
  };

  const handleDeleteStaff = async (id: number) => {
    if (deletingStaff) return;
    setDeletingStaff(true);
    try {
      const target = staffMembers.find((m) => Number(m.id) === id);
      let msg = 'Staff account deleted.';
      let deletedAccount: { id?: number; username: string | null; email: string } | undefined;
      try {
        const res = await apiFetch<{
          message: string;
          deletedAccount?: { id: number; username: string | null; email: string };
        }>(`/api/admin/staff-members/${id}`, { method: 'DELETE' });
        msg = res.message || msg;
        deletedAccount = res.deletedAccount;
      } catch {
        // Vercel cold-start fallback: remove from vault + Firestore Cloud DB
      }
      const removedAccounts = deletedAccount
        ? [deletedAccount]
        : target
        ? [{ username: String(target.username || ''), email: String(target.email || '') }]
        : [];
      const keys = markStaffDeletedInVault(removedAccounts);
      if (isBootstrapAdmin && keys.length > 0) {
        await deleteStaffAccountsFromCloud(keys);
      }
      setConfirmDeleteStaffId(null);
      setSelectedStaffIds((prev) => prev.filter((item) => item !== id));
      notify(msg, 'success');
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Failed to remove staff account.', 'error');
    } finally {
      setDeletingStaff(false);
    }
  };

  const handleBulkDeleteStaff = async () => {
    if (deletingStaff || selectedStaffIds.length === 0) return;
    setDeletingStaff(true);
    try {
      const selectedRows = staffMembers
        .filter((m) => selectedStaffIds.includes(Number(m.id)))
        .map((m) => ({ username: String(m.username || ''), email: String(m.email || '') }));
      const res = await apiFetch<{
        message: string;
        deletedAccounts?: { id: number; username: string | null; email: string }[];
      }>('/api/admin/staff-members/delete', {
        method: 'POST',
        body: JSON.stringify({
          ids: selectedStaffIds,
          deleteAll: allStaffSelected,
        }),
      });
      const keys = markStaffDeletedInVault(res.deletedAccounts || selectedRows);
      if (isBootstrapAdmin && keys.length > 0) {
        await deleteStaffAccountsFromCloud(keys);
      }
      setSelectedStaffIds([]);
      setConfirmBulkDeleteStaff(false);
      notify(res.message, 'success');
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Failed to delete selected staff accounts.', 'error');
    } finally {
      setDeletingStaff(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-white">Store Admin & Staff Accounts</h2>
          <p className="text-xs text-slate-400 mt-1">
            Only 1 Super Admin account controls everything. Staff accounts stay saved permanently until deleted by the Admin.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!isBootstrapAdmin ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  try {
                    await loginWithGoogle();
                    setStaffPopupBlocked(false);
                    setStaffPopupMsg('');
                    notify('Cloud DB connected via Google.', 'success');
                  } catch (err: unknown) {
                    if (err instanceof GooglePopupBlockedError) {
                      setStaffPopupBlocked(true);
                      setStaffPopupMsg(err.message);
                    }
                    notify(err instanceof Error ? err.message : 'Google Sign-In cancelled.', 'error');
                  }
                }}
                className="px-3.5 py-2 rounded-lg border border-[#0088FF]/45 bg-[#0088FF]/10 text-xs font-medium text-[#70BEFF] hover:bg-[#0088FF]/20"
              >
                Connect Cloud DB
              </button>
              {staffPopupBlocked && (
                isGoogleAuthInEmbeddedFrame() ? (
                  <a
                    href={typeof window !== 'undefined' ? window.location.href : '/admin'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3.5 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0077E0]"
                  >
                    Open in New Tab
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      void loginWithGoogleRedirect().catch((err: unknown) => {
                        setStaffPopupMsg(err instanceof Error ? err.message : 'Full-page sign-in failed.');
                        notify(err instanceof Error ? err.message : 'Full-page sign-in failed.', 'error');
                      })
                    }
                    className="px-3.5 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0077E0]"
                  >
                    Use Full-Page Sign-In
                  </button>
                )
              )}
            </div>
          ) : (
            <span className="px-3 py-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-[11px] font-medium text-emerald-300">
              Cloud DB Synced
            </span>
          )}
          <button
            type="button"
            onClick={() => navigate('/staff/login')}
            className="px-3.5 py-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
          >
            Open Staff Login Portal (/staff/login)
          </button>
        </div>
      </div>

      {staffPopupBlocked && staffPopupMsg && (
        <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200">
          {staffPopupMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-[#0F131C] border border-white/10 rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-semibold text-white inline-flex items-center gap-2">
            <ShieldCheck className="w-3 h-3 text-[#0088FF]" />
            Active Sole Administrator
          </h3>
          {primaryAdmin ? (
            <div className="bg-[#07090E] border border-white/10 rounded-lg p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Name</span>
                <span className="font-semibold text-white">{String(primaryAdmin.full_name)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Username</span>
                <span className="font-mono text-[#0088FF]">@{String(primaryAdmin.username || 'admin')}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Gmail / Email</span>
                <span className="font-mono text-slate-200">{String(primaryAdmin.email)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Role</span>
                <span className="font-mono text-[#0088FF]">{String(primaryAdmin.role)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Google Gmail</span>
                <span className={Number(primaryAdmin.gmail_connected) ? 'text-emerald-400 font-medium' : 'text-amber-300 font-medium'}>
                  {Number(primaryAdmin.gmail_connected) ? 'Gmail Connected' : 'Not Verified'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Status</span>
                <span className="text-emerald-400 uppercase">{String(primaryAdmin.status)}</span>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-400">Loading administrator details...</p>
          )}

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const res = await apiFetch<{ user?: { fullName: string; username?: string; email: string; role: string }; adminSnapshot?: string }>(
                  '/api/auth/profile',
                  {
                    method: 'PUT',
                    body: JSON.stringify({ fullName: adminName, username: adminUsername }),
                  }
                );
                if (res.adminSnapshot && res.user) {
                  saveAdminSelfSnapshot(res.user, res.adminSnapshot);
                  if (isBootstrapAdmin) {
                    void syncAdminAccountToCloud({
                      fullName: res.user.fullName,
                      username: res.user.username,
                      email: res.user.email,
                      adminSnapshot: res.adminSnapshot,
                    }).catch(() => false);
                  }
                }
                await refreshMe();
                notify('Admin username and name updated.', 'success');
                load();
              } catch (err: unknown) {
                notify(err instanceof Error ? err.message : 'Unable to update admin details.', 'error');
              }
            }}
            className="bg-[#07090E] border border-white/10 rounded-lg p-4 space-y-3 text-xs"
          >
            <p className="font-semibold text-white">Update Admin Sign-In Username</p>
            <input
              type="text"
              required
              value={adminName}
              onChange={(e) => setAdminName(e.target.value)}
              placeholder="Admin Full Name"
              className="w-full bg-[#0F131C] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
            />
            <input
              type="text"
              required
              value={adminUsername}
              onChange={(e) => setAdminUsername(e.target.value)}
              placeholder="Admin Username (3-30 chars)"
              className="w-full bg-[#0F131C] border border-white/15 rounded-lg px-3 py-2 text-xs text-white font-mono"
            />
            <button type="submit" className="w-full py-2 rounded-lg bg-[#0088FF] text-white font-semibold hover:bg-[#0073DB]">
              Save Admin Username
            </button>
          </form>

          <div className="p-3.5 rounded-lg bg-[#07090E] border border-white/10 text-xs text-slate-400 leading-relaxed">
            Single-Admin Policy remains locked: only 1 Super Admin exists. Staff accounts created on the right have direct access to Inventory, Sales, and Payments and are logged in Audit Logs.
          </div>
        </div>

        <div className="lg:col-span-7 space-y-6">
          {/* Create New Staff Account */}
          <form
            onSubmit={handleCreateStaff}
            className="bg-[#0F131C] border border-emerald-500/25 rounded-xl p-6 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white inline-flex items-center gap-2">
                <UserPlus className="w-3 h-3 text-emerald-400" />
                Create Staff Account (Inventory, Sales & Payments)
              </h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-400 mb-1">Staff Full Name *</label>
                <input
                  type="text"
                  required
                  value={staffFullName}
                  onChange={(e) => setStaffFullName(e.target.value)}
                  placeholder="Maria Santos"
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Staff Username *</label>
                <input
                  type="text"
                  required
                  value={staffUsername}
                  onChange={(e) => setStaffUsername(e.target.value)}
                  placeholder="staff_maria"
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-white font-mono"
                />
              </div>
              <div className="sm:col-span-2 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-slate-400">Staff Real Gmail (@gmail.com) *</label>
                  <button
                    type="button"
                    disabled={verifyingStaffGoogle}
                    onClick={handleVerifyStaffGoogle}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#70BEFF] hover:text-white disabled:opacity-50"
                  >
                    <MailCheck className="w-2.5 h-2.5" />
                    {verifyingStaffGoogle
                      ? 'Connecting Google...'
                      : staffGoogleProof
                      ? 'Switch Verified Google Gmail'
                      : 'Verify via Google Now (Optional)'}
                  </button>
                </div>
                <input
                  type="email"
                  required
                  value={staffEmail}
                  readOnly={Boolean(staffGoogleProof)}
                  onChange={(e) => setStaffEmail(e.target.value)}
                  placeholder="real.staffname@gmail.com"
                  className={`w-full bg-[#07090E] border rounded-lg px-3 py-2 text-white ${
                    staffGoogleProof ? 'border-emerald-500/45 text-emerald-200' : 'border-white/15'
                  }`}
                />
                {staffGoogleProof ? (
                  <p className="text-[11px] text-emerald-400">
                    Google verified: {staffGoogleProof.email} — account will activate immediately.
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-400">
                    Only real @gmail.com addresses accepted. Staff must verify this Gmail via Google Sign-In on first login.
                  </p>
                )}
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Password (min 8 chars) *</label>
                <div className="relative">
                  <input
                    type={showStaffPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={staffPassword}
                    onChange={(e) => setStaffPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3 pr-16 py-2 text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowStaffPassword((v) => !v)}
                    aria-label={showStaffPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                  >
                    {showStaffPassword ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    <span>{showStaffPassword ? 'Hide' : 'Show'}</span>
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Confirm Password *</label>
                <div className="relative">
                  <input
                    type={showStaffConfirmPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={staffConfirmPassword}
                    onChange={(e) => setStaffConfirmPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3 pr-16 py-2 text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowStaffConfirmPassword((v) => !v)}
                    aria-label={showStaffConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                  >
                    {showStaffConfirmPassword ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    <span>{showStaffConfirmPassword ? 'Hide' : 'Show'}</span>
                  </button>
                </div>
              </div>
            </div>
            {staffConfirmPassword.length > 0 && (
              <p
                className={`text-[11px] font-medium ${
                  staffPassword === staffConfirmPassword ? 'text-emerald-400' : 'text-red-400'
                }`}
              >
                {staffPassword === staffConfirmPassword
                  ? 'Passwords match'
                  : 'Passwords do not match — click the eye icon to check'}
              </p>
            )}
            <button
              type="submit"
              disabled={creatingStaff}
              className="px-5 py-2.5 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-500 disabled:opacity-50"
            >
              {creatingStaff ? 'Creating Staff Account...' : 'Create Staff Account'}
            </button>
          </form>

          {/* Existing Staff Accounts */}
          <div className="bg-[#0F131C] border border-white/10 rounded-xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white inline-flex items-center gap-2">
                <Users className="w-3 h-3 text-[#0088FF]" />
                Registered Staff Accounts ({staffMembers.length})
              </h3>
              {staffMembers.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={allStaffSelected}
                      onChange={() => {
                        if (allStaffSelected) {
                          setSelectedStaffIds([]);
                          setConfirmBulkDeleteStaff(false);
                        } else {
                          setSelectedStaffIds(
                            staffMembers
                              .map((m) => Number(m.id))
                              .filter((id) => Number.isFinite(id) && id > 0)
                          );
                        }
                      }}
                      className="rounded border-white/25 bg-[#07090E] text-[#0088FF]"
                    />
                    Select All
                  </label>
                  {selectedStaffIds.length > 0 && !confirmBulkDeleteStaff && (
                    <button
                      type="button"
                      onClick={() => setConfirmBulkDeleteStaff(true)}
                      className="px-2.5 py-1 rounded border border-red-500/40 bg-red-500/10 text-[11px] font-medium text-red-300 hover:bg-red-500/20 inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                      {allStaffSelected
                        ? `Delete All (${selectedStaffIds.length})`
                        : `Delete Selected (${selectedStaffIds.length})`}
                    </button>
                  )}
                  {confirmBulkDeleteStaff && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={deletingStaff}
                        onClick={handleBulkDeleteStaff}
                        className="px-2.5 py-1 rounded bg-red-600 text-white text-[11px] font-semibold hover:bg-red-500 disabled:opacity-50"
                      >
                        {deletingStaff ? 'Deleting...' : 'Confirm Delete'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmBulkDeleteStaff(false)}
                        className="px-2 py-1 rounded border border-white/15 text-[11px] text-slate-300 hover:bg-white/5"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
            {staffMembers.length === 0 ? (
              <p className="text-xs text-slate-400">
                No staff accounts created yet. Create one above so staff can sign in via /staff/login.
              </p>
            ) : (
              <div className="space-y-3">
                {staffMembers.map((m) => {
                  const sid = Number(m.id);
                  const checked = selectedStaffIds.includes(sid);
                  const confirmingSingle = confirmDeleteStaffId === sid;
                  return (
                    <div
                      key={String(m.id)}
                      className="bg-[#07090E] border border-white/10 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                    >
                      <label className="flex items-start gap-2.5 cursor-pointer min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedStaffIds((prev) =>
                              prev.includes(sid) ? prev.filter((item) => item !== sid) : [...prev, sid]
                            )
                          }
                          className="mt-0.5 rounded border-white/25 bg-[#0F131C] text-[#0088FF]"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-white">{String(m.full_name)}</span>
                            <span className="font-mono text-emerald-400">@{String(m.username)}</span>
                            <span
                              className={
                                m.status === 'active' ? 'text-emerald-400 uppercase' : 'text-red-400 uppercase'
                              }
                            >
                              [{String(m.status)}]
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-medium border ${
                                Number(m.gmail_connected)
                                  ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                                  : 'bg-amber-500/12 border-amber-500/35 text-amber-300'
                              }`}
                            >
                              {Number(m.gmail_connected) ? 'Gmail Connected' : 'Pending Gmail Link'}
                            </span>
                          </div>
                          <p className="text-slate-400 mt-0.5 truncate">{String(m.email)}</p>
                        </div>
                      </label>
                      <div className="flex flex-wrap items-center gap-2 self-end sm:self-center shrink-0">
                        <span className="px-2.5 py-1 rounded bg-[#0F131C] border border-white/10 text-[11px] text-slate-300">
                          Inventory · Sales · Payments
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateStaff(sid, {
                              status: m.status === 'active' ? 'suspended' : 'active',
                            })
                          }
                          className={`px-2.5 py-1.5 rounded border text-xs ${
                            m.status === 'active'
                              ? 'border-amber-500/40 text-amber-300 hover:bg-amber-500/10'
                              : 'border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10'
                          }`}
                        >
                          {m.status === 'active' ? 'Suspend' : 'Activate'}
                        </button>
                        {confirmingSingle ? (
                          <>
                            <button
                              type="button"
                              disabled={deletingStaff}
                              onClick={() => handleDeleteStaff(sid)}
                              className="px-2.5 py-1.5 rounded bg-red-600 text-white text-xs font-semibold hover:bg-red-500 disabled:opacity-50"
                            >
                              {deletingStaff ? 'Deleting...' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteStaffId(null)}
                              className="px-2.5 py-1.5 rounded border border-white/15 text-xs text-slate-300 hover:bg-white/5"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteStaffId(sid)}
                            aria-label="Delete staff account"
                            className="px-2.5 py-1.5 rounded border border-red-500/35 text-red-300 hover:bg-red-500/10 text-xs inline-flex items-center gap-1"
                          >
                            <Trash2 className="w-2.5 h-2.5" />
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-[#0F131C] border border-white/10 rounded-xl p-6 space-y-4">
            <h3 className="text-sm font-semibold text-white">Admin vs Staff Access Matrix</h3>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs text-slate-300">
              {data.permissionsMatrix.map((p) => (
                <li
                  key={`${p.role}-${p.permission}`}
                  className="flex items-start gap-2 bg-[#07090E] border border-white/10 rounded-lg p-3"
                >
                  <CheckCircle2 className="w-2.5 h-2.5 text-[#0088FF] shrink-0 mt-0.5" />
                  <div>
                    <p className="font-mono text-white text-[11px]">
                      {p.role} · {p.permission}
                    </p>
                    <p className="text-slate-400 mt-0.5">{p.description}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      <InvalidGmailModal
        open={invalidModal.open}
        title={invalidModal.title}
        message={invalidModal.message}
        attemptedEmail={invalidModal.attemptedEmail}
        onClose={() => setInvalidModal((prev) => ({ ...prev, open: false }))}
        connectingGoogle={verifyingStaffGoogle}
        onConnectGoogle={handleVerifyStaffGoogle}
      />
    </div>
  );
}

export function AdminSettingsModule() {
  const { user, logoutSession, navigate, refreshSettings, notify } = useApp();
  const {
    firebaseUser,
    isBootstrapAdmin,
    firestoreConnected,
    loginWithGoogle,
    loginWithGoogleRedirect,
    logoutGoogle,
    syncProductsToCloudCatalog,
    resetCloudStoreData,
    syncStaffAccountsToCloud,
    deleteStaffAccountsFromCloud,
    syncAdminAccountToCloud,
    deleteAdminAccountFromCloud,
    cloudStoreContact,
    syncStoreContactToCloud,
    cloudOperatorInquiries,
    updateCloudInquiryStatus,
  } = useFirebase();
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [paymongoMode, setPaymongoMode] = useState<'test' | 'live'>('test');
  const [shippingMode, setShippingMode] = useState<'free' | 'distance' | 'flat'>('free');
  const [baseShippingFeePeso, setBaseShippingFeePeso] = useState('0');
  const [shippingFeePeso, setShippingFeePeso] = useState('0');
  const [freeThresholdPeso, setFreeThresholdPeso] = useState('0');
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const [settingsPopupBlocked, setSettingsPopupBlocked] = useState(false);
  const [auditLogs, setAuditLogs] = useState<Record<string, unknown>[]>([]);
  const [selectedAuditIds, setSelectedAuditIds] = useState<number[]>([]);
  const [confirmDeleteAuditId, setConfirmDeleteAuditId] = useState<number | null>(null);
  const [confirmAuditBulkMode, setConfirmAuditBulkMode] = useState<'selected' | 'all' | null>(null);
  const [deletingAuditLogs, setDeletingAuditLogs] = useState(false);
  const [sqlInquiries, setSqlInquiries] = useState<Record<string, unknown>[]>([]);
  const [staffMembers, setStaffMembers] = useState<Record<string, unknown>[]>([]);
  const [selectedStaffIds, setSelectedStaffIds] = useState<number[]>([]);
  const [confirmDeleteStaffId, setConfirmDeleteStaffId] = useState<number | null>(null);
  const [confirmBulkDeleteStaff, setConfirmBulkDeleteStaff] = useState(false);
  const [deletingStaff, setDeletingStaff] = useState(false);
  const [showAdminDeleteBox, setShowAdminDeleteBox] = useState(false);
  const [adminDeletePassword, setAdminDeletePassword] = useState('');
  const [showAdminDeletePw, setShowAdminDeletePw] = useState(false);
  const [adminDeleteConfirmText, setAdminDeleteConfirmText] = useState('');
  const [deletingAdminAccount, setDeletingAdminAccount] = useState(false);
  const [syncingCloud, setSyncingCloud] = useState(false);
  const [showAdminPasswordBox, setShowAdminPasswordBox] = useState(false);
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [showNewAdminPw, setShowNewAdminPw] = useState(false);
  const [updatingAdminPw, setUpdatingAdminPw] = useState(false);
  const [showFactoryResetBox, setShowFactoryResetBox] = useState(false);
  const [factoryResetText, setFactoryResetText] = useState('');
  const [factoryResetIncludeStaff, setFactoryResetIncludeStaff] = useState(true);
  const [factoryResetSettings, setFactoryResetSettings] = useState(true);
  const [factoryResetIncludeAdmin, setFactoryResetIncludeAdmin] = useState(false);
  const [runningFactoryReset, setRunningFactoryReset] = useState(false);

  const load = () => {
    apiFetch<{
      settings: Record<string, string>;
      auditLogs: Record<string, unknown>[];
      inquiries: Record<string, unknown>[];
      staffMembers?: Record<string, unknown>[];
    }>('/api/admin/settings')
      .then((res) => {
        const localVault = getAdminSettingsVault()?.settings;
        const pickVal = (...vals: Array<string | undefined | null>) => {
          for (const v of vals) {
            if (typeof v === 'string' && v.trim() !== '') return v.trim();
          }
          return '';
        };
        const mergedAdminSettings: Record<string, string> = {
          ...(localVault || {}),
          ...res.settings,
          store_name: pickVal(res.settings.store_name, cloudStoreContact?.storeName, localVault?.store_name) || 'DAVAO TECH BARGAIN',
          store_tagline: pickVal(res.settings.store_tagline, cloudStoreContact?.storeTagline, localVault?.store_tagline),
          store_email: pickVal(res.settings.store_email, cloudStoreContact?.storeEmail, localVault?.store_email),
          store_phone: pickVal(res.settings.store_phone, cloudStoreContact?.storePhone, localVault?.store_phone),
          store_address: pickVal(res.settings.store_address, cloudStoreContact?.storeAddress, localVault?.store_address),
          facebook_url: pickVal(res.settings.facebook_url, cloudStoreContact?.facebookUrl, localVault?.facebook_url),
          messenger_url: pickVal(res.settings.messenger_url, cloudStoreContact?.messengerUrl, localVault?.messenger_url),
          gcash_qr_url: pickVal(res.settings.gcash_qr_url, cloudStoreContact?.gcashQrUrl, localVault?.gcash_qr_url),
          bpi_qr_url: pickVal(res.settings.bpi_qr_url, cloudStoreContact?.bpiQrUrl, localVault?.bpi_qr_url),
        };
        const effectivePaymongoMode =
          mergedAdminSettings.paymongo_mode === 'live' ||
          (!res.settings.store_email && cloudStoreContact?.paymongoMode === 'live')
            ? 'live'
            : 'test';
        mergedAdminSettings.paymongo_mode = effectivePaymongoMode;
        const effectiveShippingMode =
          res.settings.shipping_mode === 'flat' || res.settings.shipping_mode === 'distance'
            ? res.settings.shipping_mode
            : !res.settings.store_email && cloudStoreContact?.shippingMode
            ? cloudStoreContact.shippingMode
            : res.settings.shipping_mode === 'free'
            ? 'free'
            : localVault?.shipping_mode === 'flat' || localVault?.shipping_mode === 'distance'
            ? localVault.shipping_mode
            : 'free';

        setSettings(mergedAdminSettings);
        setPaymongoMode(effectivePaymongoMode);
        setShippingMode(effectiveShippingMode);
        setBaseShippingFeePeso(
          String(Number(mergedAdminSettings.shipping_base_fee_centavos ?? cloudStoreContact?.shippingBaseFeeCentavos ?? '0') / 100)
        );
        setShippingFeePeso(
          String(Number(mergedAdminSettings.shipping_flat_fee_centavos ?? cloudStoreContact?.shippingFlatFeeCentavos ?? '0') / 100)
        );
        setFreeThresholdPeso(
          String(Number(mergedAdminSettings.free_shipping_threshold_centavos ?? cloudStoreContact?.freeShippingThresholdCentavos ?? '0') / 100)
        );
        setAuditLogs(res.auditLogs);
        const validAuditIds = new Set(res.auditLogs.map((l) => Number(l.id)));
        setSelectedAuditIds((prev) => prev.filter((id) => validAuditIds.has(id)));
        setSqlInquiries(res.inquiries);
        if (Array.isArray(res.staffMembers)) {
          setStaffMembers(res.staffMembers);
          const validIds = new Set(res.staffMembers.map((m) => Number(m.id)));
          setSelectedStaffIds((prev) => prev.filter((id) => validIds.has(id)));
          const upserted = upsertAdminStaffVault(res.staffMembers);
          if (isBootstrapAdmin && upserted.length > 0) {
            void syncStaffAccountsToCloud(upserted).catch(() => {});
          }
        }
      })
      .catch(() => {});
  };

  const inquiries = useMemo(() => {
    const byKey = new Map<string, Record<string, unknown>>();
    for (const i of sqlInquiries) {
      const k = `${String(i.email || '').toLowerCase()}::${String(i.subject || '')}::${String(i.message || '').slice(0, 40)}`;
      byKey.set(k, i);
    }
    for (const ci of cloudOperatorInquiries as CloudSupportInquiry[]) {
      const k = `${ci.authorEmail.toLowerCase()}::${ci.subject}::${ci.message.slice(0, 40)}`;
      const existing = byKey.get(k);
      if (existing) {
        byKey.set(k, {
          ...existing,
          cloud_id: ci.id,
          status: ci.status || existing.status,
        });
      } else {
        byKey.set(k, {
          id: 0,
          cloud_id: ci.id,
          name: ci.authorName,
          email: ci.authorEmail,
          inquiry_type: ci.inquiryType,
          subject: ci.subject,
          message: ci.message,
          status: ci.status,
          created_at: '',
        });
      }
    }
    return Array.from(byKey.values()).sort((a, b) =>
      String(b.created_at || '').localeCompare(String(a.created_at || ''))
    );
  }, [sqlInquiries, cloudOperatorInquiries]);

  useEffect(() => {
    load();
    const onSynced = () => load();
    window.addEventListener('dtb:staff-synced', onSynced);
    return () => window.removeEventListener('dtb:staff-synced', onSynced);
  }, []);

  useEffect(() => {
    if (!cloudStoreContact) return;
    setSettings((prev) => ({
      ...prev,
      store_name: prev.store_name || cloudStoreContact.storeName || 'DAVAO TECH BARGAIN',
      store_tagline: prev.store_tagline || cloudStoreContact.storeTagline || '',
      store_email: prev.store_email || cloudStoreContact.storeEmail || '',
      store_phone: prev.store_phone || cloudStoreContact.storePhone || '',
      store_address: prev.store_address || cloudStoreContact.storeAddress || '',
      facebook_url: prev.facebook_url || cloudStoreContact.facebookUrl || '',
      messenger_url: prev.messenger_url || cloudStoreContact.messengerUrl || '',
      gcash_account_name: prev.gcash_account_name || cloudStoreContact.gcashAccountName || '',
      gcash_account_number: prev.gcash_account_number || cloudStoreContact.gcashAccountNumber || '',
      gcash_qr_url: prev.gcash_qr_url || cloudStoreContact.gcashQrUrl || '',
      bpi_account_name: prev.bpi_account_name || cloudStoreContact.bpiAccountName || '',
      bpi_account_number: prev.bpi_account_number || cloudStoreContact.bpiAccountNumber || '',
      bpi_qr_url: prev.bpi_qr_url || cloudStoreContact.bpiQrUrl || '',
    }));
  }, [cloudStoreContact]);

  useLiveSync(['inquiries', 'settings'], load);

  const allStaffSelected =
    staffMembers.length > 0 &&
    staffMembers.every((m) => selectedStaffIds.includes(Number(m.id)));

  const handleDeleteSingleStaff = async (id: number) => {
    if (deletingStaff) return;
    setDeletingStaff(true);
    try {
      const target = staffMembers.find((m) => Number(m.id) === id);
      let deletedAccount: { id?: number; username: string | null; email: string } | undefined;
      try {
        const res = await apiFetch<{
          deletedAccount?: { id: number; username: string | null; email: string };
        }>(`/api/admin/staff-members/${id}`, { method: 'DELETE' });
        deletedAccount = res.deletedAccount;
      } catch {
        // Vercel cold-start fallback: remove from vault + Firestore Cloud DB
      }
      const removedAccounts = deletedAccount
        ? [deletedAccount]
        : target
        ? [{ username: String(target.username || ''), email: String(target.email || '') }]
        : [];
      const keys = markStaffDeletedInVault(removedAccounts);
      if (isBootstrapAdmin && keys.length > 0) {
        await deleteStaffAccountsFromCloud(keys);
      }
      setConfirmDeleteStaffId(null);
      notify('Staff account deleted.', 'success');
      window.dispatchEvent(new CustomEvent('dtb:staff-synced'));
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to delete staff account.', 'error');
    } finally {
      setDeletingStaff(false);
    }
  };

  const handleBulkDeleteStaff = async () => {
    if (deletingStaff || selectedStaffIds.length === 0) return;
    setDeletingStaff(true);
    try {
      const selectedRows = staffMembers
        .filter((m) => selectedStaffIds.includes(Number(m.id)))
        .map((m) => ({ username: String(m.username || ''), email: String(m.email || '') }));
      let msg = `Deleted ${selectedRows.length} staff account(s).`;
      let deletedAccounts: { username: string | null; email: string }[] = selectedRows;
      try {
        const res = await apiFetch<{
          message: string;
          deletedAccounts?: { id: number; username: string | null; email: string }[];
        }>('/api/admin/staff-members/delete', {
          method: 'POST',
          body: JSON.stringify({
            ids: selectedStaffIds,
            deleteAll: allStaffSelected,
          }),
        });
        if (res.message) msg = res.message;
        if (res.deletedAccounts) deletedAccounts = res.deletedAccounts;
      } catch {
        // Vercel cold-start fallback: remove from vault + Firestore Cloud DB
      }
      const keys = markStaffDeletedInVault(deletedAccounts);
      if (isBootstrapAdmin && keys.length > 0) {
        await deleteStaffAccountsFromCloud(keys);
      }
      setSelectedStaffIds([]);
      setConfirmBulkDeleteStaff(false);
      notify(msg, 'success');
      window.dispatchEvent(new CustomEvent('dtb:staff-synced'));
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to delete selected staff accounts.', 'error');
    } finally {
      setDeletingStaff(false);
    }
  };

  const handleDeleteAdminAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (deletingAdminAccount) return;
    setDeletingAdminAccount(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/admin/account', {
        method: 'DELETE',
        body: JSON.stringify({
          password: adminDeletePassword,
          confirmText: adminDeleteConfirmText,
        }),
      });
      if (isBootstrapAdmin) {
        await deleteAdminAccountFromCloud().catch(() => false);
      }
      clearAdminVault();
      logoutSession();
      notify(res.message, 'success');
      navigate('/admin/login');
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to delete Admin account.', 'error');
    } finally {
      setDeletingAdminAccount(false);
    }
  };

  const handleUpdateAdminPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (updatingAdminPw) return;
    if (newAdminPassword.length < 8) {
      notify('Password must be at least 8 characters long.', 'error');
      return;
    }
    setUpdatingAdminPw(true);
    try {
      const res = await apiFetch<{ message: string; adminSnapshot?: string; user?: any }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ newPassword: newAdminPassword }),
      });
      if (res.adminSnapshot && res.user) {
        saveAdminSelfSnapshot(res.user, res.adminSnapshot);
        if (isBootstrapAdmin) {
          await syncAdminAccountToCloud({
            fullName: res.user.fullName,
            username: res.user.username,
            email: res.user.email,
            adminSnapshot: res.adminSnapshot,
          }).catch(() => false);
        }
      }
      notify(res.message || 'Admin password saved! You can now use this password on /admin/login.', 'success');
      setNewAdminPassword('');
      setShowAdminPasswordBox(false);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to update Admin password.', 'error');
    } finally {
      setUpdatingAdminPw(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingSettings) return;
    setSettingsError('');

    const fbCheck = normalizeWebUrlClient(settings.facebook_url || '');
    if (!fbCheck.valid) {
      const msg = 'Please enter a valid Facebook Page URL (example: https://facebook.com/yourpage).';
      setSettingsError(msg);
      notify(msg, 'error');
      return;
    }
    const msgCheck = normalizeWebUrlClient(settings.messenger_url || '');
    if (!msgCheck.valid) {
      const msg = 'Please enter a valid Messenger Link (example: https://m.me/yourpage).';
      setSettingsError(msg);
      notify(msg, 'error');
      return;
    }

    let normalizedAddress = (settings.store_address || '').trim();
    if (
      /^(www\.)?(google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps|share\.google|g\.page|waze\.com)/i.test(
        normalizedAddress
      )
    ) {
      const mapCheck = normalizeWebUrlClient(normalizedAddress);
      if (mapCheck.valid) {
        normalizedAddress = mapCheck.value;
      }
    }

    setSavingSettings(true);
    try {
      const payload: Record<string, string> = {
        store_name: (settings.store_name || 'DAVAO TECH BARGAIN').trim() || 'DAVAO TECH BARGAIN',
        store_tagline: (settings.store_tagline || '').trim(),
        store_email: (settings.store_email || '').trim(),
        store_phone: (settings.store_phone || '').trim(),
        store_address: normalizedAddress,
        facebook_url: fbCheck.value,
        messenger_url: msgCheck.value,
        paymongo_mode: paymongoMode,
        shipping_mode: shippingMode,
        shipping_base_fee_centavos: String(
          shippingMode === 'free' ? 0 : Math.round(Math.max(0, Number(baseShippingFeePeso) || 0) * 100)
        ),
        shipping_flat_fee_centavos: String(
          shippingMode === 'free' ? 0 : Math.round(Math.max(0, Number(shippingFeePeso) || 0) * 100)
        ),
        free_shipping_threshold_centavos: String(
          shippingMode === 'free' ? 0 : Math.round(Math.max(0, Number(freeThresholdPeso) || 0) * 100)
        ),
        gcash_enabled: settings.gcash_enabled ?? '1',
        gcash_mode: settings.gcash_mode ?? 'direct_qr',
        gcash_account_name: settings.gcash_account_name ?? '',
        gcash_account_number: settings.gcash_account_number ?? '',
        gcash_qr_url: settings.gcash_qr_url ?? '',
        gcash_instructions: settings.gcash_instructions ?? '',
        bpi_enabled: settings.bpi_enabled ?? '1',
        bpi_account_name: settings.bpi_account_name ?? '',
        bpi_account_number: settings.bpi_account_number ?? '',
        bpi_qr_url: settings.bpi_qr_url ?? '',
        bpi_instructions: settings.bpi_instructions ?? '',
        cod_enabled: settings.cod_enabled ?? '1',
        cash_payment_enabled: settings.cash_payment_enabled ?? '1',
      };

      let res: { message?: string; settings?: Record<string, string> } = {};
      try {
        res = await apiFetch<{ message: string; settings?: Record<string, string> }>(
          '/api/admin/settings',
          {
            method: 'PUT',
            body: JSON.stringify(payload),
          }
        );
      } catch {
        // Vercel serverless cold-start fallback: persist via vault + Firestore Cloud DB
      }

      const finalSnapshot: Record<string, string> = {
        ...payload,
        ...(res.settings || {}),
        facebook_url: fbCheck.value,
        messenger_url: msgCheck.value,
        store_address: normalizedAddress,
      };
      setSettings((prev) => ({ ...prev, ...finalSnapshot }));
      saveAdminSettingsVault(finalSnapshot);
      markSettingsPendingCloudSync(true);

      let cloudSynced = false;
      let cloudErrMsg = '';
      if (isBootstrapAdmin) {
        try {
          cloudSynced = await syncStoreContactToCloud(finalSnapshot);
          if (cloudSynced) markSettingsPendingCloudSync(false);
        } catch (cloudErr: unknown) {
          cloudErrMsg = cloudErr instanceof Error ? cloudErr.message : 'Cloud Sync could not complete.';
        }
      }

      await refreshSettings();
      if (cloudSynced) {
        notify('Store Contact & Gateway Configuration saved and synced to all devices.', 'success');
      } else if (isBootstrapAdmin) {
        notify(`Saved locally, but Cloud Sync returned an error: ${cloudErrMsg}`, 'info');
      } else {
        notify(
          'Saved on this device only. Connect Cloud DB above to sync settings to Customer & Staff devices.',
          'info'
        );
      }
      load();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to save settings.';
      setSettingsError(msg);
      notify(msg, 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <div className="space-y-8">
      <h2 className="font-display text-2xl font-bold text-white">Store Settings, Inquiries & Audit Logs</h2>

      <form onSubmit={handleSave} className="bg-[#0F131C] border border-white/10 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">Store Contact & Gateway Configuration</h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Store Contact fields below appear as clickable, read-only links on the Customer Dashboard footer and Support page.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {isBootstrapAdmin ? (
              <span className="text-[11px] text-emerald-400 font-medium">
                Cloud DB Synced
              </span>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    setSettingsError('');
                    try {
                      const u = await loginWithGoogle();
                      setSettingsPopupBlocked(false);
                      if (isBootstrapAdmin || u.email === 'bacrangwendelivan@gmail.com' || u.email === 'ivanbacrang04@gmail.com') {
                        notify('Cloud DB connected. Saving settings now syncs Store Contact across all devices.', 'success');
                      } else {
                        notify('Signed in, but only the verified Store Admin Google account can sync Store Contact.', 'info');
                      }
                    } catch (err: unknown) {
                      if (err instanceof GooglePopupBlockedError) {
                        setSettingsPopupBlocked(true);
                        setSettingsError(err.message);
                      } else {
                        notify(
                          err instanceof Error ? err.message : 'Google sign-in cancelled.',
                          'error'
                        );
                      }
                    }
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-[#0088FF]/15 border border-[#0088FF]/35 text-[11px] font-semibold text-[#66B8FF] hover:bg-[#0088FF]/25"
                >
                  Connect Cloud DB
                </button>
                {settingsPopupBlocked && (
                  isGoogleAuthInEmbeddedFrame() ? (
                    <a
                      href={typeof window !== 'undefined' ? window.location.href : '/admin'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1.5 rounded-lg bg-[#0088FF] text-white text-[11px] font-semibold hover:bg-[#0077E0]"
                    >
                      Open in New Tab
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        void loginWithGoogleRedirect().catch((err: unknown) => {
                          setSettingsError(err instanceof Error ? err.message : 'Full-page sign-in failed.');
                        })
                      }
                      className="px-2.5 py-1.5 rounded-lg bg-[#0088FF] text-white text-[11px] font-semibold hover:bg-[#0077E0]"
                    >
                      Use Full-Page Sign-In
                    </button>
                  )
                )}
              </div>
            )}
            <span className="text-xs text-slate-400">
              PayMongo Secret Key: {settings.paymongo_secret_configured === '1' ? 'Configured in Server Env' : 'Not Configured (Sandbox Mode)'}
            </span>
          </div>
        </div>

        {settingsError && (
          <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/35 text-xs text-red-200">
            {settingsError}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">Store Name</label>
            <input
              type="text"
              value={settings.store_name || ''}
              onChange={(e) => setSettings({ ...settings, store_name: e.target.value })}
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Store Tagline</label>
            <input
              type="text"
              value={settings.store_tagline || ''}
              onChange={(e) => setSettings({ ...settings, store_tagline: e.target.value })}
              placeholder="e.g. Precision Systems & Gaming Hardware"
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Official Store Email</label>
            <input
              type="email"
              value={settings.store_email || ''}
              onChange={(e) => setSettings({ ...settings, store_email: e.target.value })}
              placeholder="Enter official store email"
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Official Phone Number</label>
            <input
              type="text"
              value={settings.store_phone || ''}
              onChange={(e) => setSettings({ ...settings, store_phone: e.target.value })}
              placeholder="Enter official phone number"
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-slate-400 mb-1">Store Physical Address or Google Maps Link</label>
            <input
              type="text"
              value={settings.store_address || ''}
              onChange={(e) => setSettings({ ...settings, store_address: e.target.value })}
              placeholder="Enter store address or Google Maps URL (https://maps.app.goo.gl/...)"
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Official Facebook Page URL</label>
            <input
              type="text"
              inputMode="url"
              value={settings.facebook_url || ''}
              onChange={(e) => setSettings({ ...settings, facebook_url: e.target.value })}
              placeholder="https://facebook.com/yourpage"
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Official Messenger Link</label>
            <input
              type="text"
              inputMode="url"
              value={settings.messenger_url || ''}
              onChange={(e) => setSettings({ ...settings, messenger_url: e.target.value })}
              placeholder="https://m.me/yourpage"
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">PayMongo Gateway Mode</label>
            <select
              value={paymongoMode}
              onChange={(e) => setPaymongoMode(e.target.value === 'live' ? 'live' : 'test')}
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            >
              <option value="test">Test / Sandbox Mode (Safe Testing)</option>
              <option value="live">Live Production Mode</option>
            </select>
            <p className="text-[11px] text-slate-500 mt-1">
              Controls PayMongo checkout mode when enabled alongside GCash, BPI & COD accounts.
            </p>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">
              Shipping Fee Calculation Mode
            </label>
            <select
              value={shippingMode}
              onChange={(e) => {
                const next =
                  e.target.value === 'flat'
                    ? 'flat'
                    : e.target.value === 'distance'
                    ? 'distance'
                    : 'free';
                setShippingMode(next);
                if (next === 'distance' && Number(baseShippingFeePeso) === 0) {
                  setBaseShippingFeePeso('45');
                }
                if (next === 'flat' && Number(shippingFeePeso) === 0) {
                  setShippingFeePeso('150');
                }
              }}
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            >
              <option value="free">No Shipping Fee (Direct Total — ₱0.00)</option>
              <option value="distance">Automatic Distance-Based (Shopee/TikTok Style from Davao City)</option>
              <option value="flat">Fixed Flat Rate Nationwide</option>
            </select>
            <p className="text-[11px] text-slate-500 mt-1">
              {shippingMode === 'free'
                ? 'Customer checkout totals equal exact product subtotal directly with ₱0.00 shipping fee.'
                : shippingMode === 'distance'
                ? 'Auto-computes courier fee based on buyer distance from Davao City Hub.'
                : 'Charges a fixed flat shipping fee for all Door-to-Door Delivery orders.'}
            </p>
          </div>
          {shippingMode === 'free' ? (
            <div className="bg-[#07090E] border border-emerald-500/25 rounded-lg p-3.5 text-xs text-slate-300 flex items-center justify-between">
              <div>
                <p className="font-semibold text-emerald-400">Direct Total Enabled (₱0.00 Shipping Fee)</p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  No shipping fee is added on customer Cart, Checkout, or Orders dashboard.
                </p>
              </div>
            </div>
          ) : (
            <>
              <div>
                <label className="block text-slate-400 mb-1">
                  {shippingMode === 'distance' ? 'Local Davao Base Fee (₱ PHP)' : 'Flat Delivery Fee (₱ PHP)'}
                </label>
                {shippingMode === 'distance' ? (
                  <input
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={baseShippingFeePeso}
                    onChange={(e) => setBaseShippingFeePeso(e.target.value)}
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white font-mono tabular-nums"
                  />
                ) : (
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={shippingFeePeso}
                    onChange={(e) => setShippingFeePeso(e.target.value)}
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white font-mono tabular-nums"
                  />
                )}
                <p className="text-[11px] text-slate-500 mt-1">
                  {shippingMode === 'distance'
                    ? 'Starting local rate in Davao City; scales automatically for Region, Mindanao, Visayas & Luzon.'
                    : 'Applied to all Door-to-Door Delivery orders (Store Pick Up is always ₱0.00).'}
                </p>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">
                  Free Shipping Min. Order (₱ PHP)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={freeThresholdPeso}
                  onChange={(e) => setFreeThresholdPeso(e.target.value)}
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white font-mono tabular-nums"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Orders at or above this amount get free delivery.
                </p>
              </div>
              {shippingMode === 'distance' && (
                <div className="bg-[#07090E] border border-white/10 rounded-lg p-3 space-y-1 text-[11px] text-slate-300">
                  <p className="font-semibold text-white">Auto Distance Tiers Preview (Base ₱{Number(baseShippingFeePeso) || 45})</p>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono text-slate-400">
                    <span>Davao City (~5–25 km):</span>
                    <span className="text-white text-right">₱{(Number(baseShippingFeePeso) || 45) + 5} – ₱{(Number(baseShippingFeePeso) || 45) + 35}</span>
                    <span>Davao Region (~30–160 km):</span>
                    <span className="text-white text-right">₱{(Number(baseShippingFeePeso) || 45) + 40} – ₱{(Number(baseShippingFeePeso) || 45) + 100}</span>
                    <span>Mindanao (~170–520 km):</span>
                    <span className="text-white text-right">₱{(Number(baseShippingFeePeso) || 45) + 80} – ₱{(Number(baseShippingFeePeso) || 45) + 140}</span>
                    <span>Visayas (Air/Sea):</span>
                    <span className="text-white text-right">₱{(Number(baseShippingFeePeso) || 45) + 140} – ₱{(Number(baseShippingFeePeso) || 45) + 155}</span>
                    <span>Metro Manila & Luzon:</span>
                    <span className="text-white text-right">₱{(Number(baseShippingFeePeso) || 45) + 195} – ₱{(Number(baseShippingFeePeso) || 45) + 225}</span>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={savingSettings}
            className="px-5 py-2.5 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] disabled:opacity-50"
          >
            {savingSettings ? 'Saving Settings...' : 'Save Store Contact & Settings'}
          </button>
          {!isBootstrapAdmin && (
            <span className="text-[11px] text-amber-300/90">
              Tip: Connect Google Cloud Sync above so changes also stay backed up across all browsers & Vercel deployments.
            </span>
          )}
        </div>
      </form>

      {/* Firebase Cloud & Catalog Mirror */}
      <div className="bg-[#0F131C] border border-white/10 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">Firebase Firestore & Google Auth</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Project: <span className="font-mono text-slate-200">{firebaseProjectInfo.projectId}</span> · Status:{' '}
              <span className={firestoreConnected === false ? 'text-amber-400' : 'text-emerald-400'}>
                {firestoreConnected === false ? 'Offline' : 'Connected (asia-east1)'}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {firebaseUser ? (
              <>
                <span className="text-xs text-slate-300 font-mono">
                  {firebaseUser.email} {isBootstrapAdmin ? '(Verified Admin)' : '(Standard)'}
                </span>
                {isBootstrapAdmin && (
                  <button
                    type="button"
                    disabled={syncingCloud}
                    onClick={async () => {
                      setSyncingCloud(true);
                      try {
                        const products = await apiFetch<Product[]>('/api/products');
                        const count = await syncProductsToCloudCatalog(products);
                        notify(`Synced ${count} catalog product(s) to Firestore.`, 'success');
                      } catch (err: unknown) {
                        notify(
                          err instanceof Error ? err.message : 'Unable to sync catalog to Firestore.',
                          'error'
                        );
                      } finally {
                        setSyncingCloud(false);
                      }
                    }}
                    className="px-3.5 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] disabled:opacity-50 inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-2.5 h-2.5" />
                    {syncingCloud ? 'Syncing...' : 'Sync Catalog to Firestore'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void logoutGoogle()}
                  className="px-3 py-2 rounded-lg border border-white/15 text-xs text-slate-300 hover:bg-white/5"
                >
                  Sign Out Google
                </button>
              </>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    setSettingsError('');
                    try {
                      await loginWithGoogle();
                      setSettingsPopupBlocked(false);
                      notify('Connected Google account to Firebase.', 'success');
                    } catch (err: unknown) {
                      if (err instanceof GooglePopupBlockedError) {
                        setSettingsPopupBlocked(true);
                        setSettingsError(err.message);
                      } else {
                        notify(err instanceof Error ? err.message : 'Google Sign-In cancelled.', 'error');
                      }
                    }
                  }}
                  className="px-4 py-2 rounded-lg border border-[#0088FF]/50 bg-[#0088FF]/10 text-xs font-semibold text-white hover:bg-[#0088FF]/20"
                >
                  Connect Store Admin Google Account
                </button>
                {settingsPopupBlocked && (
                  isGoogleAuthInEmbeddedFrame() ? (
                    <a
                      href={typeof window !== 'undefined' ? window.location.href : '/admin'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3.5 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0077E0]"
                    >
                      Open in New Tab
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        void loginWithGoogleRedirect().catch((err: unknown) => {
                          setSettingsError(err instanceof Error ? err.message : 'Full-page sign-in failed.');
                        })
                      }
                      className="px-3.5 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0077E0]"
                    >
                      Use Full-Page Sign-In
                    </button>
                  )
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Account & Staff Account Deletion */}
      <div className="bg-[#0F131C] border border-red-500/25 rounded-xl p-5 sm:p-6 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white inline-flex items-center gap-2">
              <AlertTriangle className="w-3 h-3 text-red-400" />
              Account & Staff Account Deletion
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              Delete individual or all Staff accounts, or permanently remove your own Store Admin account.
            </p>
          </div>
        </div>

        {/* Staff Account Deletion */}
        <div className="bg-[#07090E] border border-white/10 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="w-3 h-3 text-slate-300" />
              <span className="text-xs font-semibold text-white">
                Staff Accounts ({staffMembers.length})
              </span>
            </div>
            {staffMembers.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={allStaffSelected}
                    onChange={() => {
                      if (allStaffSelected) {
                        setSelectedStaffIds([]);
                        setConfirmBulkDeleteStaff(false);
                      } else {
                        setSelectedStaffIds(
                          staffMembers.map((m) => Number(m.id)).filter((id) => Number.isFinite(id) && id > 0)
                        );
                      }
                    }}
                    className="rounded border-white/25 bg-[#0F131C] text-[#0088FF]"
                  />
                  Select All
                </label>
                {selectedStaffIds.length > 0 && !confirmBulkDeleteStaff && (
                  <button
                    type="button"
                    onClick={() => setConfirmBulkDeleteStaff(true)}
                    className="px-2.5 py-1 rounded border border-red-500/40 bg-red-500/10 text-[11px] font-medium text-red-300 hover:bg-red-500/20 inline-flex items-center gap-1"
                  >
                    <Trash2 className="w-2.5 h-2.5" />
                    {allStaffSelected
                      ? `Delete All (${selectedStaffIds.length})`
                      : `Delete Selected (${selectedStaffIds.length})`}
                  </button>
                )}
                {confirmBulkDeleteStaff && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={deletingStaff}
                      onClick={handleBulkDeleteStaff}
                      className="px-2.5 py-1 rounded bg-red-600 text-white text-[11px] font-semibold hover:bg-red-500 disabled:opacity-50"
                    >
                      {deletingStaff ? 'Deleting...' : 'Confirm Delete'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmBulkDeleteStaff(false)}
                      className="px-2 py-1 rounded border border-white/15 text-[11px] text-slate-300 hover:bg-white/5"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {staffMembers.length === 0 ? (
            <p className="text-xs text-slate-400">
              No registered staff accounts to delete.
            </p>
          ) : (
            <div className="space-y-2">
              {staffMembers.map((m) => {
                const sid = Number(m.id);
                const checked = selectedStaffIds.includes(sid);
                const confirmingSingle = confirmDeleteStaffId === sid;
                return (
                  <div
                    key={sid}
                    className="border border-white/10 rounded-lg p-3 bg-[#0F131C]/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
                  >
                    <label className="flex items-start gap-2.5 cursor-pointer min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedStaffIds((prev) =>
                            prev.includes(sid) ? prev.filter((item) => item !== sid) : [...prev, sid]
                          )
                        }
                        className="mt-0.5 rounded border-white/25 bg-[#07090E] text-[#0088FF]"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-white truncate">
                            {String(m.full_name)}
                          </span>
                          <span className="font-mono text-emerald-400">
                            @{String(m.username)}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            ({String(m.role)})
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 truncate">{String(m.email)}</p>
                      </div>
                    </label>
                    <div className="flex items-center gap-1.5 self-end sm:self-center shrink-0">
                      {confirmingSingle ? (
                        <>
                          <button
                            type="button"
                            disabled={deletingStaff}
                            onClick={() => handleDeleteSingleStaff(sid)}
                            className="px-2.5 py-1 rounded bg-red-600 text-white text-[11px] font-semibold hover:bg-red-500 disabled:opacity-50"
                          >
                            {deletingStaff ? 'Deleting...' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteStaffId(null)}
                            className="px-2 py-1 rounded border border-white/15 text-[11px] text-slate-300 hover:bg-white/5"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteStaffId(sid)}
                          className="px-2.5 py-1 rounded border border-red-500/35 text-red-300 hover:bg-red-500/10 text-[11px] inline-flex items-center gap-1"
                        >
                          <Trash2 className="w-2.5 h-2.5" />
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Store Admin Password & Security */}
        <div className="bg-[#07090E] border border-white/12 rounded-xl p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
                <KeyRound className="w-3 h-3 text-[#0088FF]" />
                Store Admin Password & Security
              </div>
              <p className="text-[11px] text-slate-400">
                Set a permanent password so you can sign in via both Google Sign-In and Password anytime.
              </p>
            </div>
            {!showAdminPasswordBox && (
              <button
                type="button"
                onClick={() => setShowAdminPasswordBox(true)}
                className="px-3 py-1.5 rounded-lg border border-[#0088FF]/40 bg-[#0088FF]/10 text-xs font-semibold text-[#0088FF] hover:bg-[#0088FF]/20 inline-flex items-center gap-1.5 self-start sm:self-center shrink-0"
              >
                <KeyRound className="w-2.5 h-2.5" />
                Set / Change Admin Password
              </button>
            )}
          </div>

          {showAdminPasswordBox && (
            <form onSubmit={handleUpdateAdminPassword} className="border-t border-white/10 pt-3 space-y-3 text-xs">
              <div className="max-w-md space-y-1.5">
                <label className="block text-slate-300 font-medium">New Admin Password (min. 8 characters) *</label>
                <div className="relative">
                  <input
                    type={showNewAdminPw ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={newAdminPassword}
                    onChange={(e) => setNewAdminPassword(e.target.value)}
                    placeholder="Enter new strong password"
                    className="w-full bg-[#0F131C] border border-white/15 rounded-lg pl-3 pr-16 py-2 text-xs text-white focus:outline-none focus:border-[#0088FF]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewAdminPw((v) => !v)}
                    aria-label={showNewAdminPw ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                  >
                    {showNewAdminPw ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    <span>{showNewAdminPw ? 'Hide' : 'Show'}</span>
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={updatingAdminPw}
                  className="px-3.5 py-1.5 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] disabled:opacity-50"
                >
                  {updatingAdminPw ? 'Saving...' : 'Save New Password'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAdminPasswordBox(false);
                    setNewAdminPassword('');
                  }}
                  className="px-3 py-1.5 rounded-lg border border-white/15 text-slate-300 text-xs hover:bg-white/5"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Delete Own Admin Account */}
        <div className="bg-[#07090E] border border-red-500/30 rounded-xl p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-white">
                Delete My Store Admin Account
              </p>
              <p className="text-[11px] text-slate-400">
                Signed in as{' '}
                <span className="text-slate-200 font-medium">{user?.fullName}</span>{' '}
                <span className="font-mono text-[#0088FF]">
                  @{user?.username || 'admin'}
                </span>{' '}
                ({user?.email}). Removing this account lets you claim a new Super Admin on /admin/login.
              </p>
            </div>
            {!showAdminDeleteBox && (
              <button
                type="button"
                onClick={() => setShowAdminDeleteBox(true)}
                className="px-3.5 py-2 rounded-lg border border-red-500/45 bg-red-500/10 text-xs font-semibold text-red-300 hover:bg-red-500/20 inline-flex items-center gap-1.5 self-start sm:self-center shrink-0"
              >
                <Trash2 className="w-2.5 h-2.5" />
                Delete My Admin Account
              </button>
            )}
          </div>

          {showAdminDeleteBox && (
            <form
              onSubmit={handleDeleteAdminAccount}
              className="border-t border-red-500/20 pt-3 space-y-3 text-xs"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 mb-1">
                    Current Admin Password *
                  </label>
                  <div className="relative">
                    <input
                      type={showAdminDeletePw ? 'text' : 'password'}
                      required
                      value={adminDeletePassword}
                      onChange={(e) => setAdminDeletePassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full bg-[#0F131C] border border-white/15 rounded-lg pl-3 pr-16 py-2 text-xs text-white"
                    />
                    <button
                      type="button"
                      onClick={() => setShowAdminDeletePw((v) => !v)}
                      aria-label={showAdminDeletePw ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                    >
                      {showAdminDeletePw ? (
                        <EyeOff className="w-3 h-3" />
                      ) : (
                        <Eye className="w-3 h-3" />
                      )}
                      <span>{showAdminDeletePw ? 'Hide' : 'Show'}</span>
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-slate-300 mb-1">
                    Type <span className="font-mono text-red-300">DELETE</span> to confirm *
                  </label>
                  <input
                    type="text"
                    required
                    value={adminDeleteConfirmText}
                    onChange={(e) => setAdminDeleteConfirmText(e.target.value)}
                    placeholder="DELETE"
                    className="w-full bg-[#0F131C] border border-white/15 rounded-lg px-3 py-2 text-xs text-white font-mono uppercase"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={
                    deletingAdminAccount ||
                    adminDeleteConfirmText.trim().toUpperCase() !== 'DELETE' ||
                    !adminDeletePassword
                  }
                  className="px-4 py-2 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-500 disabled:opacity-50 inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-2.5 h-2.5" />
                  {deletingAdminAccount
                    ? 'Deleting Admin Account...'
                    : 'Permanently Delete Admin Account'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAdminDeleteBox(false);
                    setAdminDeletePassword('');
                    setAdminDeleteConfirmText('');
                  }}
                  className="px-3.5 py-2 rounded-lg border border-white/15 text-xs text-slate-300 hover:bg-white/5"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      {/* Customer Support Inquiries */}
      <div className="bg-[#0F131C] border border-white/10 rounded-xl p-6 space-y-3">
        <h3 className="text-sm font-semibold text-white">Customer Support Inquiries</h3>
        {inquiries.length === 0 ? (
          <p className="text-xs text-slate-400">No inquiries submitted yet.</p>
        ) : (
          inquiries.map((inq) => (
            <div key={String(inq.cloud_id || inq.id)} className="border-t border-white/8 pt-3 flex flex-wrap justify-between gap-3 text-xs">
              <div>
                <p className="font-semibold text-white">
                  [{String(inq.inquiry_type)}] {String(inq.subject)}
                </p>
                <p className="text-slate-400">
                  From {String(inq.name)} ({String(inq.email)}) · {String(inq.message)}
                </p>
              </div>
              <select
                value={String(inq.status)}
                onChange={async (e) => {
                  const nextStatus = e.target.value as 'Open' | 'In Progress' | 'Resolved';
                  const numericId = Number(inq.id || 0);
                  if (Number.isFinite(numericId) && numericId > 0) {
                    await apiFetch(`/api/admin/inquiries/${numericId}`, {
                      method: 'PUT',
                      body: JSON.stringify({ status: nextStatus }),
                    }).catch(() => {});
                  }
                  if (inq.cloud_id) {
                    await updateCloudInquiryStatus(String(inq.cloud_id), nextStatus).catch(
                      () => false
                    );
                  }
                  notify(`Inquiry status updated to ${nextStatus}.`, 'success');
                  load();
                }}
                className="bg-[#07090E] border border-white/15 rounded px-2.5 py-1 text-white self-start"
              >
                <option value="Open">Open</option>
                <option value="In Progress">In Progress</option>
                <option value="Resolved">Resolved</option>
              </select>
            </div>
          ))
        )}
      </div>

      {/* Security & Staff Audit Logs */}
      <div className="bg-[#0F131C] border border-white/10 rounded-xl p-4 sm:p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-white">
            Security & Staff Audit Logs ({auditLogs.length})
          </h3>
          {auditLogs.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={
                    auditLogs.slice(0, 25).length > 0 &&
                    auditLogs
                      .slice(0, 25)
                      .every((l) => selectedAuditIds.includes(Number(l.id)))
                  }
                  onChange={() => {
                    const visibleIds = auditLogs
                      .slice(0, 25)
                      .map((l) => Number(l.id))
                      .filter((id) => Number.isFinite(id) && id > 0);
                    const allChecked =
                      visibleIds.length > 0 &&
                      visibleIds.every((id) => selectedAuditIds.includes(id));
                    if (allChecked) {
                      setSelectedAuditIds([]);
                      setConfirmAuditBulkMode(null);
                    } else {
                      setSelectedAuditIds(visibleIds);
                    }
                  }}
                  className="rounded border-white/25 bg-[#07090E] text-[#0088FF]"
                />
                Select All
              </label>

              {selectedAuditIds.length > 0 && confirmAuditBulkMode !== 'selected' && (
                <button
                  type="button"
                  onClick={() => setConfirmAuditBulkMode('selected')}
                  className="px-2.5 py-1 rounded border border-red-500/40 bg-red-500/10 text-[11px] font-medium text-red-300 hover:bg-red-500/20 inline-flex items-center gap-1"
                >
                  <Trash2 className="w-2.5 h-2.5" />
                  Delete Selected ({selectedAuditIds.length})
                </button>
              )}

              {confirmAuditBulkMode !== 'all' && (
                <button
                  type="button"
                  onClick={() => setConfirmAuditBulkMode('all')}
                  className="px-2.5 py-1 rounded border border-red-500/35 bg-red-500/10 text-[11px] font-medium text-red-300 hover:bg-red-500/20 inline-flex items-center gap-1"
                >
                  <Trash2 className="w-2.5 h-2.5" />
                  Delete All Logs
                </button>
              )}

              {confirmAuditBulkMode && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={deletingAuditLogs}
                    onClick={async () => {
                      setDeletingAuditLogs(true);
                      try {
                        const clearAll = confirmAuditBulkMode === 'all';
                        await apiFetch('/api/admin/audit-logs/bulk-delete', {
                          method: 'POST',
                          body: JSON.stringify(clearAll ? { all: true } : { ids: selectedAuditIds }),
                        });
                        if (clearAll) {
                          setAuditLogs([]);
                          setSelectedAuditIds([]);
                          notify('All security & staff audit logs deleted.', 'success');
                        } else {
                          const removed = new Set(selectedAuditIds);
                          setAuditLogs((prev) => prev.filter((l) => !removed.has(Number(l.id))));
                          setSelectedAuditIds([]);
                          notify(`Deleted ${removed.size} audit log(s).`, 'success');
                        }
                        setConfirmAuditBulkMode(null);
                        load();
                      } catch (err: unknown) {
                        notify(
                          err instanceof Error ? err.message : 'Unable to delete audit logs.',
                          'error'
                        );
                      } finally {
                        setDeletingAuditLogs(false);
                      }
                    }}
                    className="px-2.5 py-1 rounded bg-red-600 text-white text-[11px] font-semibold hover:bg-red-500 disabled:opacity-50"
                  >
                    {deletingAuditLogs
                      ? 'Deleting...'
                      : confirmAuditBulkMode === 'all'
                      ? 'Confirm Delete All'
                      : 'Confirm Delete'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmAuditBulkMode(null)}
                    className="px-2 py-1 rounded border border-white/15 text-[11px] text-slate-300 hover:bg-white/5"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {auditLogs.length === 0 ? (
          <p className="text-xs text-slate-400">No security or staff audit logs yet.</p>
        ) : (
          <>
            <div className="xl:hidden grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {auditLogs.slice(0, 20).map((log, idx) => {
                const logId = Number(log.id);
                const checked = selectedAuditIds.includes(logId);
                const confirmingSingle = confirmDeleteAuditId === logId;
                return (
                  <div
                    key={`${String(log.id)}-${String(log.created_at || idx)}-${idx}`}
                    className="bg-[#07090E] border border-white/8 rounded-lg p-3 text-xs space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedAuditIds((prev) =>
                              prev.includes(logId)
                                ? prev.filter((item) => item !== logId)
                                : [...prev, logId]
                            )
                          }
                          className="rounded border-white/25 bg-[#0F131C] text-[#0088FF] shrink-0"
                        />
                        <span className="font-mono text-[#0088FF] font-medium truncate">
                          {String(log.action)}
                        </span>
                      </label>
                      <span className="font-mono text-[11px] text-slate-300 shrink-0">
                        {String(log.entity_type)} #{String(log.entity_id)}
                      </span>
                    </div>
                    <p className="text-slate-200 truncate">
                      {String(log.actor_email)} ({String(log.actor_role)})
                    </p>
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <p className="font-mono text-[11px] text-slate-400">
                        {new Date(String(log.created_at)).toLocaleString('en-PH')}
                      </p>
                      {confirmingSingle ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={deletingAuditLogs}
                            onClick={async () => {
                              setDeletingAuditLogs(true);
                              try {
                                await apiFetch(`/api/admin/audit-logs/${logId}`, {
                                  method: 'DELETE',
                                });
                                setAuditLogs((prev) => prev.filter((l) => Number(l.id) !== logId));
                                setSelectedAuditIds((prev) => prev.filter((id) => id !== logId));
                                setConfirmDeleteAuditId(null);
                                notify('Audit log deleted.', 'success');
                                load();
                              } catch (err: unknown) {
                                notify(
                                  err instanceof Error ? err.message : 'Unable to delete audit log.',
                                  'error'
                                );
                              } finally {
                                setDeletingAuditLogs(false);
                              }
                            }}
                            className="px-2 py-0.5 rounded bg-red-600 text-white text-[11px] font-semibold hover:bg-red-500 disabled:opacity-50"
                          >
                            {deletingAuditLogs ? 'Deleting...' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteAuditId(null)}
                            className="px-2 py-0.5 rounded border border-white/15 text-[11px] text-slate-300 hover:bg-white/5"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteAuditId(logId)}
                          className="px-2 py-0.5 rounded border border-red-500/35 text-red-300 hover:bg-red-500/10 text-[11px] inline-flex items-center gap-1 shrink-0"
                        >
                          <Trash2 className="w-2.5 h-2.5" />
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="hidden xl:block overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/10 text-slate-400">
                  <tr>
                    <th className="py-2 pr-2 w-7"></th>
                    <th className="py-2 pr-3">Time</th>
                    <th className="py-2 pr-3">Staff</th>
                    <th className="py-2 pr-3">Role</th>
                    <th className="py-2 pr-3">Action</th>
                    <th className="py-2 pr-3">Entity</th>
                    <th className="py-2 text-right">Delete</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/8">
                  {auditLogs.slice(0, 25).map((log, idx) => {
                    const logId = Number(log.id);
                    const checked = selectedAuditIds.includes(logId);
                    const confirmingSingle = confirmDeleteAuditId === logId;
                    return (
                      <tr key={`${String(log.id)}-${String(log.created_at || idx)}-${idx}`}>
                        <td className="py-2 pr-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedAuditIds((prev) =>
                                prev.includes(logId)
                                  ? prev.filter((item) => item !== logId)
                                  : [...prev, logId]
                              )
                            }
                            className="rounded border-white/25 bg-[#07090E] text-[#0088FF]"
                          />
                        </td>
                        <td className="py-2 pr-3 font-mono text-slate-400">
                          {new Date(String(log.created_at)).toLocaleString('en-PH')}
                        </td>
                        <td className="py-2 pr-3 text-slate-200">{String(log.actor_email)}</td>
                        <td className="py-2 pr-3 text-slate-300">{String(log.actor_role)}</td>
                        <td className="py-2 pr-3 font-mono text-[#0088FF]">{String(log.action)}</td>
                        <td className="py-2 pr-3 font-mono text-slate-300">
                          {String(log.entity_type)} #{String(log.entity_id)}
                        </td>
                        <td className="py-2 text-right">
                          {confirmingSingle ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={deletingAuditLogs}
                                onClick={async () => {
                                  setDeletingAuditLogs(true);
                                  try {
                                    await apiFetch(`/api/admin/audit-logs/${logId}`, {
                                      method: 'DELETE',
                                    });
                                    setAuditLogs((prev) =>
                                      prev.filter((l) => Number(l.id) !== logId)
                                    );
                                    setSelectedAuditIds((prev) =>
                                      prev.filter((id) => id !== logId)
                                    );
                                    setConfirmDeleteAuditId(null);
                                    notify('Audit log deleted.', 'success');
                                    load();
                                  } catch (err: unknown) {
                                    notify(
                                      err instanceof Error
                                        ? err.message
                                        : 'Unable to delete audit log.',
                                      'error'
                                    );
                                  } finally {
                                    setDeletingAuditLogs(false);
                                  }
                                }}
                                className="px-2 py-0.5 rounded bg-red-600 text-white text-[11px] font-semibold hover:bg-red-500 disabled:opacity-50"
                              >
                                {deletingAuditLogs ? 'Deleting...' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteAuditId(null)}
                                className="px-2 py-0.5 rounded border border-white/15 text-[11px] text-slate-300 hover:bg-white/5"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteAuditId(logId)}
                              className="px-2.5 py-1 rounded border border-red-500/35 text-red-300 hover:bg-red-500/10 text-[11px] inline-flex items-center gap-1"
                            >
                              <Trash2 className="w-2.5 h-2.5" />
                              Delete
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Reset System to Brand New */}
      <div className="bg-[#0F131C] border border-red-500/25 rounded-xl p-4 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <RotateCcw className="w-4 h-4 text-red-400" />
              Reset System to Brand New
            </h3>
            <p className="text-xs text-slate-400">
              Clears products, orders, payments, logs, and cached overrides (including connected Cloud DB records). Categories, brands, and all controls stay ready for fresh setup.
            </p>
          </div>
          {!showFactoryResetBox && (
            <button
              type="button"
              onClick={() => {
                setShowFactoryResetBox(true);
                setFactoryResetText('');
              }}
              className="px-3 py-1.5 rounded-lg border border-red-500/40 bg-red-500/10 text-xs font-medium text-red-300 hover:bg-red-500/20 inline-flex items-center gap-1.5"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              Start Fresh Reset
            </button>
          )}
        </div>

        {showFactoryResetBox && (
          <div className="rounded-lg border border-red-500/30 bg-[#07090E] p-4 space-y-3 text-xs">
            <div className="space-y-2 text-slate-300">
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={factoryResetIncludeStaff}
                  onChange={(e) => setFactoryResetIncludeStaff(e.target.checked)}
                  className="rounded border-white/25 bg-[#0F131C] text-red-500"
                />
                Clear all Staff accounts
              </label>
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={factoryResetSettings}
                  onChange={(e) => setFactoryResetSettings(e.target.checked)}
                  className="rounded border-white/25 bg-[#0F131C] text-red-500"
                />
                Reset contact info, social links, shipping fees, and GCash/BPI details to blank defaults
              </label>
              <label className="flex items-center gap-2 cursor-pointer select-none text-red-300">
                <input
                  type="checkbox"
                  checked={factoryResetIncludeAdmin}
                  onChange={(e) => setFactoryResetIncludeAdmin(e.target.checked)}
                  className="rounded border-red-400/40 bg-[#0F131C] text-red-500"
                />
                Also remove Admin account (returns system to first-run Admin setup screen)
              </label>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] text-slate-400">
                Type <span className="font-mono font-semibold text-red-300">RESET</span> to confirm wiping existing data:
              </label>
              <input
                type="text"
                value={factoryResetText}
                onChange={(e) => setFactoryResetText(e.target.value)}
                placeholder="RESET"
                className="w-full sm:w-56 bg-[#0F131C] border border-red-500/35 rounded-lg px-3 py-1.5 text-white font-mono text-xs focus:outline-none focus:border-red-400"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={runningFactoryReset || factoryResetText.trim().toUpperCase() !== 'RESET'}
                onClick={async () => {
                  setRunningFactoryReset(true);
                  try {
                    let cloudDeleted = 0;
                    if (firebaseUser?.emailVerified && isBootstrapAdmin) {
                      const cloudRes = await resetCloudStoreData({
                        includeStaff: factoryResetIncludeStaff,
                        resetSettings: factoryResetSettings,
                      });
                      cloudDeleted = cloudRes.deletedCount;
                      if (factoryResetIncludeAdmin) {
                        await deleteAdminAccountFromCloud(firebaseUser).catch(() => false);
                      }
                    }

                    await apiFetch('/api/admin/factory-reset', {
                      method: 'POST',
                      body: JSON.stringify({
                        confirmText: 'RESET',
                        includeStaff: factoryResetIncludeStaff,
                        includeAdmin: factoryResetIncludeAdmin,
                        resetSettings: factoryResetSettings,
                      }),
                    }).catch(() => null);

                    clearAllStoreVaults();
                    if (factoryResetIncludeStaff) {
                      try {
                        window.localStorage.removeItem('dtb_admin_staff_vault');
                        window.localStorage.removeItem('dtb_admin_staff_deleted');
                        window.localStorage.removeItem('dtb_admin_staff_pending_cloud_deletes');
                        window.localStorage.removeItem('dtb_staff_self_snapshots');
                      } catch {
                        // Ignore storage errors
                      }
                    }
                    if (factoryResetIncludeAdmin) {
                      try {
                        window.localStorage.removeItem('dtb_admin_vault');
                        window.localStorage.removeItem('dtb_admin_self_snapshots');
                      } catch {
                        // Ignore storage errors
                      }
                      logoutSession();
                      if (firebaseUser) {
                        await logoutGoogle().catch(() => {});
                      }
                      notify('System reset to brand new. Create your new Admin account to begin.', 'success');
                      navigate('/admin/login');
                      return;
                    }

                    setShowFactoryResetBox(false);
                    setFactoryResetText('');
                    refreshSettings();
                    load();
                    notify(
                      cloudDeleted > 0
                        ? `System reset complete (${cloudDeleted} Cloud DB record(s) cleared). Ready for fresh setup.`
                        : 'System data cleared. Ready for fresh setup.',
                      'success'
                    );
                  } catch (err: unknown) {
                    notify(
                      err instanceof Error ? err.message : 'Unable to complete system reset.',
                      'error'
                    );
                  } finally {
                    setRunningFactoryReset(false);
                  }
                }}
                className="px-3.5 py-1.5 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-500 disabled:opacity-45"
              >
                {runningFactoryReset ? 'Resetting...' : 'Confirm Reset to Brand New'}
              </button>
              <button
                type="button"
                disabled={runningFactoryReset}
                onClick={() => {
                  setShowFactoryResetBox(false);
                  setFactoryResetText('');
                }}
                className="px-3 py-1.5 rounded-lg border border-white/15 text-xs text-slate-300 hover:bg-white/5"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
