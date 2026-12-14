import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Bike,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  LocateFixed,
  Lock,
  LogOut,
  MailCheck,
  MapPin,
  Menu,
  MessageSquare,
  Navigation,
  PackageCheck,
  Play,
  RefreshCw,
  Search,
  Settings,
  ShoppingBag,
  Square,
  Store,
  Trash2,
  Truck,
  UserCheck,
  X,
} from 'lucide-react';
import { useApp, useLiveSync } from '../../context/AppContext.tsx';
import { useFirebase } from '../../context/FirebaseContext.tsx';
import { apiFetch, formatPHP, isQuotaExceededError } from '../../lib/api.ts';
import { saveStaffSelfSnapshot } from '../../lib/staffVault.ts';
import { BrandLogoMark } from '../BrandMark.tsx';
import { PushNotificationControl } from '../PWAControls.tsx';
import {
  dispatchGmpQuotaExceeded,
  GrabStyleTrackingMap,
} from '../maps/DeliveryTrackingMap.tsx';
import { resolveFallbackLocationPoint, STORE_ORIGIN } from '../../shared/shipping.ts';
import { StaffLoginPage } from './StaffLoginPage.tsx';
import type { OrderStatus, UserSession } from '../../shared/types.ts';

type StaffTab = 'operations' | 'orders' | 'tracking' | 'inventory' | 'payments' | 'inquiries' | 'settings';

const STAFF_ROLES = ['Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff'];

export function StaffDashboard() {
  const { user, authRestoring, logoutSession, navigate, notify } = useApp();
  const [activeTab, setActiveTab] = useState<StaffTab>('operations');
  const [focusedTrackingOrderId, setFocusedTrackingOrderId] = useState<number | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<Record<string, unknown>[]>([]);
  const [deletingNotifs, setDeletingNotifs] = useState(false);

  const loadNotifications = () => {
    if (!user || user.role === 'Customer') return;
    apiFetch<Record<string, unknown>[]>('/api/notifications?audience=admin')
      .then((list) => {
        if (Array.isArray(list)) setNotifications(list);
      })
      .catch(() => {});
  };

  useEffect(() => {
    if (!user || user.role === 'Customer') return;
    loadNotifications();
  }, [user?.id, user?.role]);

  useLiveSync(['orders', 'products', 'inquiries', 'settings'], loadNotifications);

  const unreadCount = notifications.filter((n) => Number(n.is_read) === 0).length;

  const handleDeleteSingleNotif = async (id: number) => {
    if (deletingNotifs) return;
    setDeletingNotifs(true);
    try {
      await apiFetch(`/api/notifications/${id}?audience=admin`, { method: 'DELETE' });
      setNotifications((prev) => prev.filter((n) => Number(n.id) !== id));
      notify('Notification deleted.', 'info');
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to delete notification.', 'error');
    } finally {
      setDeletingNotifs(false);
    }
  };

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
        <div className="max-w-md w-full bg-[#0F131C] border border-white/12 rounded-xl p-6 sm:p-8 space-y-4 text-center">
          <Lock className="w-5 h-5 text-[#0088FF] mx-auto" />
          <h1 className="font-display text-xl font-bold text-white">Store Admin Session Active</h1>
          <p className="text-xs text-slate-400">
            This route is for Staff accounts. As <strong>{user.role}</strong>, you manage everything inside the Admin Console.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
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
    { id: 'tracking', label: 'Live Delivery Map', icon: Navigation, visible: canOrders },
    { id: 'inventory', label: 'Inventory & Stock Control', icon: PackageCheck, visible: true },
    { id: 'payments', label: 'Payments & Verification', icon: CreditCard, visible: canPayments },
    { id: 'inquiries', label: 'Customer Inquiries', icon: MessageSquare, visible: canInquiries },
    { id: 'settings', label: 'Settings', icon: Settings, visible: true },
  ];

  const allowedNav = navItems.filter((n) => n.visible);

  return (
    <div className="min-h-screen bg-[#07090E] text-[#F4F6FA] flex overflow-x-clip">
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
            <BrandLogoMark className="w-5 h-5" />
            <span className="font-display text-sm font-bold tracking-tight text-white">
              DTB STAFF PORTAL
            </span>
          </div>
          <button
            onClick={() => setSidebarOpen(false)}
            aria-label="Close staff menu"
            className="lg:hidden text-slate-400 hover:text-white"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="px-4 py-3 border-b border-white/10 bg-[#0E141F] shrink-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
            <UserCheck className="w-3 h-3 shrink-0" />
            <span>Staff Account</span>
          </div>
          <p className="text-xs text-white font-medium mt-0.5 truncate">{user.fullName}</p>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Direct access: Inventory, Sales & Payments
          </p>
        </div>

        <nav className="flex-1 px-3 py-3 flex flex-col justify-start gap-1 overflow-y-auto">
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
              <item.icon className="w-3.5 h-3.5 shrink-0" />
              {item.label}
            </button>
          ))}

          <div className="mt-4 p-3 rounded-lg bg-[#07090E] border border-white/8 text-[11px] text-slate-400 space-y-1">
            <p className="font-semibold text-slate-300 inline-flex items-center gap-1.5">
              <Lock className="w-3 h-3 text-amber-400" />
              Admin-Only Controls
            </p>
            <p className="leading-relaxed">
              Pricing, product deletion, refunds, reports export, store-wide settings, and account deletion are controlled only by Store Admin.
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
            <ExternalLink className="w-3 h-3 text-emerald-400" />
            View Storefront
          </button>
          <button
            onClick={() => {
              logoutSession();
              navigate('/staff/login');
            }}
            className="w-full px-3 py-2 rounded-lg border border-red-500/25 bg-red-500/5 text-xs font-medium text-red-300 hover:bg-red-500/15 inline-flex items-center justify-center gap-2"
          >
            <LogOut className="w-3 h-3" />
            Log Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="min-h-14 py-2 px-3 sm:px-8 border-b border-white/10 bg-[#0A0D14] flex flex-wrap items-center justify-between gap-2 sticky top-0 z-30">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              onClick={() => setSidebarOpen(true)}
              aria-label="Open staff menu"
              className="lg:hidden p-1.5 rounded-lg text-slate-300 hover:bg-white/5 shrink-0"
            >
              <Menu className="w-3.5 h-3.5" />
            </button>
            <div className="text-xs text-slate-400 truncate">
              Staff /{' '}
              <span className="text-white font-semibold capitalize">{activeTab}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <div className="hidden md:block relative">
              <Search className="w-3 h-3 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search queue..."
                className="bg-[#0F131C] border border-white/12 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white w-48 lg:w-52"
              />
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((v) => !v)}
                aria-label="Staff notifications"
                className="p-2 rounded-lg text-slate-300 hover:bg-white/5 relative"
              >
                <Bell className="w-3.5 h-3.5" />
                {unreadCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 text-[10px] font-mono text-emerald-400">
                    {unreadCount}
                  </span>
                )}
              </button>
              {notifOpen && (
                <div className="fixed left-4 right-4 top-16 sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-96 bg-[#0F131C] border border-white/15 rounded-xl shadow-2xl p-3.5 sm:p-4 z-50 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/10">
                    <span className="text-xs font-semibold text-white">
                      Staff Notifications
                      {notifications.length > 0 && (
                        <span className="text-slate-400 font-normal ml-1">
                          ({notifications.length})
                        </span>
                      )}
                    </span>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch('/api/notifications/read-all', {
                            method: 'POST',
                            body: JSON.stringify({ audience: 'admin' }),
                          });
                          loadNotifications();
                        }}
                        className="text-[11px] text-[#0088FF] hover:underline"
                      >
                        Mark read
                      </button>
                    )}
                  </div>
                  <PushNotificationControl audience="staff" variant="panel" />
                  {notifications.length === 0 ? (
                    <p className="text-xs text-slate-400 py-3 text-center">No notifications.</p>
                  ) : (
                    <div className="max-h-72 overflow-y-auto space-y-1.5 pr-0.5">
                      {notifications.map((n) => {
                        const nid = Number(n.id);
                        const isUnread = Number(n.is_read) === 0;
                        return (
                          <div
                            key={String(n.id)}
                            className="flex items-start gap-2 p-2 rounded-lg border bg-[#07090E]/60 border-white/8 text-xs"
                          >
                            <div className="flex-1 min-w-0">
                              <p className="font-medium text-white flex items-center gap-1.5">
                                {isUnread && (
                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                                )}
                                <span className="truncate">{String(n.title)}</span>
                              </p>
                              <p className="text-slate-400 mt-0.5 break-words">{String(n.message)}</p>
                            </div>
                            <button
                              type="button"
                              disabled={deletingNotifs}
                              onClick={() => handleDeleteSingleNotif(nid)}
                              title="Delete notification"
                              aria-label={`Delete ${String(n.title)}`}
                              className="p-1 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10 shrink-0 disabled:opacity-40"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

          </div>
        </header>

        <div className="md:hidden px-3 py-2 border-b border-white/8 bg-[#0A0D14]">
          <div className="relative">
            <Search className="w-3 h-3 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search orders, tracking, or SKU..."
              className="w-full bg-[#0F131C] border border-white/12 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white"
            />
          </div>
        </div>

        <main className="flex-1 p-4 sm:p-8 max-w-[1440px] w-full mx-auto min-w-0">
          {activeTab === 'operations' && (
            <StaffOverviewModule
              role={user.role}
              onNavigateTab={setActiveTab}
            />
          )}
          {activeTab === 'orders' && canOrders && (
            <StaffOrdersModule
              searchFilter={searchTerm}
              onTrackOrderOnMap={(orderId) => {
                setFocusedTrackingOrderId(orderId);
                setActiveTab('tracking');
              }}
            />
          )}
          {activeTab === 'tracking' && canOrders && (
            <StaffTrackingModule
              searchFilter={searchTerm}
              focusedOrderId={focusedTrackingOrderId}
              riderDefaultName={user.fullName}
            />
          )}
          {activeTab === 'inventory' && (
            <StaffInventoryModule canAdjust={canAdjustInventory} searchFilter={searchTerm} />
          )}
          {activeTab === 'payments' && canPayments && <StaffPaymentsModule />}
          {activeTab === 'inquiries' && canInquiries && <StaffInquiriesModule />}
          {activeTab === 'settings' && <StaffSettingsModule user={user} />}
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
          <RefreshCw className="w-3 h-3" />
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white">Active Fulfillment Queue</h2>
            <div className="flex flex-wrap items-center gap-3">
              <button
                onClick={() => onNavigateTab('tracking')}
                className="text-xs text-[#00B14F] hover:underline font-medium"
              >
                Live Map →
              </button>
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
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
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

function StaffOrdersModule({
  searchFilter,
  onTrackOrderOnMap,
}: {
  searchFilter: string;
  onTrackOrderOnMap: (orderId: number) => void;
}) {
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
            Prepare orders, track customer delivery locations, and mark pickup/delivery completion.
          </p>
        </div>
      </div>

      {/* Mobile Stacked Cards (No Horizontal Side-Swipe) */}
      <div className="md:hidden space-y-3">
        {filtered.map((o) => {
          const isDelivery = String(o.shipping_method) !== 'Store Pick Up';
          return (
            <div
              key={String(o.id)}
              className="bg-[#0F131C] border border-white/10 rounded-xl p-4 space-y-3 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-mono text-white font-semibold">{String(o.order_number)}</p>
                  <p className="text-slate-200 mt-0.5">{String(o.customer_name)}</p>
                  <p className="text-[11px] text-slate-400">{String(o.customer_phone)}</p>
                </div>
                <div className="text-right shrink-0">
                  <p className="font-mono font-bold text-white">{formatPHP(Number(o.total_centavos))}</p>
                  <p className="text-emerald-400 font-medium mt-0.5">{String(o.order_status)}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/8">
                <span className="text-slate-300">
                  {isDelivery ? 'Delivery' : 'Store Pick Up'} · Pay: {String(o.payment_status)}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {isDelivery && (
                    <button
                      type="button"
                      onClick={() => onTrackOrderOnMap(Number(o.id))}
                      className="px-2.5 py-1.5 rounded bg-[#00B14F]/15 border border-[#00B14F]/40 text-[#4ADE80] font-medium inline-flex items-center gap-1"
                    >
                      <Navigation className="w-3 h-3" />
                      Live Map
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setSelectedOrder(o);
                      setCarrier(String(o.carrier || ''));
                      setTrackingNumber(String(o.tracking_number || ''));
                    }}
                    className="px-2.5 py-1.5 rounded border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10"
                  >
                    Update Order
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Desktop Table */}
      <div className="hidden md:block bg-[#0F131C] border border-white/10 rounded-xl overflow-x-auto">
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
            {filtered.map((o) => {
              const isDelivery = String(o.shipping_method) !== 'Store Pick Up';
              return (
                <tr key={String(o.id)} className="hover:bg-white/[0.02]">
                  <td className="py-3 px-4 font-mono text-white font-semibold">{String(o.order_number)}</td>
                  <td className="py-3 px-4">
                    <p className="text-white">{String(o.customer_name)}</p>
                    <p className="text-[11px] text-slate-400">{String(o.customer_phone)}</p>
                  </td>
                  <td className="py-3 px-4">
                    {!isDelivery ? (
                      <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                        <Store className="w-3 h-3" />
                        Store Pick Up
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[#0088FF] font-medium">
                        <Truck className="w-3 h-3" />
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
                  <td className="py-3 px-4 text-slate-300">
                    <span>{String(o.payment_status)}</span>
                    {Boolean(o.payment_method) && (
                      <span className="block text-[11px] text-slate-400">{String(o.payment_method)}</span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-emerald-400 font-medium">{String(o.order_status)}</td>
                  <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                    {isDelivery && (
                      <button
                        type="button"
                        onClick={() => onTrackOrderOnMap(Number(o.id))}
                        className="px-2.5 py-1 rounded bg-[#00B14F]/15 border border-[#00B14F]/40 text-[#4ADE80] hover:bg-[#00B14F]/25 inline-flex items-center gap-1"
                      >
                        <Navigation className="w-3 h-3" />
                        Live Map
                      </button>
                    )}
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
              );
            })}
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
                <X className="w-4 h-4" />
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

const RIDER_DISPATCH_STATUSES = [
  'Preparing Dispatch',
  'Picked Up from Store',
  'Out for Delivery',
  'Arriving Soon',
  'Delivered',
] as const;

function StaffTrackingModule({
  searchFilter,
  focusedOrderId,
  riderDefaultName,
}: {
  searchFilter: string;
  focusedOrderId: number | null;
  riderDefaultName: string;
}) {
  const { notify } = useApp();
  const [orders, setOrders] = useState<Record<string, unknown>[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(focusedOrderId);
  const [riderName, setRiderName] = useState(riderDefaultName || 'DTB Rider');
  const [riderPhone, setRiderPhone] = useState('');
  const [riderStatus, setRiderStatus] = useState('Out for Delivery');
  const [liveGpsActive, setLiveGpsActive] = useState(false);
  const [autoSimActive, setAutoSimActive] = useState(false);
  const [geocodingCustomer, setGeocodingCustomer] = useState(false);
  const [savingLocation, setSavingLocation] = useState(false);

  const watchIdRef = useRef<number | null>(null);
  const routePointsRef = useRef<{ lat: number; lng: number }[]>([]);
  const simIndexRef = useRef(0);

  const load = () => {
    apiFetch<Record<string, unknown>[]>('/api/staff/orders')
      .then((res) => {
        const deliveryOrders = res.filter(
          (o) => String(o.shipping_method || '') !== 'Store Pick Up'
        );
        setOrders(deliveryOrders);
        setSelectedOrderId((prev) => {
          if (focusedOrderId && deliveryOrders.some((o) => Number(o.id) === focusedOrderId)) {
            return focusedOrderId;
          }
          if (prev && deliveryOrders.some((o) => Number(o.id) === prev)) {
            return prev;
          }
          const activeFirst =
            deliveryOrders.find(
              (o) => !['Delivered', 'Cancelled', 'Refunded'].includes(String(o.order_status))
            ) || deliveryOrders[0];
          return activeFirst ? Number(activeFirst.id) : null;
        });
      })
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (focusedOrderId) {
      setSelectedOrderId(focusedOrderId);
    }
  }, [focusedOrderId]);

  useLiveSync(['orders', 'payments'], load);

  const filtered = orders.filter(
    (o) =>
      !searchFilter ||
      String(o.order_number).toLowerCase().includes(searchFilter.toLowerCase()) ||
      String(o.customer_name).toLowerCase().includes(searchFilter.toLowerCase()) ||
      String(o.city).toLowerCase().includes(searchFilter.toLowerCase())
  );

  const selectedOrder =
    filtered.find((o) => Number(o.id) === selectedOrderId) ||
    orders.find((o) => Number(o.id) === selectedOrderId) ||
    null;

  useEffect(() => {
    if (!selectedOrder) return;
    setRiderName(
      selectedOrder.rider_name ? String(selectedOrder.rider_name) : riderDefaultName || 'DTB Rider'
    );
    setRiderPhone(selectedOrder.rider_phone ? String(selectedOrder.rider_phone) : '');
    setRiderStatus(
      selectedOrder.rider_status ? String(selectedOrder.rider_status) : 'Out for Delivery'
    );
    simIndexRef.current = 0;
    setAutoSimActive(false);
  }, [selectedOrder?.id]);

  // Cleanup GPS watch on unmount
  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null && typeof navigator !== 'undefined' && 'geolocation' in navigator) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
    };
  }, []);

  const pushLocationUpdate = async (
    orderId: number,
    payload: {
      riderLat?: number;
      riderLng?: number;
      riderHeading?: number;
      riderName?: string;
      riderPhone?: string;
      riderStatus?: string;
      customerLat?: number;
      customerLng?: number;
      orderStatus?: OrderStatus;
    },
    silent = false
  ) => {
    setSavingLocation(true);
    try {
      await apiFetch(`/api/staff/orders/${orderId}/location`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      if (!silent) {
        notify('Live delivery tracking updated for customer.', 'success');
      }
      load();
    } catch (err: unknown) {
      if (!silent) {
        notify(err instanceof Error ? err.message : 'Unable to update rider location.', 'error');
      }
    } finally {
      setSavingLocation(false);
    }
  };

  const stopLiveGps = () => {
    if (watchIdRef.current !== null && typeof navigator !== 'undefined' && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setLiveGpsActive(false);
  };

  const toggleLiveGps = () => {
    if (!selectedOrder) return;
    if (liveGpsActive) {
      stopLiveGps();
      notify('Live Rider GPS broadcast stopped.', 'info');
      return;
    }
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      notify('Geolocation is not available in this browser.', 'error');
      return;
    }
    setLiveGpsActive(true);
    const targetOrderId = Number(selectedOrder.id);
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        void pushLocationUpdate(
          targetOrderId,
          {
            riderLat: Number(pos.coords.latitude.toFixed(6)),
            riderLng: Number(pos.coords.longitude.toFixed(6)),
            riderHeading: pos.coords.heading ?? 0,
            riderName: riderName.trim() || riderDefaultName || 'DTB Rider',
            riderPhone: riderPhone.trim(),
            riderStatus,
            orderStatus:
              riderStatus === 'Delivered'
                ? 'Delivered'
                : riderStatus === 'Out for Delivery' || riderStatus === 'Arriving Soon'
                ? 'Out for Delivery'
                : undefined,
          },
          true
        );
      },
      (err) => {
        stopLiveGps();
        notify(
          err.code === err.PERMISSION_DENIED
            ? 'GPS permission denied. Tap anywhere on the map to position the rider manually.'
            : 'Unable to watch GPS position. You can still tap the map to move the rider.',
          'error'
        );
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 }
    );
    notify('Broadcasting live rider GPS to customer Track Order map.', 'success');
  };

  const stepAlongRoute = () => {
    if (!selectedOrder) return;
    const pts = routePointsRef.current;
    if (pts.length >= 2) {
      const nextIdx = Math.min(pts.length - 1, simIndexRef.current + Math.max(1, Math.floor(pts.length / 8)));
      simIndexRef.current = nextIdx;
      const target = pts[nextIdx];
      const nextRiderStatus = nextIdx >= pts.length - 1 ? 'Arriving Soon' : riderStatus;
      setRiderStatus(nextRiderStatus);
      void pushLocationUpdate(Number(selectedOrder.id), {
        riderLat: Number(target.lat.toFixed(6)),
        riderLng: Number(target.lng.toFixed(6)),
        riderName: riderName.trim() || riderDefaultName || 'DTB Rider',
        riderPhone: riderPhone.trim(),
        riderStatus: nextRiderStatus,
        orderStatus: 'Out for Delivery',
      });
    } else {
      const fb = resolveFallbackLocationPoint({
        shippingAddress: String(selectedOrder.shipping_address || ''),
        city: String(selectedOrder.city || ''),
        province: String(selectedOrder.province || ''),
        postalCode: String(selectedOrder.postal_code || ''),
      });
      const cLat =
        selectedOrder.customer_lat !== null && selectedOrder.customer_lat !== undefined
          ? Number(selectedOrder.customer_lat)
          : fb.lat;
      const cLng =
        selectedOrder.customer_lng !== null && selectedOrder.customer_lng !== undefined
          ? Number(selectedOrder.customer_lng)
          : fb.lng;
      const curLat =
        selectedOrder.rider_lat !== null && selectedOrder.rider_lat !== undefined
          ? Number(selectedOrder.rider_lat)
          : STORE_ORIGIN.lat;
      const curLng =
        selectedOrder.rider_lng !== null && selectedOrder.rider_lng !== undefined
          ? Number(selectedOrder.rider_lng)
          : STORE_ORIGIN.lng;
      const nextLat = Number((curLat + (cLat - curLat) * 0.35).toFixed(6));
      const nextLng = Number((curLng + (cLng - curLng) * 0.35).toFixed(6));
      void pushLocationUpdate(Number(selectedOrder.id), {
        riderLat: nextLat,
        riderLng: nextLng,
        riderName: riderName.trim() || riderDefaultName || 'DTB Rider',
        riderPhone: riderPhone.trim(),
        riderStatus: 'Out for Delivery',
        orderStatus: 'Out for Delivery',
      });
    }
  };

  useEffect(() => {
    if (!autoSimActive || !selectedOrder) return;
    const timer = window.setInterval(() => {
      const pts = routePointsRef.current;
      if (pts.length >= 2 && simIndexRef.current >= pts.length - 1) {
        setAutoSimActive(false);
        return;
      }
      stepAlongRoute();
    }, 3500);
    return () => window.clearInterval(timer);
  }, [autoSimActive, selectedOrder?.id, riderName, riderPhone, riderStatus]);

  const handleGeocodeCustomer = async () => {
    if (!selectedOrder) return;
    const addrQuery = [
      selectedOrder.shipping_address,
      selectedOrder.city,
      selectedOrder.province,
      selectedOrder.postal_code,
      'Philippines',
    ]
      .filter(Boolean)
      .join(', ');
    setGeocodingCustomer(true);
    try {
      const res = await apiFetch<{ lat: number; lng: number; formattedAddress: string }>(
        '/api/maps/geocode',
        {
          method: 'POST',
          body: JSON.stringify({ address: addrQuery }),
        }
      );
      await pushLocationUpdate(Number(selectedOrder.id), {
        customerLat: res.lat,
        customerLng: res.lng,
      });
      notify(`Customer pin updated: ${res.formattedAddress}`, 'success');
    } catch (err: unknown) {
      if (isQuotaExceededError(err)) {
        dispatchGmpQuotaExceeded();
      }
      notify(err instanceof Error ? err.message : 'Unable to geocode customer address.', 'error');
    } finally {
      setGeocodingCustomer(false);
    }
  };

  const hasCustomerGps =
    selectedOrder &&
    selectedOrder.customer_lat !== null &&
    selectedOrder.customer_lat !== undefined &&
    selectedOrder.customer_lng !== null &&
    selectedOrder.customer_lng !== undefined &&
    Number.isFinite(Number(selectedOrder.customer_lat)) &&
    Number.isFinite(Number(selectedOrder.customer_lng));

  const fallbackPoint = selectedOrder
    ? resolveFallbackLocationPoint({
        shippingAddress: String(selectedOrder.shipping_address || ''),
        city: String(selectedOrder.city || ''),
        province: String(selectedOrder.province || ''),
        postalCode: String(selectedOrder.postal_code || ''),
      })
    : { lat: STORE_ORIGIN.lat, lng: STORE_ORIGIN.lng, label: STORE_ORIGIN.city, isEstimated: true };

  const activeCustomerCoords = selectedOrder
    ? hasCustomerGps
      ? {
          lat: Number(selectedOrder.customer_lat),
          lng: Number(selectedOrder.customer_lng),
          isApproximate: false,
        }
      : {
          lat: fallbackPoint.lat,
          lng: fallbackPoint.lng,
          isApproximate: fallbackPoint.isEstimated,
        }
    : { lat: STORE_ORIGIN.lat, lng: STORE_ORIGIN.lng, isApproximate: true };

  const activeRiderCoords =
    selectedOrder &&
    selectedOrder.rider_lat !== null &&
    selectedOrder.rider_lat !== undefined &&
    selectedOrder.rider_lng !== null &&
    selectedOrder.rider_lng !== undefined &&
    Number.isFinite(Number(selectedOrder.rider_lat)) &&
    Number.isFinite(Number(selectedOrder.rider_lng))
      ? { lat: Number(selectedOrder.rider_lat), lng: Number(selectedOrder.rider_lng) }
      : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-white flex items-center gap-2">
            <Bike className="w-4 h-4 text-[#00B14F]" />
            Grab-Style Live Delivery Tracking
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Track exact customer drop-off locations on the live route map and share real-time rider GPS straight to the customer's Track Order screen.
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="px-3.5 py-2 rounded-lg border border-white/15 text-xs text-slate-200 hover:bg-white/5 inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3 h-3" />
          Refresh Orders
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-10 text-center text-xs text-slate-400 space-y-2">
          <MapPin className="w-4 h-4 text-slate-500 mx-auto" />
          <p className="text-sm font-medium text-white">No Door-to-Door Delivery orders found</p>
          <p>When a customer places a delivery order, it will appear here for live rider dispatch.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Delivery Orders Selector */}
          <div className="lg:col-span-4 space-y-2.5 max-h-[340px] lg:max-h-[650px] overflow-y-auto pr-1">
            {filtered.map((o) => {
              const isSelected = Number(o.id) === Number(selectedOrder?.id);
              const pinned = o.customer_lat !== null && o.customer_lat !== undefined;
              return (
                <button
                  key={String(o.id)}
                  type="button"
                  onClick={() => {
                    stopLiveGps();
                    setSelectedOrderId(Number(o.id));
                  }}
                  className={`w-full text-left p-3.5 rounded-xl border transition-colors text-xs space-y-1.5 ${
                    isSelected
                      ? 'bg-[#101B16] border-[#00B14F] ring-1 ring-[#00B14F]/40'
                      : 'bg-[#0F131C] border-white/10 hover:border-white/25'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-white">{String(o.order_number)}</span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                        o.order_status === 'Delivered'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : o.order_status === 'Out for Delivery'
                          ? 'bg-[#00B14F]/20 text-[#4ADE80]'
                          : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      {String(o.order_status)}
                    </span>
                  </div>
                  <p className="text-white font-medium truncate">{String(o.customer_name)}</p>
                  <p className="text-slate-400 truncate">
                    {String(o.shipping_address)}, {String(o.city)}
                  </p>
                  <div className="flex items-center justify-between pt-1 text-[11px]">
                    <span className={pinned ? 'text-emerald-400' : 'text-amber-300'}>
                      {pinned ? 'GPS Drop-off Pinned' : 'Approximate City Pin'}
                    </span>
                    <span className="font-mono text-slate-300">{formatPHP(Number(o.total_centavos))}</span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Grab-style Interactive Staff Map & Controls */}
          {selectedOrder && (
            <div className="lg:col-span-8 space-y-4 min-w-0">
              <GrabStyleTrackingMap
                mode="staff"
                orderNumber={String(selectedOrder.order_number)}
                orderStatus={String(selectedOrder.order_status)}
                customerName={String(selectedOrder.customer_name || 'Customer')}
                customerAddress={`${String(selectedOrder.shipping_address || '')}, ${String(selectedOrder.city || '')}, ${String(selectedOrder.province || '')} ${String(selectedOrder.postal_code || '')}`}
                customerPhone={String(selectedOrder.customer_phone || '')}
                customerCoords={activeCustomerCoords}
                riderCoords={activeRiderCoords}
                riderName={riderName}
                riderPhone={riderPhone}
                riderStatus={riderStatus}
                riderUpdatedAt={
                  selectedOrder.rider_updated_at ? String(selectedOrder.rider_updated_at) : null
                }
                onMapClickRiderPosition={(coords) => {
                  void pushLocationUpdate(Number(selectedOrder.id), {
                    riderLat: Number(coords.lat.toFixed(6)),
                    riderLng: Number(coords.lng.toFixed(6)),
                    riderName: riderName.trim() || riderDefaultName || 'DTB Rider',
                    riderPhone: riderPhone.trim(),
                    riderStatus,
                    orderStatus:
                      riderStatus === 'Delivered'
                        ? 'Delivered'
                        : riderStatus === 'Out for Delivery' || riderStatus === 'Arriving Soon'
                        ? 'Out for Delivery'
                        : undefined,
                  });
                }}
                onRoutePathReady={(pts) => {
                  routePointsRef.current = pts;
                }}
              />

              {/* Staff / Rider Broadcast Controls */}
              <div className="bg-[#0F131C] border border-white/10 rounded-xl p-4 sm:p-5 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-white">Rider Dispatch & GPS Controls</p>
                  {!hasCustomerGps && (
                    <button
                      type="button"
                      onClick={handleGeocodeCustomer}
                      disabled={geocodingCustomer}
                      className="px-3 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-300 hover:bg-amber-500/25 inline-flex items-center gap-1.5 font-medium"
                    >
                      <MapPin className="w-3 h-3" />
                      {geocodingCustomer ? 'Locating Address...' : 'Pin Customer Address on Map'}
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-slate-400 mb-1">Rider Name</label>
                    <input
                      type="text"
                      value={riderName}
                      onChange={(e) => setRiderName(e.target.value)}
                      placeholder="Rider full name"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Rider Contact #</label>
                    <input
                      type="text"
                      value={riderPhone}
                      onChange={(e) => setRiderPhone(e.target.value)}
                      placeholder="+63 9XX XXX XXXX"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Delivery Stage</label>
                    <select
                      value={riderStatus}
                      onChange={(e) => setRiderStatus(e.target.value)}
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-white"
                    >
                      {RIDER_DISPATCH_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={toggleLiveGps}
                    className={`px-3.5 py-2 rounded-lg font-semibold inline-flex items-center gap-1.5 transition-colors ${
                      liveGpsActive
                        ? 'bg-red-500/20 border border-red-500/50 text-red-300 hover:bg-red-500/30'
                        : 'bg-[#00B14F] text-white hover:bg-[#009A44]'
                    }`}
                  >
                    <LocateFixed className={`w-3 h-3 ${liveGpsActive ? 'animate-pulse' : ''}`} />
                    {liveGpsActive ? 'Stop Live GPS Broadcast' : 'Broadcast My GPS'}
                  </button>

                  <button
                    type="button"
                    onClick={stepAlongRoute}
                    disabled={savingLocation}
                    className="px-3.5 py-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 font-medium inline-flex items-center gap-1.5"
                  >
                    <Navigation className="w-3 h-3" />
                    Step Rider Along Route
                  </button>

                  <button
                    type="button"
                    onClick={() => setAutoSimActive((v) => !v)}
                    className={`px-3.5 py-2 rounded-lg border font-medium inline-flex items-center gap-1.5 ${
                      autoSimActive
                        ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                        : 'border-white/15 text-slate-200 hover:bg-white/5'
                    }`}
                  >
                    {autoSimActive ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                    {autoSimActive ? 'Stop Auto-Move' : 'Auto-Move Along Route'}
                  </button>

                  <button
                    type="button"
                    disabled={savingLocation}
                    onClick={() =>
                      void pushLocationUpdate(Number(selectedOrder.id), {
                        riderName: riderName.trim() || riderDefaultName || 'DTB Rider',
                        riderPhone: riderPhone.trim(),
                        riderStatus,
                        riderLat: activeRiderCoords?.lat ?? STORE_ORIGIN.lat,
                        riderLng: activeRiderCoords?.lng ?? STORE_ORIGIN.lng,
                        orderStatus:
                          riderStatus === 'Delivered'
                            ? 'Delivered'
                            : riderStatus === 'Out for Delivery' || riderStatus === 'Arriving Soon'
                            ? 'Out for Delivery'
                            : undefined,
                      })
                    }
                    className="w-full sm:w-auto px-3.5 py-2 rounded-lg bg-[#0088FF] text-white font-semibold hover:bg-[#0073DB] disabled:opacity-50 sm:ml-auto"
                  >
                    {savingLocation ? 'Saving...' : 'Save Rider Status'}
                  </button>
                </div>
              </div>
            </div>
          )}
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
        <div className="lg:col-span-7 space-y-3">
          {/* Mobile Stacked Inventory Cards (No Side-Swipe) */}
          <div className="md:hidden space-y-2.5">
            {filtered.length === 0 ? (
              <div className="bg-[#0F131C] border border-white/10 rounded-xl p-6 text-center text-xs text-slate-400">
                No products in inventory yet.
              </div>
            ) : (
              filtered.map((s) => (
                <div
                  key={String(s.id)}
                  className="bg-[#0F131C] border border-white/10 rounded-xl p-4 space-y-2 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-mono text-[11px] text-slate-400">{String(s.sku)}</p>
                      <p className="text-white font-semibold truncate">{String(s.name)}</p>
                    </div>
                    <span
                      className={`font-mono font-bold tabular-nums shrink-0 ${
                        Number(s.stock_qty) <= Number(s.low_stock_threshold)
                          ? 'text-amber-400'
                          : 'text-emerald-400'
                      }`}
                    >
                      {String(s.stock_qty)} in stock
                    </span>
                  </div>
                  <div className="flex items-center justify-between pt-2 border-t border-white/8">
                    <span className="font-mono text-slate-300">
                      {formatPHP(Number(s.sale_price_centavos ?? s.price_centavos ?? 0))} · {String(s.status)}
                    </span>
                    {canAdjust && (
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
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Desktop Inventory Table */}
          <div className="hidden md:block bg-[#0F131C] border border-white/10 rounded-xl overflow-x-auto">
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
          <h2 className="font-display text-2xl font-bold text-white">Payment Verification</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Verify pending GCash, BPI, Cash on Delivery, Cash Payment, or PayMongo orders. Refunds and exports are restricted to Store Admin.
          </p>
        </div>
        <span className="text-xs font-mono text-emerald-400">
          Direct Store Accounts + {data.paymongoConfigured ? 'PayMongo Live/Test Active' : 'COD & Cash Ready'}
        </span>
      </div>

      {/* Mobile Stacked Payment Cards */}
      <div className="md:hidden space-y-2.5">
        {data.transactions.map((t) => {
          let meta: { paymentReference?: string } = {};
          try {
            meta = JSON.parse(String(t.raw_metadata_json || '{}'));
          } catch {
            meta = {};
          }
          return (
            <div
              key={String(t.id)}
              className="bg-[#0F131C] border border-white/10 rounded-xl p-4 space-y-2 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-mono text-white font-semibold">{String(t.order_number)}</p>
                  <p className="text-slate-300 truncate">{String(t.customer_name)}</p>
                  <p className="font-mono text-[11px] text-slate-400 truncate">
                    {String(t.transaction_ref)}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className="font-mono font-bold text-white">{formatPHP(Number(t.amount_centavos))}</p>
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
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/8">
                <div>
                  <span className="text-slate-200">{String(t.payment_method)}</span>
                  {meta.paymentReference && (
                    <span className="ml-2 font-mono text-[11px] text-emerald-400">
                      Ref: {meta.paymentReference}
                    </span>
                  )}
                </div>
                {t.status === 'Pending' ? (
                  <button
                    onClick={() => handleVerify(Number(t.id))}
                    className="px-2.5 py-1.5 rounded border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10"
                  >
                    {t.checkout_session_id ? 'Verify PayMongo' : 'Confirm Paid'}
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3" />
                    Checked
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Desktop Payment Table */}
      <div className="hidden md:block bg-[#0F131C] border border-white/10 rounded-xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 text-slate-400">
            <tr>
              <th className="py-3 px-4">Transaction Ref</th>
              <th className="py-3 px-4">Order #</th>
              <th className="py-3 px-4">Customer</th>
              <th className="py-3 px-4">Method & Ref #</th>
              <th className="py-3 px-4">Amount</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/8">
            {data.transactions.map((t) => {
              let meta: { paymentReference?: string } = {};
              try {
                meta = JSON.parse(String(t.raw_metadata_json || '{}'));
              } catch {
                meta = {};
              }
              return (
                <tr key={String(t.id)}>
                  <td className="py-3 px-4 font-mono text-slate-300">{String(t.transaction_ref)}</td>
                  <td className="py-3 px-4 font-mono text-white">{String(t.order_number)}</td>
                  <td className="py-3 px-4 text-slate-200">{String(t.customer_name)}</td>
                  <td className="py-3 px-4">
                    <p className="text-white">{String(t.payment_method)}</p>
                    {meta.paymentReference && (
                      <p className="text-[11px] font-mono text-emerald-400 mt-0.5">
                        Ref: {meta.paymentReference}
                      </p>
                    )}
                  </td>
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
                        {t.checkout_session_id ? 'Verify PayMongo' : 'Confirm Paid'}
                      </button>
                    ) : (
                      <span className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" />
                        Checked
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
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
              <div className="flex flex-wrap items-center gap-2 shrink-0">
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

function StaffSettingsModule({ user }: { user: UserSession }) {
  const { notify } = useApp();
  const { firebaseUser, loginWithGoogle, syncOwnStaffAccountToCloud } = useFirebase();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [saving, setSaving] = useState(false);
  const [connectingCloud, setConnectingCloud] = useState(false);
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');

  const cloudSyncConnected = Boolean(
    firebaseUser?.emailVerified && firebaseUser.email?.toLowerCase() === user.email.toLowerCase()
  );

  const handleConnectStaffCloudSync = async () => {
    if (connectingCloud) return;
    setConnectingCloud(true);
    try {
      const fbUser = await loginWithGoogle();
      if ((fbUser.email || '').trim().toLowerCase() !== user.email.toLowerCase()) {
        notify(`Please select your Staff Gmail (${user.email}) to sync with the database.`, 'error');
        return;
      }
      const meRes = await apiFetch<{ staffSnapshot?: string; user?: UserSession }>('/api/auth/me');
      if (meRes.staffSnapshot) {
        const targetUser = meRes.user || user;
        saveStaffSelfSnapshot(targetUser, meRes.staffSnapshot);
        await syncOwnStaffAccountToCloud(
          {
            fullName: targetUser.fullName,
            username: targetUser.username,
            email: targetUser.email,
            role: targetUser.role,
            staffSnapshot: meRes.staffSnapshot,
          },
          fbUser
        ).catch(() => false);
      }
      notify('Staff Google Cloud Database Sync connected!', 'success');
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Google Cloud Sync cancelled.', 'error');
    } finally {
      setConnectingCloud(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setFormError('');
    setFormSuccess('');

    if (newPassword.length < 8) {
      const msg = 'New password must be at least 8 characters long.';
      setFormError(msg);
      notify(msg, 'error');
      return;
    }

    if (newPassword !== confirmPassword) {
      const msg = 'New password and confirm password do not match.';
      setFormError(msg);
      notify(msg, 'error');
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch<{
        message?: string;
        user?: UserSession;
        staffSnapshot?: string;
      }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: currentPassword || undefined,
          newPassword,
        }),
      });
      const targetUser = res.user || user;
      if (res.staffSnapshot && targetUser) {
        saveStaffSelfSnapshot(targetUser, res.staffSnapshot);
        if (cloudSyncConnected) {
          await syncOwnStaffAccountToCloud({
            fullName: targetUser.fullName,
            username: targetUser.username,
            email: targetUser.email,
            role: targetUser.role,
            staffSnapshot: res.staffSnapshot,
          }).catch(() => false);
        }
      }
      const successMsg =
        res.message ||
        'Staff password updated permanently! You can now sign in with your new password anytime.';
      setFormSuccess(successMsg);
      notify(successMsg, 'success');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to update password.';
      setFormError(msg);
      notify(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h2 className="font-display text-2xl font-bold text-white">Staff Account Settings</h2>
        <p className="text-xs text-slate-400 mt-0.5">
          View your verified Staff account details and update your Store Portal password anytime.
        </p>
      </div>

      {/* Staff Account Summary */}
      <div className="bg-[#0F131C] border border-white/10 rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-400">
            <UserCheck className="w-4 h-4" />
            Permanent Staff Profile
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-emerald-300 inline-flex items-center gap-1">
              <MailCheck className="w-3.5 h-3.5" />
              Connected Gmail Verified
            </span>
            {cloudSyncConnected ? (
              <span className="px-2.5 py-1 rounded border border-emerald-500/35 bg-emerald-500/10 text-[11px] font-medium text-emerald-300">
                Firestore DB Synced
              </span>
            ) : (
              <button
                type="button"
                disabled={connectingCloud}
                onClick={handleConnectStaffCloudSync}
                className="px-2.5 py-1 rounded border border-[#0088FF]/45 bg-[#0088FF]/10 text-[11px] font-medium text-[#70BEFF] hover:bg-[#0088FF]/20 disabled:opacity-50"
              >
                {connectingCloud ? 'Connecting...' : 'Connect Cloud DB Sync'}
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="p-3 rounded-lg bg-[#07090E] border border-white/8">
            <p className="text-slate-400">Full Name</p>
            <p className="text-white font-semibold mt-0.5">{user.fullName}</p>
          </div>
          <div className="p-3 rounded-lg bg-[#07090E] border border-white/8">
            <p className="text-slate-400">Staff Username</p>
            <p className="text-emerald-400 font-mono font-semibold mt-0.5">
              @{user.username || 'staff'}
            </p>
          </div>
          <div className="p-3 rounded-lg bg-[#07090E] border border-white/8">
            <p className="text-slate-400">Verified Gmail Address</p>
            <p className="text-slate-200 font-mono mt-0.5 break-all">{user.email}</p>
          </div>
          <div className="p-3 rounded-lg bg-[#07090E] border border-white/8">
            <p className="text-slate-400">Portal Access Role</p>
            <p className="text-white font-medium mt-0.5">{user.role}</p>
          </div>
        </div>
      </div>

      {/* Change Password Card */}
      <form
        onSubmit={handleChangePassword}
        className="bg-[#0F131C] border border-emerald-500/25 rounded-xl p-5 sm:p-6 space-y-5"
      >
        <div className="space-y-1">
          <div className="inline-flex items-center gap-2 text-sm font-semibold text-white">
            <KeyRound className="w-4 h-4 text-emerald-400" />
            Change Staff Password
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Set or update the password you use with your username or Gmail on{' '}
            <span className="font-mono text-slate-300">/staff/login</span>. If you signed in with Google Gmail, you can leave Current Password blank.
          </p>
        </div>

        {formError && (
          <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/35 text-xs text-red-200">
            {formError}
          </div>
        )}

        {formSuccess && (
          <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/35 text-xs text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{formSuccess}</span>
          </div>
        )}

        <div className="space-y-4 text-xs">
          <div className="max-w-md">
            <label className="block text-slate-300 mb-1">
              Current Password <span className="text-slate-500">(optional if signed in via Google)</span>
            </label>
            <div className="relative">
              <input
                type={showCurrentPw ? 'text' : 'password'}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Enter current password"
                className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-10 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-400"
              />
              <button
                type="button"
                onClick={() => setShowCurrentPw((v) => !v)}
                aria-label={showCurrentPw ? 'Hide current password' : 'Show current password'}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
              >
                {showCurrentPw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-slate-300 mb-1">
                New Password (min. 8 characters) *
              </label>
              <div className="relative">
                <input
                  type={showNewPw ? 'text' : 'password'}
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Min. 8 characters"
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-10 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-400"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPw((v) => !v)}
                  aria-label={showNewPw ? 'Hide new password' : 'Show new password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                >
                  {showNewPw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-slate-300 mb-1">Confirm New Password *</label>
              <div className="relative">
                <input
                  type={showConfirmPw ? 'text' : 'password'}
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repeat new password"
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-10 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-400"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPw((v) => !v)}
                  aria-label={showConfirmPw ? 'Hide confirm password' : 'Show confirm password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                >
                  {showConfirmPw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>
          </div>

          {confirmPassword.length > 0 && (
            <p
              className={`text-[11px] font-medium ${
                newPassword === confirmPassword ? 'text-emerald-400' : 'text-red-400'
              }`}
            >
              {newPassword === confirmPassword
                ? 'Passwords match'
                : 'Passwords do not match — click the eye icon to check'}
            </p>
          )}
        </div>

        <div className="pt-1 flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500 disabled:opacity-50 inline-flex items-center gap-2"
          >
            <KeyRound className="w-3.5 h-3.5" />
            {saving ? 'Updating Password...' : 'Save New Password'}
          </button>
        </div>
      </form>
    </div>
  );
}
