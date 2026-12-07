import React, { useEffect, useState } from 'react';
import {
  BellRing,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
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
import { useFirebase } from '../../context/FirebaseContext.tsx';
import { firebaseProjectInfo } from '../../lib/firebase.ts';
import {
  apiFetch,
  exportReportToExcel,
  exportReportToPDF,
  formatPHP,
} from '../../lib/api.ts';
import type { Product } from '../../shared/types.ts';

export function AdminPaymentsModule({ canVerify, canRefund }: { canVerify: boolean; canRefund: boolean }) {
  const { notify } = useApp();
  const [data, setData] = useState<{
    transactions: Record<string, unknown>[];
    refunds: Record<string, unknown>[];
    methodBreakdown: { payment_method: string; tx_count: number; paid_centavos: number }[];
    paymongoConfigured: boolean;
  } | null>(null);
  const [selectedTx, setSelectedTx] = useState<Record<string, unknown> | null>(null);
  const [refundTarget, setRefundTarget] = useState<Record<string, unknown> | null>(null);
  const [refundReason, setRefundReason] = useState('');
  const [refundAmountPeso, setRefundAmountPeso] = useState('');
  const [verifyingId, setVerifyingId] = useState<number | null>(null);

  const load = () => {
    apiFetch<typeof data>('/api/admin/payments').then(setData).catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useLiveSync(['payments', 'orders'], load);

  if (!data) return <div className="text-sm text-slate-400">Loading PayMongo payment ledger...</div>;

  const totalReceived = data.transactions
    .filter((t) => t.status === 'Paid')
    .reduce((s, t) => s + Number(t.amount_centavos), 0);
  const pendingCount = data.transactions.filter((t) => t.status === 'Pending').length;
  const paidCount = data.transactions.filter((t) => t.status === 'Paid').length;
  const failedCount = data.transactions.filter((t) => t.status === 'Failed').length;
  const refundedCount = data.transactions.filter(
    (t) => t.status === 'Refunded' || t.status === 'Partially Refunded'
  ).length;

  const handleVerify = async (pid: number) => {
    setVerifyingId(pid);
    try {
      const res = await apiFetch<{ message: string }>(`/api/admin/payments/${pid}/verify`, {
        method: 'POST',
      });
      notify(res.message, 'info');
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Verification failed.', 'error');
    } finally {
      setVerifyingId(null);
    }
  };

  const handleRefundSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundTarget) return;
    try {
      const res = await apiFetch<{ message: string; refundRef: string }>(
        `/api/admin/payments/${String(refundTarget.id)}/refund`,
        {
          method: 'POST',
          body: JSON.stringify({
            reason: refundReason,
            amountPeso: refundAmountPeso ? Number(refundAmountPeso) : undefined,
          }),
        }
      );
      notify(`${res.message} (${res.refundRef})`, 'success');
      setRefundTarget(null);
      setRefundReason('');
      setRefundAmountPeso('');
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Refund failed.', 'error');
    }
  };

  const exportRows = data.transactions.map((t) => ({
    Transaction_ID: t.transaction_ref,
    Order_No: t.order_number,
    Customer: t.customer_name,
    Method: t.payment_method,
    Amount_PHP: (Number(t.amount_centavos) / 100).toFixed(2),
    Status: t.status,
    Mode: Number(t.is_simulated) === 1 ? 'Simulated' : 'PayMongo Live',
    Date: t.created_at,
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-white">
            PayMongo Payment Management
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Gateway Status: {data.paymongoConfigured ? 'PayMongo Secret Key Active' : 'Sandbox Mode (Awaiting Live/Test Key)'}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => exportReportToExcel('PayMongo_Transactions', exportRows, 'csv')}
            className="px-3.5 py-2 rounded-lg border border-white/15 text-xs font-medium text-slate-200 hover:bg-white/5 inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            onClick={() => exportReportToPDF('PayMongo Transactions Ledger', exportRows)}
            className="px-3.5 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            Export PDF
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

      {/* Transactions Table */}
      <div className="bg-[#0F131C] border border-white/10 rounded-xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 text-slate-400">
            <tr>
              <th className="py-3 px-4">Transaction ID</th>
              <th className="py-3 px-4">Order ID</th>
              <th className="py-3 px-4">Customer</th>
              <th className="py-3 px-4">Method</th>
              <th className="py-3 px-4 text-right">Amount</th>
              <th className="py-3 px-4">Date</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/8">
            {data.transactions.map((t) => (
              <tr key={String(t.id)} className="hover:bg-white/[0.02]">
                <td className="py-3 px-4 font-mono text-white">
                  {String(t.transaction_ref)}
                  {Number(t.is_simulated) === 1 && (
                    <span className="ml-1.5 text-[11px] text-amber-400">(Simulated)</span>
                  )}
                </td>
                <td className="py-3 px-4 font-mono text-slate-300">{String(t.order_number)}</td>
                <td className="py-3 px-4 text-slate-200">{String(t.customer_name)}</td>
                <td className="py-3 px-4 text-slate-300">{String(t.payment_method)}</td>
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
                  {canVerify && (
                    <button
                      onClick={() => handleVerify(Number(t.id))}
                      disabled={verifyingId === Number(t.id)}
                      className="text-slate-200 hover:text-white inline-flex items-center gap-1"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Verify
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
                      <RotateCcw className="w-3 h-3" />
                      Refund
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Transaction Details Modal */}
      {selectedTx && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75">
          <div className="w-full max-w-md bg-[#0F131C] border border-white/15 rounded-xl p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-white">
              Transaction {String(selectedTx.transaction_ref)}
            </h3>
            <div className="space-y-2 text-xs text-slate-300">
              <p>Order Number: <span className="font-mono text-white">{String(selectedTx.order_number)}</span></p>
              <p>Session ID: <span className="font-mono text-white">{String(selectedTx.checkout_session_id || 'N/A')}</span></p>
              <p>Payment Intent: <span className="font-mono text-white">{String(selectedTx.payment_intent_id || 'N/A')}</span></p>
              <p>Amount: <span className="font-mono text-white">{formatPHP(Number(selectedTx.amount_centavos))}</span></p>
              <p>Status: <span className="text-white">{String(selectedTx.status)}</span></p>
              <p>Mode: <span className="text-white">{Number(selectedTx.is_simulated) === 1 ? 'Simulated Sandbox' : 'PayMongo API'}</span></p>
            </div>
            <div className="flex justify-end gap-2 pt-2">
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
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75">
          <form
            onSubmit={handleRefundSubmit}
            className="w-full max-w-md bg-[#0F131C] border border-white/15 rounded-xl p-6 space-y-4"
          >
            <h3 className="font-display text-lg font-bold text-white">
              Process PayMongo Refund
            </h3>
            <p className="text-xs text-slate-400">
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
            <div className="flex justify-end gap-2">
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
  const [customers, setCustomers] = useState<Record<string, unknown>[]>([]);
  const [q, setQ] = useState('');
  const [history, setHistory] = useState<{
    customer: Record<string, unknown>;
    orders: Record<string, unknown>[];
    payments: Record<string, unknown>[];
  } | null>(null);

  const load = () => {
    apiFetch<Record<string, unknown>[]>('/api/admin/customers').then(setCustomers).catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useLiveSync(['orders', 'payments'], load);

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
          className="bg-[#0F131C] border border-white/15 rounded-lg px-3.5 py-2 text-sm text-white w-72"
        />
      </div>

      <div className="bg-[#0F131C] border border-white/10 rounded-xl overflow-x-auto">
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
              <tr key={String(c.id)}>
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
                    onClick={() =>
                      apiFetch<typeof history>(`/api/admin/customers/${String(c.id)}/history`).then(
                        setHistory
                      )
                    }
                    className="text-[#0088FF] hover:underline"
                  >
                    History
                  </button>
                  <button
                    onClick={async () => {
                      const next = c.status === 'active' ? 'suspended' : 'active';
                      await apiFetch(`/api/admin/customers/${String(c.id)}/status`, {
                        method: 'PUT',
                        body: JSON.stringify({ status: next }),
                      });
                      notify(`Customer account ${next}.`, 'info');
                      load();
                    }}
                    className="text-slate-300 hover:text-white"
                  >
                    {c.status === 'active' ? 'Suspend' : 'Activate'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {history && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75">
          <div className="w-full max-w-2xl bg-[#0F131C] border border-white/15 rounded-xl p-6 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex justify-between items-center">
              <h3 className="font-display text-lg font-bold text-white">
                {String(history.customer.full_name)} — Purchase History
              </h3>
              <button onClick={() => setHistory(null)} className="text-xs text-slate-400 hover:text-white">
                Close
              </button>
            </div>
            <p className="text-xs text-slate-400">
              {String(history.customer.email)} · {history.orders.length} Orders ·{' '}
              {history.payments.length} Payments
            </p>
            <div className="space-y-2">
              {history.orders.map((o) => (
                <div
                  key={String(o.id)}
                  className="p-3 rounded-lg bg-[#07090E] border border-white/10 flex justify-between text-xs"
                >
                  <span className="font-mono text-white">{String(o.order_number)}</span>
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
  const [reportType, setReportType] = useState('daily');
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);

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
      .then((res) => setRows(res.rows))
      .catch(() => setRows([]));
  };

  useEffect(() => {
    loadReport();
  }, [reportType]);

  useLiveSync(['orders', 'payments', 'inventory', 'products'], loadReport);

  const activeLabel = reportTypes.find((r) => r.id === reportType)?.label || reportType;
  const cols = rows.length > 0 ? Object.keys(rows[0]) : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="font-display text-2xl font-bold text-white">Reports & Analytics Export</h2>
        <div className="flex gap-2">
          <button
            onClick={() => exportReportToExcel(activeLabel, rows, 'csv')}
            className="px-3.5 py-2 rounded-lg border border-white/15 text-xs font-medium text-slate-200 hover:bg-white/5 inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            onClick={() => exportReportToExcel(activeLabel, rows, 'xlsx')}
            className="px-3.5 py-2 rounded-lg border border-white/15 text-xs font-medium text-slate-200 hover:bg-white/5 inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            Export Excel (.xlsx)
          </button>
          <button
            onClick={() => exportReportToPDF(`${activeLabel} Report`, rows)}
            className="px-3.5 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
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

      <div className="bg-[#0F131C] border border-white/10 rounded-xl overflow-x-auto">
        {rows.length === 0 ? (
          <p className="p-8 text-center text-sm text-slate-400">
            No records available for {activeLabel}.
          </p>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/10 text-slate-400">
              <tr>
                {cols.map((c) => (
                  <th key={c} className="py-3 px-4">
                    {c.replace(/_/g, ' ')}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/8">
              {rows.map((row, idx) => (
                <tr key={idx}>
                  {cols.map((c) => (
                    <td key={c} className="py-3 px-4 font-mono tabular-nums text-slate-200">
                      {String(row[c] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function AdminStaffModule() {
  const { notify, refreshMe, navigate } = useApp();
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

  const load = () => {
    apiFetch<typeof data>('/api/admin/staff')
      .then((res) => {
        setData(res);
        const first = res.staff[0];
        if (first) {
          setAdminName(String(first.full_name || ''));
          setAdminUsername(String(first.username || ''));
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  const primaryAdmin = data.staff[0];
  const staffMembers = data.staffMembers || [];

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (staffPassword !== staffConfirmPassword) {
      notify('Passwords do not match.', 'error');
      return;
    }
    setCreatingStaff(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/admin/staff-members', {
        method: 'POST',
        body: JSON.stringify({
          fullName: staffFullName,
          username: staffUsername,
          email: staffEmail,
          password: staffPassword,
        }),
      });
      notify(res.message, 'success');
      setStaffFullName('');
      setStaffUsername('');
      setStaffEmail('');
      setStaffPassword('');
      setStaffConfirmPassword('');
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to create staff account.', 'error');
    } finally {
      setCreatingStaff(false);
    }
  };

  const handleUpdateStaff = async (
    id: number,
    payload: { role?: string; status?: 'active' | 'suspended'; newPassword?: string }
  ) => {
    try {
      await apiFetch(`/api/admin/staff-members/${id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      notify('Staff account updated.', 'success');
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Failed to update staff account.', 'error');
    }
  };

  const handleDeleteStaff = async (id: number) => {
    try {
      await apiFetch(`/api/admin/staff-members/${id}`, { method: 'DELETE' });
      notify('Staff account removed.', 'success');
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Failed to remove staff account.', 'error');
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-white">Store Admin & Staff Accounts</h2>
          <p className="text-xs text-slate-400 mt-1">
            Only 1 Super Admin account controls everything. Staff accounts get direct access to Inventory, Sales & Orders, and Payments via /staff/login.
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate('/staff/login')}
          className="px-3.5 py-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
        >
          Open Staff Login Portal (/staff/login)
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-[#0F131C] border border-white/10 rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-semibold text-white inline-flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#0088FF]" />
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
                await apiFetch('/api/auth/profile', {
                  method: 'PUT',
                  body: JSON.stringify({ fullName: adminName, username: adminUsername }),
                });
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
                <UserPlus className="w-4 h-4 text-emerald-400" />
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
              <div className="sm:col-span-2">
                <label className="block text-slate-400 mb-1">Staff Gmail / Email *</label>
                <input
                  type="email"
                  required
                  value={staffEmail}
                  onChange={(e) => setStaffEmail(e.target.value)}
                  placeholder="maria.staff@gmail.com"
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-white"
                />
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
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3 pr-9 py-2 text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowStaffPassword((v) => !v)}
                    aria-label={showStaffPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  >
                    {showStaffPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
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
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3 pr-9 py-2 text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowStaffConfirmPassword((v) => !v)}
                    aria-label={showStaffConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  >
                    {showStaffConfirmPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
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
            <h3 className="text-sm font-semibold text-white inline-flex items-center gap-2">
              <Users className="w-4 h-4 text-[#0088FF]" />
              Registered Staff Accounts ({staffMembers.length})
            </h3>
            {staffMembers.length === 0 ? (
              <p className="text-xs text-slate-400">
                No staff accounts created yet. Create one above so staff can sign in via /staff/login.
              </p>
            ) : (
              <div className="space-y-3">
                {staffMembers.map((m) => (
                  <div
                    key={String(m.id)}
                    className="bg-[#07090E] border border-white/10 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-white">{String(m.full_name)}</span>
                        <span className="font-mono text-emerald-400">@{String(m.username)}</span>
                        <span
                          className={
                            m.status === 'active' ? 'text-emerald-400 uppercase' : 'text-red-400 uppercase'
                          }
                        >
                          [{String(m.status)}]
                        </span>
                      </div>
                      <p className="text-slate-400 mt-0.5">{String(m.email)}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-1 rounded bg-[#0F131C] border border-white/10 text-[11px] text-slate-300">
                        Inventory · Sales · Payments
                      </span>
                      <button
                        onClick={() =>
                          handleUpdateStaff(Number(m.id), {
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
                      <button
                        onClick={() => handleDeleteStaff(Number(m.id))}
                        aria-label="Remove staff account"
                        className="p-1.5 rounded border border-red-500/30 text-red-400 hover:bg-red-500/10"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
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
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#0088FF] shrink-0 mt-0.5" />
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
    </div>
  );
}

export function AdminSettingsModule() {
  const { refreshSettings, notify } = useApp();
  const {
    firebaseUser,
    isBootstrapAdmin,
    firestoreConnected,
    loginWithGoogle,
    logoutGoogle,
    syncProductsToCloudCatalog,
  } = useFirebase();
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [shippingMode, setShippingMode] = useState<'free' | 'distance' | 'flat'>('free');
  const [baseShippingFeePeso, setBaseShippingFeePeso] = useState('0');
  const [shippingFeePeso, setShippingFeePeso] = useState('0');
  const [freeThresholdPeso, setFreeThresholdPeso] = useState('0');
  const [auditLogs, setAuditLogs] = useState<Record<string, unknown>[]>([]);
  const [inquiries, setInquiries] = useState<Record<string, unknown>[]>([]);
  const [pushStats, setPushStats] = useState({ customer: 0, admin: 0, staff: 0, total: 0 });
  const [broadcast, setBroadcast] = useState({
    target: 'customer',
    title: '',
    message: '',
    url: '/shop',
  });
  const [broadcasting, setBroadcasting] = useState(false);
  const [syncingCloud, setSyncingCloud] = useState(false);

  const load = () => {
    apiFetch<{
      settings: Record<string, string>;
      auditLogs: Record<string, unknown>[];
      inquiries: Record<string, unknown>[];
      pushStats?: { customer: number; admin: number; staff: number; total: number };
    }>('/api/admin/settings')
      .then((res) => {
        setSettings(res.settings);
        setShippingMode(
          res.settings.shipping_mode === 'flat'
            ? 'flat'
            : res.settings.shipping_mode === 'distance'
            ? 'distance'
            : 'free'
        );
        setBaseShippingFeePeso(
          String(Number(res.settings.shipping_base_fee_centavos ?? '0') / 100)
        );
        setShippingFeePeso(
          String(Number(res.settings.shipping_flat_fee_centavos ?? '0') / 100)
        );
        setFreeThresholdPeso(
          String(Number(res.settings.free_shipping_threshold_centavos ?? '0') / 100)
        );
        setAuditLogs(res.auditLogs);
        setInquiries(res.inquiries);
        if (res.pushStats) setPushStats(res.pushStats);
      })
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useLiveSync(['inquiries', 'settings'], load);

  const handleBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    setBroadcasting(true);
    try {
      const res = await apiFetch<{ message: string; pushStats?: typeof pushStats }>(
        '/api/admin/push/broadcast',
        {
          method: 'POST',
          body: JSON.stringify(broadcast),
        }
      );
      if (res.pushStats) setPushStats(res.pushStats);
      setBroadcast({ target: broadcast.target, title: '', message: '', url: '/shop' });
      notify(res.message, 'success');
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to send push broadcast.', 'error');
    } finally {
      setBroadcasting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = {
        ...settings,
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
      };
      await apiFetch('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      await refreshSettings();
      notify('Store & shipping fee settings saved.', 'success');
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to save settings.', 'error');
    }
  };

  return (
    <div className="space-y-8">
      <h2 className="font-display text-2xl font-bold text-white">Store Settings, Inquiries & Audit Logs</h2>

      <form onSubmit={handleSave} className="bg-[#0F131C] border border-white/10 rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">Store & Gateway Configuration</h3>
          <span className="text-xs text-slate-400">
            PayMongo Secret Key: {settings.paymongo_secret_configured === '1' ? 'Configured in Server Env' : 'Not Configured (Sandbox Mode)'}
          </span>
        </div>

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
          <div>
            <label className="block text-slate-400 mb-1">Store Physical Address</label>
            <input
              type="text"
              value={settings.store_address || ''}
              onChange={(e) => setSettings({ ...settings, store_address: e.target.value })}
              placeholder="Enter official store address"
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Official Facebook Page URL</label>
            <input
              type="url"
              value={settings.facebook_url || ''}
              onChange={(e) => setSettings({ ...settings, facebook_url: e.target.value })}
              placeholder="https://facebook.com/..."
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Official Messenger Link</label>
            <input
              type="url"
              value={settings.messenger_url || ''}
              onChange={(e) => setSettings({ ...settings, messenger_url: e.target.value })}
              placeholder="https://m.me/..."
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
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

        <button type="submit" className="px-5 py-2.5 rounded-lg bg-[#0088FF] text-white text-xs font-semibold">
          Save Store Settings
        </button>
      </form>

      {/* Web Push Broadcast & Subscriber Stats */}
      <form onSubmit={handleBroadcast} className="bg-[#0F131C] border border-white/10 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BellRing className="w-4 h-4 text-[#0088FF]" />
            <h3 className="text-sm font-semibold text-white">Send Push Notification</h3>
          </div>
          <div className="flex flex-wrap gap-3 text-[11px] font-mono text-slate-400">
            <span>Customers: {pushStats.customer}</span>
            <span>Staff: {pushStats.staff}</span>
            <span>Admin: {pushStats.admin}</span>
            <span className="text-[#0088FF]">Total Subscribed: {pushStats.total}</span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">Target Audience</label>
            <select
              value={broadcast.target}
              onChange={(e) => setBroadcast({ ...broadcast, target: e.target.value })}
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            >
              <option value="customer">Customers Only</option>
              <option value="staff">Staff Only</option>
              <option value="all">All Subscribed Devices</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Notification Title</label>
            <input
              type="text"
              required
              maxLength={100}
              value={broadcast.title}
              onChange={(e) => setBroadcast({ ...broadcast, title: e.target.value })}
              placeholder="e.g. New Gaming Laptop Restock!"
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Target Page Path</label>
            <input
              type="text"
              maxLength={120}
              value={broadcast.url}
              onChange={(e) => setBroadcast({ ...broadcast, url: e.target.value })}
              placeholder="/shop"
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white font-mono"
            />
          </div>
        </div>

        <div className="text-xs">
          <label className="block text-slate-400 mb-1">Notification Message</label>
          <textarea
            rows={2}
            required
            maxLength={260}
            value={broadcast.message}
            onChange={(e) => setBroadcast({ ...broadcast, message: e.target.value })}
            placeholder="Write the push alert message to deliver to subscribed browsers and installed PWA apps..."
            className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
          />
        </div>

        <button
          type="submit"
          disabled={broadcasting}
          className="px-4 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] disabled:opacity-50 inline-flex items-center gap-1.5"
        >
          <Send className="w-3.5 h-3.5" />
          {broadcasting ? 'Sending...' : 'Send Push Notification'}
        </button>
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
                    <RefreshCw className="w-3.5 h-3.5" />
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
              <button
                type="button"
                onClick={async () => {
                  try {
                    await loginWithGoogle();
                    notify('Connected Google account to Firebase.', 'success');
                  } catch (err: unknown) {
                    notify(err instanceof Error ? err.message : 'Google Sign-In cancelled.', 'error');
                  }
                }}
                className="px-4 py-2 rounded-lg border border-[#0088FF]/50 bg-[#0088FF]/10 text-xs font-semibold text-white hover:bg-[#0088FF]/20"
              >
                Connect Store Admin Google Account
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Customer Support Inquiries */}
      <div className="bg-[#0F131C] border border-white/10 rounded-xl p-6 space-y-3">
        <h3 className="text-sm font-semibold text-white">Customer Support Inquiries</h3>
        {inquiries.length === 0 ? (
          <p className="text-xs text-slate-400">No inquiries submitted yet.</p>
        ) : (
          inquiries.map((inq) => (
            <div key={String(inq.id)} className="border-t border-white/8 pt-3 flex flex-wrap justify-between gap-3 text-xs">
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
                  await apiFetch(`/api/admin/inquiries/${String(inq.id)}`, {
                    method: 'PUT',
                    body: JSON.stringify({ status: e.target.value }),
                  });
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

      {/* Immutable Audit Logs */}
      <div className="bg-[#0F131C] border border-white/10 rounded-xl p-6 space-y-3">
        <h3 className="text-sm font-semibold text-white">Security & Staff Audit Logs</h3>
        <div className="overflow-x-auto max-h-72 overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/10 text-slate-400">
              <tr>
                <th className="py-2 pr-3">Time</th>
                <th className="py-2 pr-3">Staff</th>
                <th className="py-2 pr-3">Role</th>
                <th className="py-2 pr-3">Action</th>
                <th className="py-2 pr-3">Entity</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/8">
              {auditLogs.map((log) => (
                <tr key={String(log.id)}>
                  <td className="py-2 pr-3 font-mono text-slate-400">
                    {new Date(String(log.created_at)).toLocaleString('en-PH')}
                  </td>
                  <td className="py-2 pr-3 text-slate-200">{String(log.actor_email)}</td>
                  <td className="py-2 pr-3 text-slate-300">{String(log.actor_role)}</td>
                  <td className="py-2 pr-3 font-mono text-[#0088FF]">{String(log.action)}</td>
                  <td className="py-2 pr-3 font-mono text-slate-300">
                    {String(log.entity_type)} #{String(log.entity_id)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
