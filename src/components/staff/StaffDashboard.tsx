import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  ExternalLink,
  Lock,
  LogOut,
  Menu,
  MessageSquare,
  PackageCheck,
  RefreshCw,
  Search,
  ShoppingBag,
  Store,
  Truck,
  UserCheck,
  X,
} from 'lucide-react';
import { useApp, useLiveSync } from '../../context/AppContext.tsx';
import { apiFetch, formatPHP } from '../../lib/api.ts';
import { BrandLogoMark } from '../BrandMark.tsx';
import { PWAInstallButton, PushNotificationControl } from '../PWAControls.tsx';
import { StaffLoginPage } from './StaffLoginPage.tsx';
import type { OrderStatus } from '../../shared/types.ts';

type StaffTab = 'operations' | 'orders' | 'inventory' | 'payments' | 'inquiries';

const STAFF_ROLES = ['Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff'];

export function StaffDashboard() {
  const { user, authRestoring, logoutSession, navigate } = useApp();
  const [activeTab, setActiveTab] = useState<StaffTab>('operations');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');

  if (authRestoring) {
    return (
      <div className="min-h-screen bg-[#07090E] text-slate-300 flex items-center justify-center text-sm">
        Restoring Staff session...
      </div>
    );
  }

  if (!user || user.role === 'Customer') {
    return <StaffLoginPage />;
  }

  if (!STAFF_ROLES.includes(user.role)) {
    return (
      <div className="min-h-screen bg-[#07090E] text-[#F4F6FA] flex items-center justify-center px-4">
        <div className="max-w-md w-full bg-[#0F131C] border border-white/12 rounded-xl p-8 space-y-4 text-center">
          <Lock className="w-8 h-8 text-[#0088FF] mx-auto" />
          <h1 className="font-display text-xl font-bold text-white">Store Admin Session Active</h1>
          <p className="text-xs text-slate-400">
            This route is for Staff accounts. As <strong>{user.role}</strong>, you manage everything inside the Admin Console.
          </p>
          <div className="flex gap-3 pt-2">
            <button
              onClick={() => navigate('/admin')}
              className="flex-1 py-2.5 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB]"
            >
              Open Admin Console
            </button>
            <button
              onClick={() => {
                logoutSession();
                navigate('/staff/login');
              }}
              className="px-4 py-2.5 rounded-lg border border-white/15 text-xs text-slate-300 hover:bg-white/5"
            >
              Log Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  const canOrders = true;
  const canAdjustInventory = true;
  const canPayments = true;
  const canInquiries = true;

  const navItems: {
    id: StaffTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    visible: boolean;
  }[] = [
    { id: 'operations', label: 'Operations Queue', icon: ClipboardList, visible: true },
    { id: 'orders', label: 'Sales & Orders', icon: ShoppingBag, visible: canOrders },
    { id: 'inventory', label: 'Inventory & Stock Control', icon: PackageCheck, visible: true },
    { id: 'payments', label: 'Payments & Verification', icon: CreditCard, visible: canPayments },
    { id: 'inquiries', label: 'Customer Inquiries', icon: MessageSquare, visible: canInquiries },
  ];

  const allowedNav = navItems.filter((n) => n.visible);

  return (
    <div className="min-h-screen bg-[#07090E] text-[#F4F6FA] flex">
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/60 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Non-Scrollable Sticky Staff Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 h-dvh w-64 bg-[#0B0F17] border-r border-emerald-500/20 flex flex-col shrink-0 transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-14 px-5 border-b border-white/10 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <BrandLogoMark className="w-6 h-6" />
            <span className="font-display text-sm font-bold tracking-tight text-white">
              DTB STAFF PORTAL
            </span>
          </div>
          <button
            onClick={() => setSidebarOpen(false)}
            aria-label="Close staff menu"
            className="lg:hidden text-slate-400 hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-4 py-3 border-b border-white/10 bg-[#0E141F] shrink-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
            <UserCheck className="w-3.5 h-3.5 shrink-0" />
            <span>Staff Account</span>
          </div>
          <p className="text-xs text-white font-medium mt-0.5 truncate">{user.fullName}</p>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Direct access: Inventory, Sales & Payments
          </p>
        </div>

        <nav className="flex-1 px-3 py-3 flex flex-col justify-start gap-1 overflow-hidden">
          {allowedNav.map((item) => (
            <button
              key={item.id}
              onClick={() => {
                setActiveTab(item.id);
                setSidebarOpen(false);
              }}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === item.id
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-300 hover:bg-white/5 hover:text-white'
              }`}
            >
              <item.icon className="w-4 h-4 shrink-0" />
              {item.label}
            </button>
          ))}

          <div className="mt-4 p-3 rounded-lg bg-[#07090E] border border-white/8 text-[11px] text-slate-400 space-y-1">
            <p className="font-semibold text-slate-300 inline-flex items-center gap-1.5">
              <Lock className="w-3 h-3 text-amber-400" />
              Admin-Only Controls
            </p>
            <p className="leading-relaxed">
              Pricing, product deletion, refunds, reports export, store settings, and accounts are controlled only by Store Admin.
            </p>
          </div>
        </nav>

        <div className="p-3 border-t border-white/10 space-y-1.5 shrink-0 bg-[#0B0F17]">
          <button
            onClick={() => {
              setSidebarOpen(false);
              navigate('/');
            }}
            className="w-full px-3 py-2 rounded-lg border border-white/15 bg-[#12161E] text-xs font-medium text-slate-200 hover:text-white hover:border-emerald-400/50 hover:bg-white/5 inline-flex items-center justify-center gap-2"
          >
            <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
            View Storefront
          </button>
          <button
            onClick={() => {
              logoutSession();
              navigate('/staff/login');
            }}
            className="w-full px-3 py-2 rounded-lg border border-red-500/25 bg-red-500/5 text-xs font-medium text-red-300 hover:bg-red-500/15 inline-flex items-center justify-center gap-2"
          >
            <LogOut className="w-3.5 h-3.5" />
            Log Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 px-4 sm:px-8 border-b border-white/10 bg-[#0A0D14] flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setSidebarOpen(true)}
              aria-label="Open staff menu"
              className="lg:hidden p-2 rounded-lg text-slate-300 hover:bg-white/5"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-xs text-slate-400 whitespace-nowrap">
              Staff Workspace /{' '}
              <span className="text-white font-semibold capitalize">{activeTab}</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3">
            <div className="hidden md:block relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search queue..."
                className="bg-[#0F131C] border border-white/12 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white w-48 lg:w-52"
              />
            </div>

            <PushNotificationControl audience="staff" />
            <PWAInstallButton compact />

            <button
              onClick={() => navigate('/')}
              className="px-2.5 py-1.5 rounded-lg border border-white/15 bg-[#12161E] text-xs font-medium text-slate-200 hover:text-white hover:border-emerald-400/50 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
              <span className="hidden sm:inline">View Storefront</span>
            </button>
            <button
              onClick={() => {
                logoutSession();
                navigate('/staff/login');
              }}
              className="px-2.5 py-1.5 rounded-lg border border-red-500/30 bg-red-500/10 text-xs font-medium text-red-300 hover:bg-red-500/20 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Log Out</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-[1440px] w-full mx-auto">
          {activeTab === 'operations' && (
            <StaffOverviewModule
              role={user.role}
              onNavigateTab={setActiveTab}
            />
          )}
          {activeTab === 'orders' && canOrders && <StaffOrdersModule searchFilter={searchTerm} />}
          {activeTab === 'inventory' && (
            <StaffInventoryModule canAdjust={canAdjustInventory} searchFilter={searchTerm} />
          )}
          {activeTab === 'payments' && canPayments && <StaffPaymentsModule />}
          {activeTab === 'inquiries' && canInquiries && <StaffInquiriesModule />}
        </main>
      </div>
    </div>
  );
}

function StaffOverviewModule({
  role,
  onNavigateTab,
}: {
  role: string;
  onNavigateTab: (t: StaffTab) => void;
}) {
  const [data, setData] = useState<{
    queue: {
      pendingOrders: number;
      readyForPickupOrders: number;
      inTransitOrders: number;
      lowStockCount: number;
      pendingPayments: number;
      openInquiries: number;
    };
    activeOrders: Record<string, unknown>[];
    lowStockAlerts: Record<string, unknown>[];
  } | null>(null);

  const load = () => {
    apiFetch<NonNullable<typeof data>>('/api/staff/overview')
      .then(setData)
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useLiveSync(['products', 'inventory', 'orders', 'payments', 'inquiries'], load);

  if (!data) {
    return <p className="text-sm text-slate-400">Loading staff operations queue...</p>;
  }

  const cards = [
    { label: 'Orders to Prepare', value: data.queue.pendingOrders, tone: 'text-amber-300' },
    { label: 'Ready for Store Pick Up', value: data.queue.readyForPickupOrders, tone: 'text-emerald-400' },
    { label: 'Shipped / Out for Delivery', value: data.queue.inTransitOrders, tone: 'text-[#0088FF]' },
    { label: 'Low Stock Alerts', value: data.queue.lowStockCount, tone: 'text-red-400' },
    { label: 'Pending Payment Checks', value: data.queue.pendingPayments, tone: 'text-amber-300' },
    { label: 'Open Customer Inquiries', value: data.queue.openInquiries, tone: 'text-white' },
  ];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">Staff Operations Queue</h1>
          <p className="text-xs text-slate-400 mt-1">
            Direct access to Inventory, Sales & Orders, and Payments · Synced with Store Admin.
          </p>
        </div>
        <button
          onClick={load}
          className="px-3.5 py-2 rounded-lg border border-white/15 text-xs text-slate-200 hover:bg-white/5 inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh Queue
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
        {cards.map((c) => (
          <div key={c.label} className="bg-[#0F131C] border border-white/10 rounded-xl p-4">
            <p className="text-xs text-slate-400">{c.label}</p>
            <p className={`font-mono text-2xl font-bold tabular-nums mt-2 ${c.tone}`}>{c.value}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Active Fulfillment Queue</h2>
            <div className="flex items-center gap-3">
              <button
                onClick={() => onNavigateTab('payments')}
                className="text-xs text-[#0088FF] hover:underline"
              >
                Payments →
              </button>
              <button
                onClick={() => onNavigateTab('orders')}
                className="text-xs text-emerald-400 hover:underline"
              >
                Manage Orders →
              </button>
            </div>
          </div>
          {data.activeOrders.length === 0 ? (
            <p className="text-xs text-slate-400 py-4">No pending orders in queue.</p>
          ) : (
            <div className="space-y-2.5 text-xs">
              {data.activeOrders.map((o) => (
                <div
                  key={String(o.id)}
                  className="flex items-center justify-between gap-3 bg-[#07090E] border border-white/8 rounded-lg p-3"
                >
                  <div>
                    <p className="font-mono text-white font-semibold">{String(o.order_number)}</p>
                    <p className="text-slate-400 mt-0.5">
                      {String(o.customer_name)} · {String(o.shipping_method || 'Door-to-Door Delivery')}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-emerald-400 font-medium">{String(o.order_status)}</p>
                    <p className="text-[11px] text-slate-400">Pay: {String(o.payment_status)}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white inline-flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400" />
              Low-Stock Items
            </h2>
            <button
              onClick={() => onNavigateTab('inventory')}
              className="text-xs text-emerald-400 hover:underline"
            >
              Open Stock View →
            </button>
          </div>
          {data.lowStockAlerts.length === 0 ? (
            <p className="text-xs text-slate-400 py-4">All hardware stock levels are healthy.</p>
          ) : (
            <div className="space-y-2.5 text-xs">
              {data.lowStockAlerts.map((item) => (
                <div
                  key={String(item.id)}
                  className="flex items-center justify-between gap-3 bg-[#07090E] border border-white/8 rounded-lg p-3"
                >
                  <div className="min-w-0">
                    <p className="text-white font-medium truncate">{String(item.name)}</p>
                    <p className="font-mono text-[11px] text-slate-400">{String(item.sku)}</p>
                  </div>
                  <span
                    className={`font-mono font-bold shrink-0 ${
                      Number(item.stock_qty) === 0 ? 'text-red-400' : 'text-amber-400'
                    }`}
                  >
                    {String(item.stock_qty)} left
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const STAFF_ALLOWED_STATUSES: OrderStatus[] = [
  'Processing',
  'Preparing Order',
  'Ready for Pickup',
  'Shipped',
  'Out for Delivery',
  'Delivered',
];

function StaffOrdersModule({ searchFilter }: { searchFilter: string }) {
  const { notify } = useApp();
  const [orders, setOrders] = useState<Record<string, unknown>[]>([]);
  const [selectedOrder, setSelectedOrder] = useState<Record<string, unknown> | null>(null);
  const [carrier, setCarrier] = useState('');
  const [trackingNumber, setTrackingNumber] = useState('');

  const load = () => {
    apiFetch<Record<string, unknown>[]>('/api/staff/orders')
      .then((res) => {
        setOrders(res);
        setSelectedOrder((prev) =>
          prev ? res.find((o) => Number(o.id) === Number(prev.id)) ?? null : null
        );
      })
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useLiveSync(['orders', 'payments'], load);

  const filtered = orders.filter(
    (o) =>
      !searchFilter ||
      String(o.order_number).toLowerCase().includes(searchFilter.toLowerCase()) ||
      String(o.customer_name).toLowerCase().includes(searchFilter.toLowerCase())
  );

  const handleStatusUpdate = async (orderId: number, status: OrderStatus) => {
    try {
      await apiFetch(`/api/staff/orders/${orderId}/status`, {
        method: 'PUT',
        body: JSON.stringify({ orderStatus: status }),
      });
      notify(`Order updated to ${status}.`, 'success');
      load();
      setSelectedOrder(null);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to update order.', 'error');
    }
  };

  const handleShippingSave = async (orderId: number) => {
    try {
      await apiFetch(`/api/staff/orders/${orderId}/shipping`, {
        method: 'PUT',
        body: JSON.stringify({ carrier, trackingNumber }),
      });
      notify('Tracking details updated.', 'success');
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to update tracking.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-white">Orders & Fulfillment</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Prepare orders, assign courier tracking, and mark pickup/delivery completion. Refunds & cancellations require Store Admin.
          </p>
        </div>
      </div>

      <div className="bg-[#0F131C] border border-white/10 rounded-xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 text-slate-400">
            <tr>
              <th className="py-3 px-4">Order #</th>
              <th className="py-3 px-4">Customer</th>
              <th className="py-3 px-4">Fulfillment</th>
              <th className="py-3 px-4">Shipping</th>
              <th className="py-3 px-4">Total</th>
              <th className="py-3 px-4">Payment</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4 text-right">Process</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/8">
            {filtered.map((o) => (
              <tr key={String(o.id)} className="hover:bg-white/[0.02]">
                <td className="py-3 px-4 font-mono text-white font-semibold">{String(o.order_number)}</td>
                <td className="py-3 px-4">
                  <p className="text-white">{String(o.customer_name)}</p>
                  <p className="text-[11px] text-slate-400">{String(o.customer_phone)}</p>
                </td>
                <td className="py-3 px-4">
                  {String(o.shipping_method) === 'Store Pick Up' ? (
                    <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                      <Store className="w-3.5 h-3.5" />
                      Store Pick Up
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[#0088FF] font-medium">
                      <Truck className="w-3.5 h-3.5" />
                      Delivery
                    </span>
                  )}
                </td>
                <td className="py-3 px-4 font-mono tabular-nums text-slate-300">
                  {Number(o.shipping_fee_centavos) === 0
                    ? '₱0.00'
                    : formatPHP(Number(o.shipping_fee_centavos))}
                </td>
                <td className="py-3 px-4 font-mono tabular-nums text-white">
                  {formatPHP(Number(o.total_centavos))}
                </td>
                <td className="py-3 px-4 text-slate-300">{String(o.payment_status)}</td>
                <td className="py-3 px-4 text-emerald-400 font-medium">{String(o.order_status)}</td>
                <td className="py-3 px-4 text-right">
                  <button
                    onClick={() => {
                      setSelectedOrder(o);
                      setCarrier(String(o.carrier || ''));
                      setTrackingNumber(String(o.tracking_number || ''));
                    }}
                    className="px-2.5 py-1 rounded border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10"
                  >
                    Update Order
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {selectedOrder && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-[#0F131C] border border-white/15 rounded-xl p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div>
                <p className="font-mono text-xs text-emerald-400">{String(selectedOrder.order_number)}</p>
                <h3 className="font-display text-lg font-bold text-white">
                  {String(selectedOrder.customer_name)}
                </h3>
              </div>
              <button
                onClick={() => setSelectedOrder(null)}
                className="p-2 text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-xs text-slate-300 space-y-1">
              <p>
                Fulfillment: <strong className="text-white">{String(selectedOrder.shipping_method || 'Door-to-Door Delivery')}</strong> · Contact: {String(selectedOrder.customer_phone)}
              </p>
              <p>
                Address: {String(selectedOrder.shipping_address)}, {String(selectedOrder.city)},{' '}
                {String(selectedOrder.province)} {String(selectedOrder.postal_code)}
              </p>
              {Boolean(selectedOrder.order_notes) && (
                <p className="text-amber-300">Notes: {String(selectedOrder.order_notes)}</p>
              )}
            </div>

            <div className="bg-[#07090E] border border-white/10 rounded-lg p-3 space-y-1.5 text-xs">
              {((selectedOrder.items as Record<string, unknown>[]) || []).map((i) => (
                <div key={String(i.id)} className="flex justify-between">
                  <span className="text-slate-200">
                    {String(i.product_name)} × {String(i.quantity)}
                  </span>
                  <span className="font-mono text-white">
                    {formatPHP(Number(i.line_total_centavos))}
                  </span>
                </div>
              ))}
              <div className="flex justify-between pt-2 border-t border-white/10 text-slate-400">
                <span>Shipping Fee</span>
                <span className="font-mono text-white">
                  {formatPHP(Number(selectedOrder.shipping_fee_centavos))}
                </span>
              </div>
              <div className="flex justify-between font-bold text-white">
                <span>Total</span>
                <span className="font-mono text-emerald-400">
                  {formatPHP(Number(selectedOrder.total_centavos))}
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold text-white">Advance Fulfillment Stage</p>
              <div className="flex flex-wrap gap-2">
                {STAFF_ALLOWED_STATUSES.map((st) => (
                  <button
                    key={st}
                    onClick={() => handleStatusUpdate(Number(selectedOrder.id), st)}
                    className={`px-3 py-1.5 rounded text-xs border ${
                      selectedOrder.order_status === st
                        ? 'bg-emerald-600 border-emerald-500 text-white'
                        : 'border-white/15 text-slate-300 hover:bg-white/5'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            {String(selectedOrder.shipping_method) !== 'Store Pick Up' && (
              <div className="space-y-2 border-t border-white/10 pt-4">
                <p className="text-xs font-semibold text-white">Courier Tracking Details</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    placeholder="Courier (e.g. LBC / J&T)"
                    value={carrier}
                    onChange={(e) => setCarrier(e.target.value)}
                    className="bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                  <input
                    type="text"
                    placeholder="Tracking Number"
                    value={trackingNumber}
                    onChange={(e) => setTrackingNumber(e.target.value)}
                    className="bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-xs text-white font-mono"
                  />
                </div>
                <button
                  onClick={() => handleShippingSave(Number(selectedOrder.id))}
                  className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500"
                >
                  Save Tracking Info
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function StaffInventoryModule({
  canAdjust,
  searchFilter,
}: {
  canAdjust: boolean;
  searchFilter: string;
}) {
  const { notify } = useApp();
  const [data, setData] = useState<{
    stockList: Record<string, unknown>[];
    logs: Record<string, unknown>[];
  }>({ stockList: [], logs: [] });
  const [productId, setProductId] = useState('');
  const [actionType, setActionType] = useState<'in' | 'out' | 'set'>('set');
  const [quantity, setQuantity] = useState('0');
  const [editTarget, setEditTarget] = useState<Record<string, unknown> | null>(null);
  const [modalAction, setModalAction] = useState<'in' | 'out' | 'set'>('set');
  const [modalQty, setModalQty] = useState('0');

  const load = () => {
    apiFetch<typeof data>('/api/staff/inventory')
      .then((res) => {
        setData(res);
        if (!productId && res.stockList[0]) {
          setProductId(String(res.stockList[0].id));
          setQuantity(String(res.stockList[0].stock_qty ?? 0));
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useLiveSync(['inventory', 'products'], load);

  const handleAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/staff/inventory/adjust', {
        method: 'POST',
        body: JSON.stringify({
          productId: Number(productId),
          actionType,
          quantity: Number(quantity),
        }),
      });
      notify('Stock updated and synced.', 'success');
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Stock adjustment failed.', 'error');
    }
  };

  const handleModalSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    try {
      await apiFetch('/api/staff/inventory/adjust', {
        method: 'POST',
        body: JSON.stringify({
          productId: Number(editTarget.id),
          actionType: modalAction,
          quantity: Number(modalQty),
        }),
      });
      notify('Stock updated and synced.', 'success');
      setEditTarget(null);
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Stock update failed.', 'error');
    }
  };

  const filtered = data.stockList.filter(
    (s) =>
      !searchFilter ||
      String(s.name).toLowerCase().includes(searchFilter.toLowerCase()) ||
      String(s.sku).toLowerCase().includes(searchFilter.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-2xl font-bold text-white">
          {canAdjust ? 'Warehouse Stock Control' : 'Stock Availability Lookup'}
        </h2>
        <p className="text-xs text-slate-400 mt-0.5">
          {canAdjust
            ? 'Edit product stock directly or record Stock In / Stock Out movements. Changes sync immediately with Store Admin and customers.'
            : 'Read-only stock visibility.'}
        </p>
      </div>

      {canAdjust && (
        <form
          onSubmit={handleAdjust}
          className="bg-[#0F131C] border border-emerald-500/25 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end text-xs"
        >
          <div className="sm:col-span-2">
            <label className="block text-slate-400 mb-1">Hardware Product</label>
            <select
              value={productId}
              onChange={(e) => {
                const nextId = e.target.value;
                setProductId(nextId);
                if (actionType === 'set') {
                  const found = data.stockList.find((item) => String(item.id) === nextId);
                  if (found) setQuantity(String(found.stock_qty ?? 0));
                }
              }}
              disabled={data.stockList.length === 0}
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-white disabled:opacity-50"
            >
              {data.stockList.length === 0 ? (
                <option value="">No products available</option>
              ) : (
                data.stockList.map((s) => (
                  <option key={String(s.id)} value={String(s.id)}>
                    {String(s.sku)} — {String(s.name)} ({String(s.stock_qty)} in stock)
                  </option>
                ))
              )}
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Action</label>
            <select
              value={actionType}
              onChange={(e) => {
                const nextAction = e.target.value as 'in' | 'out' | 'set';
                setActionType(nextAction);
                if (nextAction === 'set') {
                  const found = data.stockList.find((item) => String(item.id) === productId);
                  setQuantity(String(found?.stock_qty ?? 0));
                } else {
                  setQuantity('1');
                }
              }}
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-white"
            >
              <option value="set">Set Exact Count</option>
              <option value="in">Stock In (+)</option>
              <option value="out">Stock Out (-)</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">
              {actionType === 'set' ? 'New Stock Count' : 'Quantity'}
            </label>
            <input
              type="number"
              min={actionType === 'set' ? 0 : 1}
              required
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-white font-mono"
            />
          </div>
          <div className="sm:col-span-4 flex justify-end">
            <button
              type="submit"
              disabled={!productId || data.stockList.length === 0}
              className="px-5 py-2 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Save Stock Update
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-[#0F131C] border border-white/10 rounded-xl overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/10 text-slate-400">
              <tr>
                <th className="py-3 px-4">SKU</th>
                <th className="py-3 px-4">Product</th>
                <th className="py-3 px-4 text-right">Price</th>
                <th className="py-3 px-4 text-right">Stock</th>
                <th className="py-3 px-4">Status</th>
                {canAdjust && <th className="py-3 px-4 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/8">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={canAdjust ? 6 : 5} className="py-8 px-4 text-center text-slate-400">
                    No products in inventory yet.
                  </td>
                </tr>
              ) : (
                filtered.map((s) => (
                  <tr key={String(s.id)}>
                    <td className="py-2.5 px-4 font-mono text-slate-300">{String(s.sku)}</td>
                    <td className="py-2.5 px-4 text-white">{String(s.name)}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-200">
                      {formatPHP(Number(s.sale_price_centavos ?? s.price_centavos ?? 0))}
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono font-bold tabular-nums ${
                        Number(s.stock_qty) <= Number(s.low_stock_threshold)
                          ? 'text-amber-400'
                          : 'text-emerald-400'
                      }`}
                    >
                      {String(s.stock_qty)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-300">{String(s.status)}</td>
                    {canAdjust && (
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setEditTarget(s);
                            setModalAction('set');
                            setModalQty(String(s.stock_qty ?? 0));
                          }}
                          className="text-emerald-400 hover:underline font-medium"
                        >
                          Edit Stock
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {editTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75">
            <form
              onSubmit={handleModalSave}
              className="w-full max-w-md bg-[#0F131C] border border-white/15 rounded-xl p-6 space-y-4"
            >
              <h3 className="font-display text-lg font-bold text-white">
                Edit Stock: {String(editTarget.sku)}
              </h3>
              <p className="text-xs text-slate-400">
                {String(editTarget.name)} · Current Stock: {String(editTarget.stock_qty)} units
              </p>
              <select
                value={modalAction}
                onChange={(e) => {
                  const next = e.target.value as 'in' | 'out' | 'set';
                  setModalAction(next);
                  setModalQty(next === 'set' ? String(editTarget.stock_qty ?? 0) : '1');
                }}
                className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
              >
                <option value="set">Set Exact Count</option>
                <option value="in">Stock In (+ Add Units)</option>
                <option value="out">Stock Out (- Deduct Units)</option>
              </select>
              <input
                type="number"
                min={modalAction === 'set' ? 0 : 1}
                required
                value={modalQty}
                onChange={(e) => setModalQty(e.target.value)}
                className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white font-mono"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="px-4 py-2 rounded-lg border border-white/15 text-xs text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                >
                  Save Stock
                </button>
              </div>
            </form>
          </div>
        )}

        <div className="lg:col-span-5 bg-[#0F131C] border border-white/10 rounded-xl p-5 space-y-3 max-h-[520px] overflow-y-auto">
          <h3 className="text-sm font-semibold text-white">Recent Stock Movement Logs</h3>
          {data.logs.length === 0 ? (
            <p className="text-xs text-slate-400 py-4">No stock movement logs yet.</p>
          ) : (
            data.logs.map((l) => (
              <div key={String(l.id)} className="text-xs border-b border-white/8 pb-2.5">
                <div className="flex justify-between font-medium text-white">
                  <span className="truncate pr-2">{String(l.product_name)}</span>
                  <span
                    className={`font-mono ${
                      Number(l.quantity_changed) >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {Number(l.quantity_changed) >= 0 ? '+' : ''}
                    {String(l.quantity_changed)}
                  </span>
                </div>
                <p className="text-slate-400 mt-0.5">
                  {String(l.previous_stock)} → {String(l.new_stock)}
                  {l.staff_name ? ` (by ${String(l.staff_name)})` : ''}
                </p>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function StaffPaymentsModule() {
  const { notify } = useApp();
  const [data, setData] = useState<{
    transactions: Record<string, unknown>[];
    paymongoConfigured: boolean;
  }>({ transactions: [], paymongoConfigured: false });

  const load = () => {
    apiFetch<typeof data>('/api/staff/payments')
      .then(setData)
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useLiveSync(['payments', 'orders'], load);

  const handleVerify = async (paymentId: number) => {
    try {
      const res = await apiFetch<{ message: string }>(`/api/staff/payments/${paymentId}/verify`, {
        method: 'POST',
      });
      notify(res.message, 'success');
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Verification failed.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-white">PayMongo Payment Verification</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Verify pending customer PayMongo sessions. Refunds and financial exports are restricted to Store Admin.
          </p>
        </div>
        <span className="text-xs font-mono text-emerald-400">
          Gateway: {data.paymongoConfigured ? 'PayMongo Live/Test Key Active' : 'PayMongo Sandbox Mode'}
        </span>
      </div>

      <div className="bg-[#0F131C] border border-white/10 rounded-xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 text-slate-400">
            <tr>
              <th className="py-3 px-4">Transaction Ref</th>
              <th className="py-3 px-4">Order #</th>
              <th className="py-3 px-4">Customer</th>
              <th className="py-3 px-4">Method</th>
              <th className="py-3 px-4">Amount</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/8">
            {data.transactions.map((t) => (
              <tr key={String(t.id)}>
                <td className="py-3 px-4 font-mono text-slate-300">{String(t.transaction_ref)}</td>
                <td className="py-3 px-4 font-mono text-white">{String(t.order_number)}</td>
                <td className="py-3 px-4 text-slate-200">{String(t.customer_name)}</td>
                <td className="py-3 px-4 text-white">{String(t.payment_method)}</td>
                <td className="py-3 px-4 font-mono tabular-nums text-white">
                  {formatPHP(Number(t.amount_centavos))}
                </td>
                <td className="py-3 px-4">
                  <span
                    className={
                      t.status === 'Paid'
                        ? 'text-emerald-400 font-medium'
                        : t.status === 'Pending'
                        ? 'text-amber-400'
                        : 'text-red-400'
                    }
                  >
                    {String(t.status)}
                  </span>
                </td>
                <td className="py-3 px-4 text-right">
                  {t.status === 'Pending' ? (
                    <button
                      onClick={() => handleVerify(Number(t.id))}
                      className="px-2.5 py-1 rounded border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10"
                    >
                      Verify PayMongo
                    </button>
                  ) : (
                    <span className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" />
                      Checked
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StaffInquiriesModule() {
  const { notify } = useApp();
  const [inquiries, setInquiries] = useState<Record<string, unknown>[]>([]);

  const load = () => {
    apiFetch<Record<string, unknown>[]>('/api/staff/inquiries')
      .then(setInquiries)
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useLiveSync(['inquiries'], load);

  const updateStatus = async (id: number, status: 'Open' | 'In Progress' | 'Resolved') => {
    try {
      await apiFetch(`/api/staff/inquiries/${id}`, {
        method: 'PUT',
        body: JSON.stringify({ status }),
      });
      notify(`Inquiry marked ${status}.`, 'success');
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to update inquiry.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-2xl font-bold text-white">Customer Inquiries</h2>
        <p className="text-xs text-slate-400 mt-0.5">
          Respond to and track customer order or hardware questions.
        </p>
      </div>

      {inquiries.length === 0 ? (
        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-8 text-center text-xs text-slate-400">
          No customer inquiries submitted yet.
        </div>
      ) : (
        <div className="space-y-3">
          {inquiries.map((inq) => (
            <div
              key={String(inq.id)}
              className="bg-[#0F131C] border border-white/10 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-white">{String(inq.subject)}</span>
                  <span className="text-emerald-400 font-mono">[{String(inq.status)}]</span>
                </div>
                <p className="text-slate-300">{String(inq.message)}</p>
                <p className="text-slate-400">
                  {String(inq.name)} ({String(inq.email)}) · Type: {String(inq.inquiry_type)}
                  {inq.reference_code ? ` · Ref: ${String(inq.reference_code)}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {(['Open', 'In Progress', 'Resolved'] as const).map((st) => (
                  <button
                    key={st}
                    onClick={() => updateStatus(Number(inq.id), st)}
                    className={`px-2.5 py-1.5 rounded border text-xs ${
                      inq.status === st
                        ? 'bg-emerald-600 border-emerald-500 text-white'
                        : 'border-white/15 text-slate-300 hover:bg-white/5'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
