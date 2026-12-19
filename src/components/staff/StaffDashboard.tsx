import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Bike,
  CheckCircle2,
  ClipboardList,
  CloudOff,
  CreditCard,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Landmark,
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
import { useFirebase, type CloudOrderRecord } from '../../context/FirebaseContext.tsx';
import { apiFetch, formatPHP, isQuotaExceededError } from '../../lib/api.ts';
import { GooglePopupBlockedError, isGoogleAuthInEmbeddedFrame } from '../../lib/firebase.ts';
import { findStaffSelfSnapshot, saveStaffSelfSnapshot } from '../../lib/staffVault.ts';
import {
  clearAdminProductDirty,
  clearAdminStockOverride,
  clearLocalStockOverride,
  deriveProductDocId,
  getAdminProductDirtyMap,
  getAdminStockOverrides,
  getCatalogDeletedMap,
  markAdminProductDirty,
  pickLatestCloudBySku,
  setAdminStockOverride,
  upsertAdminCatalogVault,
} from '../../lib/storeVault.ts';
import { broadcastLiveSync } from '../../lib/liveBroadcast.ts';
import { BrandLogoMark } from '../BrandMark.tsx';
import { PushNotificationControl } from '../PWAControls.tsx';
import {
  dispatchGmpQuotaExceeded,
  GrabStyleTrackingMap,
} from '../maps/DeliveryTrackingMap.tsx';
import {
  detectAddressLandmark,
  resolveFallbackLocationPoint,
  STORE_ORIGIN,
} from '../../shared/shipping.ts';
import { StaffLoginPage } from './StaffLoginPage.tsx';
import type { OrderStatus, UserSession } from '../../shared/types.ts';

type StaffTab = 'operations' | 'orders' | 'tracking' | 'inventory' | 'payments' | 'inquiries' | 'settings';

const STAFF_ROLES = ['Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff'];

function parseCloudItemsJson(itemsJson?: string): Record<string, unknown>[] {
  if (!itemsJson) return [];
  try {
    const parsed = JSON.parse(itemsJson);
    return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
  } catch {
    return [];
  }
}

function getOrderItemsPreview(o: Record<string, unknown>): string {
  const items = Array.isArray(o.items) ? (o.items as Record<string, unknown>[]) : [];
  if (items.length > 0) {
    return items
      .map((i) => `${Number(i.quantity || 1)}x ${String(i.product_name || 'Item')}`)
      .join(', ');
  }
  return String(o.items_summary || o.itemsSummary || 'Hardware Order');
}

function mergeStaffOrdersWithCloud(
  sqlOrders: Record<string, unknown>[],
  cloudOrders: CloudOrderRecord[]
): Record<string, unknown>[] {
  const byNumber = new Map<string, Record<string, unknown>>();
  for (const row of sqlOrders) {
    const num = String(row.order_number || '').trim().toUpperCase();
    if (!num) continue;
    const cLat =
      row.customer_lat !== null && row.customer_lat !== undefined && Number.isFinite(Number(row.customer_lat))
        ? Number(row.customer_lat)
        : null;
    const cLng =
      row.customer_lng !== null && row.customer_lng !== undefined && Number.isFinite(Number(row.customer_lng))
        ? Number(row.customer_lng)
        : null;
    const landmark =
      String(row.landmark_label || '').trim() ||
      detectAddressLandmark({
        shippingAddress: String(row.shipping_address || ''),
        city: String(row.city || ''),
        province: String(row.province || ''),
        postalCode: String(row.postal_code || ''),
        lat: cLat,
        lng: cLng,
      });
    byNumber.set(num, { ...row, landmark_label: landmark });
  }

  for (const c of cloudOrders) {
    const num = String(c.orderNumber || '').trim().toUpperCase();
    if (!num) continue;
    const existing = byNumber.get(num);
    const parsedItems = parseCloudItemsJson(c.itemsJson);
    if (existing) {
      const sqlUpdated = String(existing.rider_updated_at || '');
      const cloudNewer = c.riderUpdatedAt && (!sqlUpdated || c.riderUpdatedAt > sqlUpdated);
      byNumber.set(num, {
        ...existing,
        landmark_label: c.landmarkLabel || existing.landmark_label || '',
        customer_lat: existing.customer_lat ?? (c.hasCustomerCoords ? c.customerLat : null),
        customer_lng: existing.customer_lng ?? (c.hasCustomerCoords ? c.customerLng : null),
        rider_lat: cloudNewer && c.hasRiderCoords ? c.riderLat : existing.rider_lat ?? (c.hasRiderCoords ? c.riderLat : null),
        rider_lng: cloudNewer && c.hasRiderCoords ? c.riderLng : existing.rider_lng ?? (c.hasRiderCoords ? c.riderLng : null),
        rider_name: cloudNewer && c.riderName ? c.riderName : existing.rider_name || c.riderName,
        rider_phone: cloudNewer && c.riderPhone ? c.riderPhone : existing.rider_phone || c.riderPhone,
        rider_status: cloudNewer && c.riderStatus ? c.riderStatus : existing.rider_status || c.riderStatus,
        rider_updated_at: cloudNewer ? c.riderUpdatedAt : existing.rider_updated_at || c.riderUpdatedAt,
        order_status: cloudNewer && c.orderStatus ? c.orderStatus : existing.order_status,
        carrier: existing.carrier || c.carrier,
        tracking_number: existing.tracking_number || c.trackingNumber,
        items:
          Array.isArray(existing.items) && existing.items.length > 0 ? existing.items : parsedItems,
      });
    } else {
      byNumber.set(num, {
        id: 0,
        is_cloud_only: true,
        order_number: num,
        customer_name: c.customerName,
        customer_email: c.customerEmail,
        customer_phone: c.customerPhone,
        shipping_address: c.shippingAddress,
        city: c.city,
        province: c.province,
        postal_code: c.postalCode,
        landmark_label:
          c.landmarkLabel ||
          detectAddressLandmark({
            shippingAddress: c.shippingAddress,
            city: c.city,
            province: c.province,
            postalCode: c.postalCode,
            lat: c.hasCustomerCoords ? c.customerLat : null,
            lng: c.hasCustomerCoords ? c.customerLng : null,
          }),
        order_notes: c.orderNotes,
        items_summary: c.itemsSummary,
        items: parsedItems,
        subtotal_centavos: c.subtotalCentavos,
        discount_centavos: c.discountCentavos,
        shipping_fee_centavos: c.shippingFeeCentavos,
        total_centavos: c.totalCentavos,
        order_status: c.orderStatus,
        payment_status: c.paymentStatus,
        payment_method: c.paymentMethod,
        shipping_method: c.shippingMethod,
        carrier: c.carrier,
        tracking_number: c.trackingNumber,
        estimated_delivery: c.estimatedDelivery,
        customer_lat: c.hasCustomerCoords ? c.customerLat : null,
        customer_lng: c.hasCustomerCoords ? c.customerLng : null,
        rider_lat: c.hasRiderCoords ? c.riderLat : null,
        rider_lng: c.hasRiderCoords ? c.riderLng : null,
        rider_heading: c.riderHeading,
        rider_name: c.riderName,
        rider_phone: c.riderPhone,
        rider_status: c.riderStatus,
        rider_updated_at: c.riderUpdatedAt,
        created_at: c.createdAtIso,
      });
    }
  }

  return Array.from(byNumber.values()).sort((a, b) =>
    String(b.created_at || '').localeCompare(String(a.created_at || ''))
  );
}

export function StaffDashboard() {
  const { user, authRestoring, logoutSession, navigate, notify } = useApp();
  const {
    firebaseUser,
    isActiveCloudStaff,
    isBootstrapAdmin,
    loginWithGoogle,
    loginWithGoogleRedirect,
    syncOwnStaffAccountToCloud,
  } = useFirebase();
  const [activeTab, setActiveTab] = useState<StaffTab>('operations');
  const [focusedTrackingOrderNumber, setFocusedTrackingOrderNumber] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<Record<string, unknown>[]>([]);
  const [deletingNotifs, setDeletingNotifs] = useState(false);
  const [connectingGoogleDb, setConnectingGoogleDb] = useState(false);
  const [staffPopupBlocked, setStaffPopupBlocked] = useState<{ inFrame: boolean; message: string } | null>(null);

  const cloudDbAuthorized = Boolean(
    firebaseUser?.emailVerified && (isActiveCloudStaff || isBootstrapAdmin)
  );

  useEffect(() => {
    const onCloudConnected = (ev: Event) => {
      const email = (ev as CustomEvent<{ email?: string }>).detail?.email || 'Google';
      notify(`Google Cloud Sync connected (${email}).`, 'success');
    };
    window.addEventListener('dtb:google-cloud-connected', onCloudConnected);
    return () => window.removeEventListener('dtb:google-cloud-connected', onCloudConnected);
  }, [notify]);

  const handleQuickConnectCloudDb = async () => {
    if (!user || connectingGoogleDb) return;
    setConnectingGoogleDb(true);
    setStaffPopupBlocked(null);
    try {
      const fbUser = await loginWithGoogle();
      if ((fbUser.email || '').trim().toLowerCase() !== user.email.toLowerCase()) {
        notify(`Please select your Staff Gmail (${user.email}) for Cloud DB Sync.`, 'error');
        return;
      }
      let snap = findStaffSelfSnapshot(user.email) || findStaffSelfSnapshot(user.username) || '';
      if (!snap) {
        try {
          const meRes = await apiFetch<{ staffSnapshot?: string; user?: UserSession }>('/api/auth/me');
          if (meRes.staffSnapshot) {
            snap = meRes.staffSnapshot;
            saveStaffSelfSnapshot(meRes.user || user, snap);
          }
        } catch {
          // fallback if backend auth lookup unavailable
        }
      }
      const synced = await syncOwnStaffAccountToCloud(
        {
          fullName: user.fullName,
          username: user.username,
          email: user.email,
          role: user.role,
          status: 'active',
          staffSnapshot: snap,
        },
        fbUser
      ).catch(() => false);
      if (synced) {
        notify('Staff Google Cloud DB Sync connected.', 'success');
      } else {
        notify(`Signed in with ${fbUser.email}, but Cloud DB authorization could not finish. Please refresh or check Staff Settings.`, 'error');
      }
    } catch (err: unknown) {
      if (err instanceof GooglePopupBlockedError) {
        setStaffPopupBlocked({ inFrame: err.inFrame, message: err.message });
      }
      notify(err instanceof Error ? err.message : 'Google Cloud DB connection cancelled.', 'error');
    } finally {
      setConnectingGoogleDb(false);
    }
  };

  useEffect(() => {
    if (!user || user.role === 'Customer') return;
    if (
      !firebaseUser?.emailVerified ||
      firebaseUser.email?.toLowerCase() !== user.email.toLowerCase() ||
      isActiveCloudStaff ||
      isBootstrapAdmin
    ) {
      return;
    }
    let cancelled = false;
    (async () => {
      let snap = findStaffSelfSnapshot(user.email) || findStaffSelfSnapshot(user.username) || '';
      if (!snap) {
        try {
          const meRes = await apiFetch<{ staffSnapshot?: string; user?: UserSession }>('/api/auth/me');
          if (meRes.staffSnapshot) {
            snap = meRes.staffSnapshot;
            saveStaffSelfSnapshot(meRes.user || user, snap);
          }
        } catch {
          // ignore
        }
      }
      if (!cancelled && snap) {
        await syncOwnStaffAccountToCloud(
          {
            fullName: user.fullName,
            username: user.username,
            email: user.email,
            role: user.role,
            status: 'active',
            staffSnapshot: snap,
          },
          firebaseUser
        ).catch(() => false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.email, user?.username, user?.fullName, user?.role, firebaseUser, isActiveCloudStaff, isBootstrapAdmin, syncOwnStaffAccountToCloud]);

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
          <Lock className="w-3.5 h-3.5 text-[#0088FF] mx-auto" />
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
        className={`fixed inset-y-0 left-0 z-40 h-dvh w-64 bg-[#0B0F17] border-r border-emerald-500/20 flex flex-col shrink-0 transition-transform lg:sticky lg:top-0 lg:h-dvh lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-11 px-4 border-b border-white/10 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <BrandLogoMark className="w-4 h-4" />
            <span className="font-display text-xs font-bold tracking-tight text-white">
              DTB STAFF PORTAL
            </span>
          </div>
          <button
            onClick={() => setSidebarOpen(false)}
            aria-label="Close staff menu"
            className="lg:hidden inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 text-[11px] font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
          >
            <X className="w-3 h-3" />
            <span>Close</span>
          </button>
        </div>

        <div className="px-3.5 py-2 border-b border-white/10 bg-[#0E141F] shrink-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-400">
            <UserCheck className="w-2.5 h-2.5 shrink-0" />
            <span>Staff Account</span>
          </div>
          <p className="text-xs text-white font-medium mt-0.5 truncate">{user.fullName}</p>
          <p className="text-[10px] text-slate-400 mt-0.5 truncate">
            Direct access: Inventory, Sales & Payments
          </p>
        </div>

        <nav className="flex-1 min-h-0 overflow-y-auto px-2.5 py-2 flex flex-col justify-start gap-0.5">
          {allowedNav.map((item) => (
            <button
              key={item.id}
              onClick={() => {
                setActiveTab(item.id);
                setSidebarOpen(false);
              }}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === item.id
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-300 hover:bg-white/5 hover:text-white'
              }`}
            >
              <item.icon className="w-3 h-3 shrink-0" />
              {item.label}
            </button>
          ))}

          <div className="mt-2.5 p-2.5 rounded-lg bg-[#07090E] border border-white/8 text-[10px] text-slate-400 space-y-0.5">
            <p className="font-semibold text-slate-300 inline-flex items-center gap-1">
              <Lock className="w-2.5 h-2.5 text-amber-400" />
              Admin-Only Controls
            </p>
            <p className="leading-snug">
              Pricing, deletion, refunds, exports & account removal are Admin-only.
            </p>
          </div>
        </nav>

        <div className="p-2.5 border-t border-white/10 space-y-1 shrink-0 bg-[#0B0F17]">
          <button
            onClick={() => {
              setSidebarOpen(false);
              navigate('/');
            }}
            className="w-full px-2.5 py-1.5 rounded-lg border border-white/15 bg-[#12161E] text-[11px] font-medium text-slate-200 hover:text-white hover:border-emerald-400/50 hover:bg-white/5 inline-flex items-center justify-center gap-1.5"
          >
            <ExternalLink className="w-2.5 h-2.5 text-emerald-400" />
            View Storefront
          </button>
          <button
            onClick={() => {
              logoutSession();
              navigate('/staff/login');
            }}
            className="w-full px-2.5 py-1.5 rounded-lg border border-red-500/25 bg-red-500/5 text-[11px] font-medium text-red-300 hover:bg-red-500/15 inline-flex items-center justify-center gap-1.5"
          >
            <LogOut className="w-2.5 h-2.5" />
            Log Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="min-h-12 py-1.5 px-3 sm:px-6 border-b border-white/10 bg-[#0A0D14] flex flex-wrap items-center justify-between gap-2 sticky top-0 z-30">
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => setSidebarOpen(true)}
              aria-label="Open staff menu"
              className="lg:hidden inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/15 bg-[#0F131C] text-xs font-medium text-slate-200 hover:text-white hover:bg-white/5 shrink-0 whitespace-nowrap"
            >
              <Menu className="w-3 h-3 shrink-0" />
              <span>Menu</span>
            </button>
            <div className="text-xs text-slate-400 truncate">
              Staff /{' '}
              <span className="text-white font-semibold capitalize">{activeTab}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {cloudDbAuthorized ? (
              <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 text-[11px] font-medium text-emerald-300">
                <MailCheck className="w-3 h-3 shrink-0" />
                Cloud DB Synced
              </span>
            ) : (
              <button
                type="button"
                disabled={connectingGoogleDb}
                onClick={() => void handleQuickConnectCloudDb()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-amber-500/45 bg-amber-500/10 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20 whitespace-nowrap disabled:opacity-50"
              >
                <MailCheck className="w-3 h-3 shrink-0" />
                {connectingGoogleDb ? 'Connecting...' : 'Connect Cloud DB'}
              </button>
            )}
            <div className="hidden md:block relative">
              <Search className="w-2.5 h-2.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search queue..."
                className="bg-[#0F131C] border border-white/12 rounded-lg pl-7 pr-3 py-1 text-xs text-white w-44 lg:w-52"
              />
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((v) => !v)}
                aria-label="Staff notifications"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-white/15 bg-[#0F131C] text-xs font-medium text-slate-200 hover:text-white hover:bg-white/5 whitespace-nowrap shrink-0"
              >
                <Bell className="w-3 h-3 text-emerald-400 shrink-0" />
                <span className="tabular-nums">
                  Alerts{unreadCount > 0 ? ` (${unreadCount})` : ''}
                </span>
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
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-500/25 text-[11px] font-medium text-red-300 hover:bg-red-500/10 shrink-0 disabled:opacity-40 whitespace-nowrap"
                            >
                              <Trash2 className="w-2.5 h-2.5 shrink-0" />
                              <span>Delete</span>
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
            <Search className="w-2.5 h-2.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search orders, tracking, or SKU..."
              className="w-full bg-[#0F131C] border border-white/12 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white"
            />
          </div>
        </div>

        <main className="flex-1 p-3 sm:p-5 lg:p-6 max-w-[1440px] w-full mx-auto min-w-0">
          {!cloudDbAuthorized && (
            <div className="mb-5 bg-[#0F131C] border border-amber-500/35 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <span className="text-amber-200">
                {staffPopupBlocked
                  ? staffPopupBlocked.message
                  : `Connect your Staff Gmail (${user.email}) with Google Cloud DB Sync to access all customer cloud orders and real-time updates across devices.`}
              </span>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {staffPopupBlocked && isGoogleAuthInEmbeddedFrame() ? (
                  <a
                    href={typeof window !== 'undefined' ? window.location.href : '/staff'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 rounded-lg bg-amber-500 text-[#07090E] font-bold hover:bg-amber-400 inline-flex items-center gap-1"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>Open in New Tab</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    disabled={connectingGoogleDb}
                    onClick={() => void loginWithGoogleRedirect().catch((err: unknown) => {
                      if (err instanceof GooglePopupBlockedError) {
                        setStaffPopupBlocked({ inFrame: err.inFrame, message: err.message });
                      }
                      notify(err instanceof Error ? err.message : 'Unable to start full-page sign-in.', 'error');
                    })}
                    className="px-3 py-1.5 rounded-lg border border-amber-400/50 bg-amber-500/15 text-amber-100 font-semibold hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    Use Full-Page Sign-In
                  </button>
                )}
                <button
                  type="button"
                  disabled={connectingGoogleDb}
                  onClick={() => void handleQuickConnectCloudDb()}
                  className="px-3.5 py-1.5 rounded-lg bg-[#0088FF] hover:bg-[#0073DB] text-white font-semibold disabled:opacity-50 shrink-0"
                >
                  {connectingGoogleDb ? 'Connecting...' : 'Connect Cloud DB Sync'}
                </button>
              </div>
            </div>
          )}
          {activeTab === 'operations' && (
            <StaffOverviewModule
              role={user.role}
              onNavigateTab={setActiveTab}
            />
          )}
          {activeTab === 'orders' && canOrders && (
            <StaffOrdersModule
              searchFilter={searchTerm}
              onTrackOrderOnMap={(orderNumber) => {
                setFocusedTrackingOrderNumber(orderNumber);
                setActiveTab('tracking');
              }}
            />
          )}
          {activeTab === 'tracking' && canOrders && (
            <StaffTrackingModule
              searchFilter={searchTerm}
              focusedOrderNumber={focusedTrackingOrderNumber}
              riderDefaultName={user.fullName}
              onOpenSettings={() => setActiveTab('settings')}
            />
          )}
          {activeTab === 'inventory' && (
            <StaffInventoryModule
              canAdjust={canAdjustInventory}
              searchFilter={searchTerm}
              onConnectCloudDb={handleQuickConnectCloudDb}
              connectingCloudDb={connectingGoogleDb}
            />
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
  const { cloudOrders, cloudCatalog, cloudPayments, cloudOperatorInquiries } = useFirebase();
  const [sqlData, setSqlData] = useState<{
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
    apiFetch<NonNullable<typeof sqlData>>('/api/staff/overview')
      .then(setSqlData)
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useLiveSync(['products', 'inventory', 'orders', 'payments', 'inquiries'], load);

  const data = React.useMemo(() => {
    const mergedActiveOrders = mergeStaffOrdersWithCloud(
      sqlData?.activeOrders || [],
      cloudOrders
    ).filter((o) => !['Delivered', 'Cancelled', 'Refunded'].includes(String(o.order_status || '')));

    const cloudBySkuStaff = new Map(cloudCatalog.map((c) => [c.sku.trim().toUpperCase(), c]));
    const lowStockMap = new Map<string, Record<string, unknown>>();
    for (const s of sqlData?.lowStockAlerts || []) {
      const skuKey = String(s.sku || s.id || s.name).trim().toUpperCase();
      const cloudMatch = cloudBySkuStaff.get(skuKey);
      const effectiveQty = cloudMatch ? Number(cloudMatch.stockQty) : Number(s.stock_qty ?? 0);
      if (effectiveQty <= 5) {
        lowStockMap.set(skuKey, { ...s, stock_qty: effectiveQty });
      }
    }
    for (const c of cloudCatalog) {
      const skuKey = c.sku.trim().toUpperCase();
      if (c.stockQty <= 5 && !lowStockMap.has(skuKey)) {
        lowStockMap.set(skuKey, {
          id: c.productId,
          name: c.name,
          sku: c.sku,
          stock_qty: c.stockQty,
        });
      }
    }
    const lowStockAlerts = Array.from(lowStockMap.values());

    const pendingOrdersCount =
      sqlData && sqlData.activeOrders.length >= cloudOrders.length
        ? sqlData.queue.pendingOrders
        : mergedActiveOrders.filter((o) =>
            ['Pending Payment', 'Paid', 'Processing', 'Preparing Order'].includes(String(o.order_status || ''))
          ).length;

    const readyCount =
      sqlData && sqlData.activeOrders.length >= cloudOrders.length
        ? sqlData.queue.readyForPickupOrders
        : mergedActiveOrders.filter((o) => String(o.order_status || '') === 'Ready for Pickup').length;

    const transitCount =
      sqlData && sqlData.activeOrders.length >= cloudOrders.length
        ? sqlData.queue.inTransitOrders
        : mergedActiveOrders.filter((o) =>
            ['Shipped', 'Out for Delivery'].includes(String(o.order_status || ''))
          ).length;

    const pendingPayCount =
      sqlData && sqlData.queue.pendingPayments > 0
        ? sqlData.queue.pendingPayments
        : cloudPayments.filter((p) => p.status === 'Pending').length;

    const openInqCount =
      sqlData && sqlData.queue.openInquiries > 0
        ? sqlData.queue.openInquiries
        : cloudOperatorInquiries.filter((i) => i.status !== 'Resolved').length;

    return {
      queue: {
        pendingOrders: pendingOrdersCount,
        readyForPickupOrders: readyCount,
        inTransitOrders: transitCount,
        lowStockCount: Math.max(sqlData?.queue.lowStockCount || 0, lowStockAlerts.length),
        pendingPayments: pendingPayCount,
        openInquiries: openInqCount,
      },
      activeOrders: mergedActiveOrders.slice(0, 12),
      lowStockAlerts,
    };
  }, [sqlData, cloudOrders, cloudCatalog, cloudPayments, cloudOperatorInquiries]);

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
          <RefreshCw className="w-2.5 h-2.5" />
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
                  key={String(o.order_number || o.id)}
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
              <AlertTriangle className="w-3 h-3 text-amber-400" />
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
              {data.lowStockAlerts.map((item, idx) => (
                <div
                  key={String(item.sku || item.id || idx)}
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
  onTrackOrderOnMap: (orderNumber: string) => void;
}) {
  const { notify } = useApp();
  const { cloudOrders, reconcileOrdersToCloud, updateCloudOrderTracking } = useFirebase();
  const [sqlOrders, setSqlOrders] = useState<Record<string, unknown>[]>([]);
  const [selectedOrderNumber, setSelectedOrderNumber] = useState<string | null>(null);
  const [carrier, setCarrier] = useState('');
  const [trackingNumber, setTrackingNumber] = useState('');

  const orders = React.useMemo(
    () => mergeStaffOrdersWithCloud(sqlOrders, cloudOrders),
    [sqlOrders, cloudOrders]
  );

  const selectedOrder = selectedOrderNumber
    ? orders.find((o) => String(o.order_number) === selectedOrderNumber) ?? null
    : null;

  const load = () => {
    apiFetch<Record<string, unknown>[]>('/api/staff/orders')
      .then((res) => {
        setSqlOrders(res);
        void reconcileOrdersToCloud(res).catch(() => {});
      })
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useLiveSync(['orders', 'payments'], load);

  const q = searchFilter.trim().toLowerCase();
  const filtered = orders.filter((o) => {
    if (!q) return true;
    return (
      String(o.order_number || '').toLowerCase().includes(q) ||
      String(o.customer_name || '').toLowerCase().includes(q) ||
      String(o.city || '').toLowerCase().includes(q) ||
      String(o.landmark_label || '').toLowerCase().includes(q) ||
      getOrderItemsPreview(o).toLowerCase().includes(q)
    );
  });

  const handleStatusUpdate = async (order: Record<string, unknown>, status: OrderStatus) => {
    const orderId = Number(order.id || 0);
    const orderNum = String(order.order_number || '');
    let sqlOk = false;
    try {
      await apiFetch(`/api/staff/orders/${orderId > 0 ? orderId : 0}/status`, {
        method: 'PUT',
        body: JSON.stringify({
          orderStatus: status,
          orderNumber: orderNum,
          fallbackOrder: order,
        }),
      });
      sqlOk = true;
    } catch {
      sqlOk = false;
    }
    const cloudOk = await updateCloudOrderTracking(orderNum, {
      orderStatus: status,
      fallbackOrder: order,
    });
    if (sqlOk || cloudOk) {
      setSqlOrders((prev) =>
        prev.map((row) =>
          String(row.order_number || '').toUpperCase() === orderNum.toUpperCase()
            ? { ...row, order_status: status }
            : row
        )
      );
      notify(`Order updated to ${status}.`, 'success');
      load();
      setSelectedOrderNumber(null);
    } else {
      notify('Unable to update order status.', 'error');
    }
  };

  const handleShippingSave = async (order: Record<string, unknown>) => {
    const orderId = Number(order.id || 0);
    const orderNum = String(order.order_number || '');
    let sqlOk = false;
    try {
      await apiFetch(`/api/staff/orders/${orderId > 0 ? orderId : 0}/shipping`, {
        method: 'PUT',
        body: JSON.stringify({
          carrier,
          trackingNumber,
          orderNumber: orderNum,
          fallbackOrder: order,
        }),
      });
      sqlOk = true;
    } catch {
      sqlOk = false;
    }
    const cloudOk = await updateCloudOrderTracking(orderNum, {
      carrier,
      trackingNumber,
      fallbackOrder: order,
    });
    if (sqlOk || cloudOk) {
      notify('Tracking details updated.', 'success');
      load();
    } else {
      notify('Unable to update tracking details.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-white">Orders & Fulfillment</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Click any customer order to inspect items, address landmark, and dispatch on the Live Map.
          </p>
        </div>
      </div>

      {/* Mobile, Tablet & Compact Laptop Stacked Cards */}
      <div className="xl:hidden grid grid-cols-1 md:grid-cols-2 gap-3">
        {filtered.map((o) => {
          const isDelivery = String(o.shipping_method) !== 'Store Pick Up';
          const itemsPreview = getOrderItemsPreview(o);
          return (
            <div
              key={String(o.order_number)}
              className="bg-[#0F131C] border border-white/10 rounded-xl p-4 space-y-3 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-white font-semibold truncate">{String(o.customer_name)}</p>
                  <p className="text-emerald-300 font-medium mt-0.5 line-clamp-2">{itemsPreview}</p>
                  {Boolean(o.landmark_label) && (
                    <p className="text-[11px] text-amber-300 mt-0.5 inline-flex items-center gap-1">
                      <Landmark className="w-2.5 h-2.5 shrink-0" />
                      {String(o.landmark_label)}
                    </p>
                  )}
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    {String(o.customer_phone)} · Ref: {String(o.order_number)}
                  </p>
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
                      onClick={() => onTrackOrderOnMap(String(o.order_number))}
                      className="px-2.5 py-1.5 rounded bg-[#00B14F]/15 border border-[#00B14F]/40 text-[#4ADE80] font-medium inline-flex items-center gap-1"
                    >
                      <Navigation className="w-2.5 h-2.5" />
                      Live Map
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setSelectedOrderNumber(String(o.order_number));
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
      <div className="hidden xl:block bg-[#0F131C] border border-white/10 rounded-xl overflow-hidden">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 text-slate-400">
            <tr>
              <th className="py-3 px-4">Customer & Landmark</th>
              <th className="py-3 px-4">Ordered Products</th>
              <th className="py-3 px-4">Fulfillment</th>
              <th className="py-3 px-4">Total</th>
              <th className="py-3 px-4">Payment</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4 text-right">Process</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/8">
            {filtered.map((o) => {
              const isDelivery = String(o.shipping_method) !== 'Store Pick Up';
              const itemsPreview = getOrderItemsPreview(o);
              return (
                <tr key={String(o.order_number)} className="hover:bg-white/[0.02]">
                  <td className="py-3 px-4 max-w-[230px]">
                    <p className="text-white font-semibold truncate">{String(o.customer_name)}</p>
                    <p className="text-[11px] text-slate-400 truncate">{String(o.customer_phone)}</p>
                    {Boolean(o.landmark_label) && (
                      <p className="text-[11px] text-amber-300 truncate inline-flex items-center gap-1 mt-0.5 max-w-full">
                        <Landmark className="w-2.5 h-2.5 shrink-0" />
                        <span className="truncate">{String(o.landmark_label)}</span>
                      </p>
                    )}
                  </td>
                  <td className="py-3 px-4 max-w-[260px]">
                    <p className="text-slate-100 font-medium line-clamp-2">{itemsPreview}</p>
                    <p className="text-[10px] font-mono text-slate-500 mt-0.5">{String(o.order_number)}</p>
                  </td>
                  <td className="py-3 px-4">
                    {!isDelivery ? (
                      <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                        <Store className="w-2.5 h-2.5" />
                        Store Pick Up
                      </span>
                    ) : (
                      <div>
                        <span className="inline-flex items-center gap-1 text-[#0088FF] font-medium">
                          <Truck className="w-2.5 h-2.5" />
                          Delivery
                        </span>
                        {Boolean(o.rider_name) && (
                          <p className="text-[11px] text-[#4ADE80] mt-0.5 truncate max-w-[140px]">
                            Rider: {String(o.rider_name)}
                          </p>
                        )}
                      </div>
                    )}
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
                        onClick={() => onTrackOrderOnMap(String(o.order_number))}
                        className="px-2.5 py-1 rounded bg-[#00B14F]/15 border border-[#00B14F]/40 text-[#4ADE80] hover:bg-[#00B14F]/25 inline-flex items-center gap-1"
                      >
                        <Navigation className="w-2.5 h-2.5" />
                        Live Map
                      </button>
                    )}
                    <button
                      onClick={() => {
                        setSelectedOrderNumber(String(o.order_number));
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
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-xl bg-[#0F131C] border border-white/15 rounded-xl p-4 sm:p-6 space-y-5 max-h-[92dvh] overflow-y-auto">
            <div className="flex items-start justify-between gap-2 border-b border-white/10 pb-3">
              <div className="min-w-0">
                <h3 className="font-display text-lg font-bold text-white break-words">
                  {String(selectedOrder.customer_name)}
                </h3>
                <p className="font-mono text-xs text-emerald-400 mt-0.5 break-all">
                  Ref: {String(selectedOrder.order_number)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedOrderNumber(null)}
                aria-label="Close order details"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
              >
                <X className="w-3 h-3" />
                <span>Close</span>
              </button>
            </div>

            <div className="text-xs text-slate-300 space-y-1.5 bg-[#07090E] border border-white/10 rounded-lg p-3.5">
              <p>
                Fulfillment:{' '}
                <strong className="text-white">
                  {String(selectedOrder.shipping_method || 'Door-to-Door Delivery')}
                </strong>{' '}
                · Contact: <span className="font-mono text-white">{String(selectedOrder.customer_phone)}</span>
              </p>
              <p>
                Address: {String(selectedOrder.shipping_address)}, {String(selectedOrder.city)},{' '}
                {String(selectedOrder.province)} {String(selectedOrder.postal_code)}
              </p>
              {Boolean(selectedOrder.landmark_label) && (
                <p className="text-emerald-300 inline-flex items-center gap-1.5 font-medium">
                  <Landmark className="w-3 h-3 text-emerald-400 shrink-0" />
                  Landmark: {String(selectedOrder.landmark_label)}
                </p>
              )}
              {Boolean(selectedOrder.order_notes) && (
                <p className="text-amber-300">Notes: {String(selectedOrder.order_notes)}</p>
              )}
            </div>

            <div className="bg-[#07090E] border border-white/10 rounded-lg p-3.5 space-y-1.5 text-xs">
              <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                Ordered Products
              </p>
              {((selectedOrder.items as Record<string, unknown>[]) || []).map((i, idx) => (
                <div key={String(i.id ?? idx)} className="flex justify-between gap-2">
                  <span className="text-slate-100">
                    {String(i.product_name)} × {String(i.quantity)}
                  </span>
                  <span className="font-mono text-white shrink-0">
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
                    onClick={() => void handleStatusUpdate(selectedOrder, st)}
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
              <div className="space-y-3 border-t border-white/10 pt-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-white">Courier & Live Tracking</p>
                  <button
                    type="button"
                    onClick={() => {
                      const num = String(selectedOrder.order_number);
                      setSelectedOrderNumber(null);
                      onTrackOrderOnMap(num);
                    }}
                    className="px-2.5 py-1 rounded bg-[#00B14F]/15 border border-[#00B14F]/40 text-[#4ADE80] text-[11px] font-semibold inline-flex items-center gap-1"
                  >
                    <Navigation className="w-2.5 h-2.5" />
                    Open Live Map
                  </button>
                </div>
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
                  onClick={() => void handleShippingSave(selectedOrder)}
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
  focusedOrderNumber,
  riderDefaultName,
  onOpenSettings,
}: {
  searchFilter: string;
  focusedOrderNumber: string | null;
  riderDefaultName: string;
  onOpenSettings: () => void;
}) {
  const { notify } = useApp();
  const {
    cloudOrders,
    reconcileOrdersToCloud,
    updateCloudOrderTracking,
    isActiveCloudStaff,
    isBootstrapAdmin,
  } = useFirebase();
  const [sqlOrders, setSqlOrders] = useState<Record<string, unknown>[]>([]);
  const [selectedOrderNumber, setSelectedOrderNumber] = useState<string | null>(focusedOrderNumber);
  const [riderName, setRiderName] = useState(riderDefaultName || 'DTB Rider');
  const [riderPhone, setRiderPhone] = useState('');
  const [riderStatus, setRiderStatus] = useState('Out for Delivery');
  const [pinClickTarget, setPinClickTarget] = useState<'rider' | 'customer'>('rider');
  const [liveGpsActive, setLiveGpsActive] = useState(false);
  const [autoSimActive, setAutoSimActive] = useState(false);
  const [geocodingCustomer, setGeocodingCustomer] = useState(false);
  const [savingLocation, setSavingLocation] = useState(false);

  const watchIdRef = useRef<number | null>(null);
  const routePointsRef = useRef<{ lat: number; lng: number }[]>([]);
  const simIndexRef = useRef(0);

  const orders = React.useMemo(
    () =>
      mergeStaffOrdersWithCloud(sqlOrders, cloudOrders).filter(
        (o) => String(o.shipping_method || '') !== 'Store Pick Up'
      ),
    [sqlOrders, cloudOrders]
  );

  const load = () => {
    apiFetch<Record<string, unknown>[]>('/api/staff/orders')
      .then((res) => {
        setSqlOrders(res);
        void reconcileOrdersToCloud(res).catch(() => {});
      })
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (focusedOrderNumber) {
      setSelectedOrderNumber(focusedOrderNumber);
    }
  }, [focusedOrderNumber]);

  useEffect(() => {
    if (orders.length === 0) return;
    setSelectedOrderNumber((prev) => {
      if (focusedOrderNumber && orders.some((o) => String(o.order_number) === focusedOrderNumber)) {
        return focusedOrderNumber;
      }
      if (prev && orders.some((o) => String(o.order_number) === prev)) {
        return prev;
      }
      const activeFirst =
        orders.find(
          (o) => !['Delivered', 'Cancelled', 'Refunded'].includes(String(o.order_status))
        ) || orders[0];
      return activeFirst ? String(activeFirst.order_number) : null;
    });
  }, [orders, focusedOrderNumber]);

  useLiveSync(['orders', 'payments'], load);

  const q = searchFilter.trim().toLowerCase();
  const filtered = orders.filter((o) => {
    if (!q) return true;
    return (
      String(o.order_number || '').toLowerCase().includes(q) ||
      String(o.customer_name || '').toLowerCase().includes(q) ||
      String(o.city || '').toLowerCase().includes(q) ||
      String(o.landmark_label || '').toLowerCase().includes(q) ||
      getOrderItemsPreview(o).toLowerCase().includes(q)
    );
  });

  const selectedOrder =
    filtered.find((o) => String(o.order_number) === selectedOrderNumber) ||
    orders.find((o) => String(o.order_number) === selectedOrderNumber) ||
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
  }, [selectedOrder?.order_number]);

  // Cleanup GPS watch on unmount
  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null && typeof navigator !== 'undefined' && 'geolocation' in navigator) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
    };
  }, []);

  const pushLocationUpdate = async (
    targetOrder: Record<string, unknown>,
    payload: {
      riderLat?: number;
      riderLng?: number;
      riderHeading?: number;
      riderName?: string;
      riderPhone?: string;
      riderStatus?: string;
      customerLat?: number;
      customerLng?: number;
      landmarkLabel?: string;
      orderStatus?: OrderStatus;
    },
    silent = false
  ) => {
    setSavingLocation(true);
    const orderId = Number(targetOrder.id || 0);
    const orderNumber = String(targetOrder.order_number || '');
    const nowIso = new Date().toISOString();
    let sqlOk = false;

    try {
      try {
        await apiFetch(`/api/staff/orders/${orderId > 0 ? orderId : 0}/location`, {
          method: 'PUT',
          body: JSON.stringify({
            ...payload,
            orderNumber,
            fallbackOrder: targetOrder,
          }),
        });
        sqlOk = true;
      } catch {
        sqlOk = false;
      }

      const cloudOk = await updateCloudOrderTracking(orderNumber, {
        riderLat: payload.riderLat ?? null,
        riderLng: payload.riderLng ?? null,
        riderHeading: payload.riderHeading ?? null,
        riderName: payload.riderName,
        riderPhone: payload.riderPhone,
        riderStatus: payload.riderStatus,
        customerLat: payload.customerLat ?? null,
        customerLng: payload.customerLng ?? null,
        landmarkLabel: payload.landmarkLabel,
        orderStatus: payload.orderStatus,
        riderUpdatedAt: nowIso,
        fallbackOrder: targetOrder,
      });

      if (!sqlOk && !cloudOk) {
        if (!silent) {
          notify('Unable to sync tracking update. Connect Cloud DB Sync in Staff Settings.', 'error');
        }
        return;
      }

      if (!silent) {
        notify('Live delivery tracking updated for customer & admin.', 'success');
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
    const snapshotOrder = selectedOrder;
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        void pushLocationUpdate(
          snapshotOrder,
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
    notify('Broadcasting live rider GPS to customer & admin maps.', 'success');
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
      void pushLocationUpdate(selectedOrder, {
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
      void pushLocationUpdate(selectedOrder, {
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
  }, [autoSimActive, selectedOrder?.order_number, riderName, riderPhone, riderStatus]);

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
      const res = await apiFetch<{
        lat: number;
        lng: number;
        formattedAddress: string;
        landmark?: string;
      }>('/api/maps/geocode', {
        method: 'POST',
        body: JSON.stringify({
          address: addrQuery,
          city: String(selectedOrder.city || ''),
          province: String(selectedOrder.province || ''),
          postalCode: String(selectedOrder.postal_code || ''),
        }),
      });
      const detectedLm =
        res.landmark ||
        detectAddressLandmark({
          shippingAddress: String(selectedOrder.shipping_address || ''),
          city: String(selectedOrder.city || ''),
          province: String(selectedOrder.province || ''),
          postalCode: String(selectedOrder.postal_code || ''),
          lat: res.lat,
          lng: res.lng,
        });
      await pushLocationUpdate(selectedOrder, {
        customerLat: res.lat,
        customerLng: res.lng,
        landmarkLabel: detectedLm,
      });
      notify(`Customer pin updated: ${detectedLm || res.formattedAddress}`, 'success');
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
    : { lat: STORE_ORIGIN.lat, lng: STORE_ORIGIN.lng, label: STORE_ORIGIN.city, isEstimated: true, landmark: '' };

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

  const activeLandmark = selectedOrder
    ? String(selectedOrder.landmark_label || '') ||
      detectAddressLandmark({
        shippingAddress: String(selectedOrder.shipping_address || ''),
        city: String(selectedOrder.city || ''),
        province: String(selectedOrder.province || ''),
        postalCode: String(selectedOrder.postal_code || ''),
        lat: activeCustomerCoords.lat,
        lng: activeCustomerCoords.lng,
      })
    : '';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-white flex items-center gap-2">
            <Bike className="w-3 h-3 text-[#00B14F]" />
            Grab-Style Live Delivery Tracking
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Track exact customer drop-off pins & landmarks and share real-time rider GPS straight to the customer and admin maps.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!isActiveCloudStaff && !isBootstrapAdmin && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="px-3 py-2 rounded-lg bg-[#0088FF]/15 border border-[#0088FF]/45 text-xs font-medium text-[#70BEFF] hover:bg-[#0088FF]/25"
            >
              Connect Cloud DB Sync in Settings →
            </button>
          )}
          <button
            type="button"
            onClick={load}
            className="px-3.5 py-2 rounded-lg border border-white/15 text-xs text-slate-200 hover:bg-white/5 inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-2.5 h-2.5" />
            Refresh Orders
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-10 text-center text-xs text-slate-400 space-y-2">
          <MapPin className="w-3 h-3 text-slate-500 mx-auto" />
          <p className="text-sm font-medium text-white">No Door-to-Door Delivery orders found</p>
          <p>When a customer places a delivery order, it will appear here for live rider dispatch.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Delivery Orders Selector */}
          <div className="lg:col-span-4 space-y-2 lg:max-h-[680px] lg:overflow-y-auto pr-0.5">
            {filtered.map((o) => {
              const isSelected = String(o.order_number) === String(selectedOrder?.order_number);
              const pinned = o.customer_lat !== null && o.customer_lat !== undefined;
              const lm =
                String(o.landmark_label || '') ||
                detectAddressLandmark({
                  shippingAddress: String(o.shipping_address || ''),
                  city: String(o.city || ''),
                  province: String(o.province || ''),
                });
              return (
                <button
                  key={String(o.order_number)}
                  type="button"
                  onClick={() => {
                    stopLiveGps();
                    setSelectedOrderNumber(String(o.order_number));
                  }}
                  className={`w-full text-left p-3.5 rounded-xl border transition-colors text-xs space-y-1.5 ${
                    isSelected
                      ? 'bg-[#101B16] border-[#00B14F] ring-1 ring-[#00B14F]/40'
                      : 'bg-[#0F131C] border-white/10 hover:border-white/25'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-white truncate">{String(o.customer_name)}</span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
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
                  <p className="text-emerald-300 font-medium line-clamp-2">{getOrderItemsPreview(o)}</p>
                  {lm && (
                    <p className="text-[11px] text-amber-300 truncate inline-flex items-center gap-1 max-w-full">
                      <Landmark className="w-2.5 h-2.5 shrink-0" />
                      <span className="truncate">{lm}</span>
                    </p>
                  )}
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
                landmarkLabel={activeLandmark}
                customerCoords={activeCustomerCoords}
                riderCoords={activeRiderCoords}
                riderName={riderName}
                riderPhone={riderPhone}
                riderStatus={riderStatus}
                riderUpdatedAt={
                  selectedOrder.rider_updated_at ? String(selectedOrder.rider_updated_at) : null
                }
                pinClickTarget={pinClickTarget}
                onMapClickRiderPosition={(coords) => {
                  void pushLocationUpdate(selectedOrder, {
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
                onMapClickCustomerPosition={(coords) => {
                  const nextLandmark = detectAddressLandmark({
                    shippingAddress: String(selectedOrder.shipping_address || ''),
                    city: String(selectedOrder.city || ''),
                    province: String(selectedOrder.province || ''),
                    postalCode: String(selectedOrder.postal_code || ''),
                    lat: coords.lat,
                    lng: coords.lng,
                  });
                  void pushLocationUpdate(selectedOrder, {
                    customerLat: Number(coords.lat.toFixed(6)),
                    customerLng: Number(coords.lng.toFixed(6)),
                    landmarkLabel: nextLandmark,
                  });
                }}
                onRoutePathReady={(pts) => {
                  routePointsRef.current = pts;
                }}
              />

              {/* Staff / Rider Broadcast Controls */}
              <div className="bg-[#0F131C] border border-white/10 rounded-xl p-4 sm:p-5 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-white">Rider Dispatch & GPS Controls</p>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Order items: <span className="text-slate-200">{getOrderItemsPreview(selectedOrder)}</span>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-lg border border-white/15 bg-[#07090E] p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setPinClickTarget('rider')}
                        className={`px-2.5 py-1 rounded ${
                          pinClickTarget === 'rider'
                            ? 'bg-[#00B14F] text-white font-semibold'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        Tap Map = Move Rider
                      </button>
                      <button
                        type="button"
                        onClick={() => setPinClickTarget('customer')}
                        className={`px-2.5 py-1 rounded ${
                          pinClickTarget === 'customer'
                            ? 'bg-amber-500 text-black font-semibold'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        Tap Map = Customer Pin
                      </button>
                    </div>
                    {!hasCustomerGps && (
                      <button
                        type="button"
                        onClick={handleGeocodeCustomer}
                        disabled={geocodingCustomer}
                        className="px-3 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-300 hover:bg-amber-500/25 inline-flex items-center gap-1.5 font-medium"
                      >
                        <MapPin className="w-2.5 h-2.5" />
                        {geocodingCustomer ? 'Locating Address...' : 'Pin Customer Address'}
                      </button>
                    )}
                  </div>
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
                    <LocateFixed className={`w-2.5 h-2.5 ${liveGpsActive ? 'animate-pulse' : ''}`} />
                    {liveGpsActive ? 'Stop Live GPS Broadcast' : 'Broadcast My GPS'}
                  </button>

                  <button
                    type="button"
                    onClick={stepAlongRoute}
                    disabled={savingLocation}
                    className="px-3.5 py-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 font-medium inline-flex items-center gap-1.5"
                  >
                    <Navigation className="w-2.5 h-2.5" />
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
                    {autoSimActive ? <Square className="w-2.5 h-2.5" /> : <Play className="w-2.5 h-2.5" />}
                    {autoSimActive ? 'Stop Auto-Move' : 'Auto-Move Along Route'}
                  </button>

                  <button
                    type="button"
                    disabled={savingLocation}
                    onClick={() =>
                      void pushLocationUpdate(selectedOrder, {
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
  onConnectCloudDb,
  connectingCloudDb,
}: {
  canAdjust: boolean;
  searchFilter: string;
  onConnectCloudDb?: () => Promise<void>;
  connectingCloudDb?: boolean;
}) {
  const { notify, user } = useApp();
  const {
    cloudCatalog,
    cloudCatalogLoaded,
    cloudInventoryLogs,
    adjustCatalogStockInCloud,
    isBootstrapAdmin,
    isActiveCloudStaff,
  } = useFirebase();
  const [sqlData, setSqlData] = useState<{
    stockList: Record<string, unknown>[];
    logs: Record<string, unknown>[];
  }>({ stockList: [], logs: [] });
  const [stockRevision, setStockRevision] = useState(0);
  const [productId, setProductId] = useState('');
  const [actionType, setActionType] = useState<'in' | 'out' | 'set'>('set');
  const [quantity, setQuantity] = useState('0');
  const [editTarget, setEditTarget] = useState<Record<string, unknown> | null>(null);
  const [modalAction, setModalAction] = useState<'in' | 'out' | 'set'>('set');
  const [modalQty, setModalQty] = useState('0');

  const data = React.useMemo(() => {
    const adminStockMap = getAdminStockOverrides();
    const deletedMap = getCatalogDeletedMap();
    const dirtyMap = getAdminProductDirtyMap();
    const cloudBySku = pickLatestCloudBySku(cloudCatalog);

    const bySku = new Map<string, Record<string, unknown>>();
    for (const s of sqlData.stockList) {
      const sku = String(s.sku || '').trim().toUpperCase();
      if (!sku) continue;
      const docKey = deriveProductDocId(String(s.id ?? sku));
      const skuKey = `sku_${deriveProductDocId(sku)}`;
      if (docKey in deletedMap || skuKey in deletedMap) continue;
      const cloudMatch = cloudBySku.get(sku);
      const hasDirty = Boolean(
        sku in dirtyMap &&
          (!cloudMatch?.updatedAtMs || dirtyMap[sku] >= cloudMatch.updatedAtMs)
      );
      if (cloudCatalogLoaded && cloudCatalog.length > 0 && !cloudMatch && !hasDirty) {
        continue;
      }
      bySku.set(sku, s);
    }

    for (const c of cloudCatalog) {
      const sku = c.sku.trim().toUpperCase();
      if (!sku) continue;
      const docKey = deriveProductDocId(c.productId || c.id);
      const skuKey = `sku_${deriveProductDocId(sku)}`;
      if (docKey in deletedMap || skuKey in deletedMap) continue;

      const existingSql = bySku.get(sku);
      const hasDirty = Boolean(
        sku in dirtyMap && (!c.updatedAtMs || dirtyMap[sku] >= c.updatedAtMs)
      );

      if (existingSql && hasDirty) {
        bySku.set(sku, {
          ...existingSql,
          cloud_product: c,
        });
        continue;
      }

      if (existingSql) {
        bySku.set(sku, {
          ...existingSql,
          name: c.name || existingSql.name,
          category_id: c.categoryId || existingSql.category_id || 1,
          category_name: c.categoryName || existingSql.category_name || 'Hardware',
          brand_id: c.brandId || existingSql.brand_id || 1,
          brand_name: c.brandName || existingSql.brand_name || 'Davao Tech Bargain',
          price_centavos: c.priceCentavos > 0 ? c.priceCentavos : existingSql.price_centavos,
          sale_price_centavos: c.salePriceCentavos > 0 ? c.salePriceCentavos : null,
          stock_qty: c.stockQty,
          status: c.status,
          primary_image: c.primaryImageUrl || existingSql.primary_image,
          cloud_product: c,
        });
        continue;
      }
      const numericId = Number(c.productId);
      bySku.set(sku, {
        id: Number.isFinite(numericId) && numericId > 0 ? numericId : c.productId,
        sku: c.sku,
        name: c.name,
        category_id: c.categoryId || 1,
        category_name: c.categoryName || 'Hardware',
        brand_id: c.brandId || 1,
        brand_name: c.brandName || 'Davao Tech Bargain',
        price_centavos: c.priceCentavos,
        sale_price_centavos: c.salePriceCentavos > 0 ? c.salePriceCentavos : null,
        stock_qty: c.stockQty,
        low_stock_threshold: 5,
        status: c.status,
        primary_image: c.primaryImageUrl,
        cloud_product: c,
      });
    }

    for (const [skuKey, entry] of bySku.entries()) {
      const ovr = adminStockMap[skuKey];
      const cloudTs = cloudBySku.get(skuKey)?.updatedAtMs || 0;
      if (!ovr || (cloudTs > 0 && ovr.updatedAt < cloudTs)) continue;
      const curStatus = String(entry.status || 'Active');
      bySku.set(skuKey, {
        ...entry,
        stock_qty: ovr.stockQty,
        status:
          curStatus === 'Inactive'
            ? 'Inactive'
            : ovr.stockQty <= 0
            ? 'Out of Stock'
            : 'Active',
      });
    }

    const mergedLogs: Record<string, unknown>[] = [...sqlData.logs];
    const seenLogKeys = new Set(
      sqlData.logs.map(
        (l) => `${String(l.sku || '')}:${String(l.new_stock || '')}:${String(l.created_at || '').slice(0, 16)}`
      )
    );
    for (const cl of cloudInventoryLogs) {
      const key = `${cl.sku}:${cl.newStock}:${cl.createdAtIso.slice(0, 16)}`;
      if (!seenLogKeys.has(key)) {
        mergedLogs.push({
          id: cl.logId,
          sku: cl.sku,
          product_name: cl.productName,
          quantity_changed: cl.quantityChange,
          previous_stock: cl.previousStock,
          new_stock: cl.newStock,
          staff_name: cl.actorName,
          created_at: cl.createdAtIso,
        });
      }
    }
    mergedLogs.sort((a, b) =>
      String(b.created_at || '').localeCompare(String(a.created_at || ''))
    );

    return {
      stockList: Array.from(bySku.values()),
      logs: mergedLogs,
    };
  }, [sqlData, cloudCatalog, cloudCatalogLoaded, cloudInventoryLogs, stockRevision]);

  const load = () => {
    apiFetch<{ stockList: Record<string, unknown>[]; logs: Record<string, unknown>[] }>('/api/staff/inventory')
      .then((res) => {
        setSqlData(res);
      })
      .catch(() => {});
  };

  useEffect(() => {
    load();
    const onStockUpdated = () => setStockRevision((r) => r + 1);
    window.addEventListener('dtb:stock-updated', onStockUpdated);
    return () => window.removeEventListener('dtb:stock-updated', onStockUpdated);
  }, []);

  useEffect(() => {
    if (!productId && data.stockList[0]) {
      setProductId(String(data.stockList[0].sku || data.stockList[0].id || ''));
      setQuantity(String(data.stockList[0].stock_qty ?? 0));
    }
  }, [data.stockList, productId]);

  useLiveSync(['inventory', 'products'], load);

  const performStockAdjustment = async (
    target: Record<string, unknown>,
    mode: 'in' | 'out' | 'set',
    rawQty: number
  ): Promise<{ syncedToCloud: boolean; cloudError?: string }> => {
    const prevStock = Math.max(0, Number(target.stock_qty ?? 0));
    const qtyVal = Math.max(0, Math.round(rawQty));
    const nextStock =
      mode === 'set'
        ? qtyVal
        : mode === 'in'
        ? prevStock + qtyVal
        : Math.max(0, prevStock - qtyVal);
    const delta = nextStock - prevStock;
    const numericId = Number(target.id);
    const sku = String(target.sku || '').trim().toUpperCase();
    const nextStatus =
      String(target.status || 'Active') === 'Inactive'
        ? 'Inactive'
        : nextStock <= 0
        ? 'Out of Stock'
        : 'Active';
    let sqlOk = false;

    if ((Number.isInteger(numericId) && numericId > 0) || sku) {
      try {
        await apiFetch('/api/staff/inventory/adjust', {
          method: 'POST',
          body: JSON.stringify({
            productId: Number.isInteger(numericId) && numericId > 0 ? numericId : 0,
            sku,
            actionType: mode,
            quantity: qtyVal,
            fallbackProduct: (target.cloud_product as Record<string, unknown> | undefined) || target,
          }),
        });
        sqlOk = true;
      } catch {
        sqlOk = false;
      }
    }

    if (sku) {
      clearLocalStockOverride(sku);
      setAdminStockOverride(sku, nextStock, nextStatus);
      markAdminProductDirty(sku);
      upsertAdminCatalogVault([
        {
          ...target,
          id: target.id as number | string | undefined,
          sku,
          name: String(target.name || 'Product'),
          stock_qty: nextStock,
          status: nextStatus,
        },
      ]);
    }

    const canSyncCloud = Boolean(isBootstrapAdmin || isActiveCloudStaff);
    let cloudOk = false;
    let cloudError = '';
    try {
      cloudOk = await adjustCatalogStockInCloud({
        productId: String(target.id || sku || ''),
        productName: String(target.name || ''),
        sku,
        changeType: mode === 'in' ? 'Restock' : 'Adjustment',
        quantityChange: delta,
        previousStock: prevStock,
        newStock: nextStock,
        reason: mode === 'set' ? 'Staff Exact Stock Count' : mode === 'in' ? 'Staff Restock' : 'Staff Deduction',
        actorName: user?.fullName || 'Staff',
        actorEmail: user?.email || '',
        fallbackProduct: (target.cloud_product as Record<string, unknown> | undefined) || target,
      });
      if (cloudOk && sku) {
        clearAdminProductDirty(sku);
        clearAdminStockOverride(sku);
        clearLocalStockOverride(sku);
      }
    } catch (cloudErr: unknown) {
      cloudError = cloudErr instanceof Error ? cloudErr.message : 'Cloud sync failed';
    }

    if (!sqlOk && !cloudOk) {
      throw new Error(
        cloudError || 'Unable to update stock. Sign in to Cloud DB Sync or refresh.'
      );
    }

    setSqlData((prev) => ({
      ...prev,
      stockList: prev.stockList.map((row) =>
        String(row.sku || '').toUpperCase() === sku ||
        (Number.isInteger(numericId) && numericId > 0 && Number(row.id) === numericId)
          ? { ...row, stock_qty: nextStock, status: nextStatus }
          : row
      ),
    }));
    setStockRevision((r) => r + 1);
    broadcastLiveSync(['inventory', 'products'], 'staff');
    return {
      syncedToCloud: cloudOk,
      cloudError: cloudError || (!canSyncCloud ? 'Cloud DB Sync not connected for this staff session' : undefined),
    };
  };

  const handleAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = data.stockList.find(
      (item) => String(item.sku || item.id || '') === productId || String(item.id || '') === productId
    );
    if (!target) return;
    try {
      const res = await performStockAdjustment(target, actionType, Number(quantity));
      if (res.syncedToCloud) {
        notify('Stock updated & synced to all devices.', 'success');
      } else if (isBootstrapAdmin || isActiveCloudStaff) {
        notify(
          `Stock updated locally, but Cloud DB sync failed: ${res.cloudError || 'Check connection.'}`,
          'info'
        );
      } else {
        notify(
          'Stock updated on this device only. Sign in with Google Cloud Sync in Staff Settings to sync across devices.',
          'info'
        );
      }
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Stock adjustment failed.', 'error');
    }
  };

  const handleModalSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    try {
      const res = await performStockAdjustment(editTarget, modalAction, Number(modalQty));
      if (res.syncedToCloud) {
        notify('Stock updated & synced to all devices.', 'success');
      } else if (isBootstrapAdmin || isActiveCloudStaff) {
        notify(
          `Stock updated locally, but Cloud DB sync failed: ${res.cloudError || 'Check connection.'}`,
          'info'
        );
      } else {
        notify(
          'Stock updated on this device only. Sign in with Google Cloud Sync in Staff Settings to sync across devices.',
          'info'
        );
      }
      setEditTarget(null);
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Stock update failed.', 'error');
    }
  };

  const invSyncMetaBySku = React.useMemo(() => {
    const dirtyMap = getAdminProductDirtyMap();
    const adminStockMap = getAdminStockOverrides();
    const cloudBySku = pickLatestCloudBySku(cloudCatalog);
    const meta: Record<string, { unsynced: boolean; cloudStockQty: number | null; item: Record<string, unknown> }> = {};
    for (const item of data.stockList) {
      const skuUpper = String(item.sku || '').trim().toUpperCase();
      if (!skuUpper) continue;
      const cm = cloudBySku.get(skuUpper);
      const cloudTs = cm?.updatedAtMs || 0;
      const hasDirty = Boolean(skuUpper in dirtyMap && (!cloudTs || dirtyMap[skuUpper] >= cloudTs));
      const ovr = adminStockMap[skuUpper];
      const hasUnsyncedStockOvr = Boolean(
        ovr && (!cloudTs || ovr.updatedAt >= cloudTs) && (!cm || ovr.stockQty !== cm.stockQty)
      );
      const missingFromCloud = Boolean(cloudCatalogLoaded && !cm);
      const differsFromCloud = Boolean(cm && Number(item.stock_qty ?? 0) !== cm.stockQty && (hasDirty || Boolean(ovr)));
      meta[skuUpper] = {
        unsynced: hasDirty || hasUnsyncedStockOvr || missingFromCloud || differsFromCloud,
        cloudStockQty: cm ? cm.stockQty : null,
        item,
      };
    }
    return meta;
  }, [data.stockList, cloudCatalog, cloudCatalogLoaded, stockRevision]);

  const unsyncedInvItems = React.useMemo(
    () => Object.entries(invSyncMetaBySku).filter(([, m]) => m.unsynced),
    [invSyncMetaBySku]
  );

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

      {unsyncedInvItems.length > 0 && (
        <div className="bg-amber-500/10 border border-amber-500/40 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-0.5">
              <p className="font-semibold text-amber-100">
                {unsyncedInvItems.length} stock {unsyncedInvItems.length === 1 ? 'update is' : 'updates are'} saved on this device only
              </p>
              <p className="text-[11px] text-amber-200/90 break-words">
                {unsyncedInvItems
                  .slice(0, 3)
                  .map(([skuKey, m]) =>
                    m.cloudStockQty !== null
                      ? `${skuKey}: Local ${String(m.item.stock_qty ?? 0)} vs Cloud DB ${m.cloudStockQty}`
                      : `${skuKey}: Not yet in Cloud DB`
                  )
                  .join(' · ')}
              </p>
            </div>
          </div>
          {!(isBootstrapAdmin || isActiveCloudStaff) && onConnectCloudDb && (
            <button
              type="button"
              disabled={connectingCloudDb}
              onClick={() => void onConnectCloudDb()}
              className="px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#07090E] text-xs font-bold whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {connectingCloudDb ? 'Connecting...' : 'Connect Cloud DB & Sync'}
            </button>
          )}
        </div>
      )}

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
                  const found = data.stockList.find(
                    (item) => String(item.sku || item.id || '') === nextId
                  );
                  if (found) setQuantity(String(found.stock_qty ?? 0));
                }
              }}
              disabled={data.stockList.length === 0}
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-white disabled:opacity-50"
            >
              {data.stockList.length === 0 ? (
                <option value="">No products available</option>
              ) : (
                data.stockList.map((s, idx) => {
                  const optKey = String(s.sku || s.id || idx);
                  return (
                    <option key={optKey} value={optKey}>
                      {String(s.sku)} — {String(s.name)} ({String(s.stock_qty)} in stock)
                    </option>
                  );
                })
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
                  const found = data.stockList.find(
                    (item) => String(item.sku || item.id || '') === productId
                  );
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
          {/* Mobile, Tablet & Compact Laptop Stacked Inventory Cards */}
          <div className="xl:hidden space-y-2.5">
            {filtered.length === 0 ? (
              <div className="bg-[#0F131C] border border-white/10 rounded-xl p-6 text-center text-xs text-slate-400">
                No products in inventory yet.
              </div>
            ) : (
              filtered.map((s, idx) => {
                const skuUpper = String(s.sku || '').trim().toUpperCase();
                const syncMeta = invSyncMetaBySku[skuUpper];
                const isUnsynced = Boolean(syncMeta?.unsynced);
                return (
                <div
                  key={String(s.sku || s.id || idx)}
                  className={`bg-[#0F131C] rounded-xl p-4 space-y-2 text-xs ${
                    isUnsynced ? 'border border-amber-500/50' : 'border border-white/10'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-mono text-[11px] text-slate-400">{String(s.sku)}</p>
                      <p className="text-white font-semibold truncate">{String(s.name)}</p>
                    </div>
                    <span
                      className={`font-mono font-bold tabular-nums shrink-0 ${
                        isUnsynced || Number(s.stock_qty) <= Number(s.low_stock_threshold)
                          ? 'text-amber-400'
                          : 'text-emerald-400'
                      }`}
                    >
                      {String(s.stock_qty)} in stock
                    </span>
                  </div>
                  {isUnsynced && (
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/10 border border-amber-500/35 text-[11px] text-amber-200 font-medium">
                      <CloudOff className="w-3 h-3 text-amber-400 shrink-0" />
                      <span>
                        {syncMeta?.cloudStockQty !== null
                          ? `Local only · Cloud DB: ${syncMeta.cloudStockQty}`
                          : 'Local only · Not synced'}
                      </span>
                    </div>
                  )}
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
                );
              })
            )}
          </div>

          {/* Desktop Inventory Table */}
          <div className="hidden xl:block bg-[#0F131C] border border-white/10 rounded-xl overflow-hidden">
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
                  filtered.map((s, idx) => {
                    const skuUpper = String(s.sku || '').trim().toUpperCase();
                    const syncMeta = invSyncMetaBySku[skuUpper];
                    const isUnsynced = Boolean(syncMeta?.unsynced);
                    return (
                    <tr key={String(s.sku || s.id || idx)} className={isUnsynced ? 'bg-amber-500/[0.04]' : undefined}>
                      <td className="py-2.5 px-4 font-mono text-slate-300">{String(s.sku)}</td>
                      <td className="py-2.5 px-4 text-white">
                        <div>{String(s.name)}</div>
                        {isUnsynced && (
                          <div className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-medium text-amber-200">
                            <CloudOff className="w-2.5 h-2.5 text-amber-400 shrink-0" />
                            <span>
                              {syncMeta?.cloudStockQty !== null
                                ? `Local only · Cloud DB: ${syncMeta.cloudStockQty}`
                                : 'Local only · Not synced'}
                            </span>
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-200">
                        {formatPHP(Number(s.sale_price_centavos ?? s.price_centavos ?? 0))}
                      </td>
                      <td
                        className={`py-2.5 px-4 text-right font-mono font-bold tabular-nums ${
                          isUnsynced || Number(s.stock_qty) <= Number(s.low_stock_threshold)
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
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {editTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75">
            <form
              onSubmit={handleModalSave}
              className="w-full max-w-md bg-[#0F131C] border border-white/15 rounded-xl p-4 sm:p-6 space-y-4 max-h-[92dvh] overflow-y-auto"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-lg font-bold text-white break-words">
                  Edit Stock: {String(editTarget.sku)}
                </h3>
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  aria-label="Close stock modal"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
                >
                  <X className="w-3 h-3" />
                  <span>Close</span>
                </button>
              </div>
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
              <div className="flex flex-wrap justify-end gap-2">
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

        <div className="lg:col-span-5 bg-[#0F131C] border border-white/10 rounded-xl p-4 space-y-3">
          <h3 className="text-sm font-semibold text-white">Recent Stock Movement Logs</h3>
          {data.logs.length === 0 ? (
            <p className="text-xs text-slate-400 py-4">No stock movement logs yet.</p>
          ) : (
            data.logs.slice(0, 15).map((l, idx) => (
              <div key={`${String(l.id || l.sku)}-${String(l.created_at || idx)}-${idx}`} className="text-xs border-b border-white/8 pb-2.5">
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
  const { cloudPayments, updateCloudPaymentStatus } = useFirebase();
  const [sqlData, setSqlData] = useState<{
    transactions: Record<string, unknown>[];
    paymongoConfigured: boolean;
  }>({ transactions: [], paymongoConfigured: false });

  const load = () => {
    apiFetch<typeof sqlData>('/api/staff/payments')
      .then(setSqlData)
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useLiveSync(['payments', 'orders'], load);

  const data = React.useMemo(() => {
    const byKey = new Map<string, Record<string, unknown>>();
    for (const t of sqlData.transactions) {
      const key = String(t.transaction_ref || t.order_number || t.id).toUpperCase();
      if (key) byKey.set(key, t);
    }
    for (const cp of cloudPayments) {
      const key = String(cp.transactionRef || cp.orderNumber || cp.paymentId).toUpperCase();
      if (!key) continue;
      const existing = byKey.get(key);
      if (existing) {
        byKey.set(key, {
          ...existing,
          cloud_payment_id: cp.paymentId,
          status: cp.status !== 'Pending' ? cp.status : existing.status,
        });
      } else {
        byKey.set(key, {
          id: 0,
          cloud_payment_id: cp.paymentId,
          transaction_ref: cp.transactionRef,
          order_number: cp.orderNumber,
          customer_name: cp.customerName,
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
    return {
      transactions: Array.from(byKey.values()).sort((a, b) =>
        String(b.created_at || '').localeCompare(String(a.created_at || ''))
      ),
      paymongoConfigured: sqlData.paymongoConfigured,
    };
  }, [sqlData, cloudPayments]);

  const handleVerify = async (tx: Record<string, unknown>) => {
    const numericId = Number(tx.id || 0);
    let sqlMsg = '';
    if (numericId > 0) {
      try {
        const res = await apiFetch<{ message: string }>(`/api/staff/payments/${numericId}/verify`, {
          method: 'POST',
        });
        sqlMsg = res.message;
      } catch {
        // fallback to cloud update below
      }
    }

    const cloudOk = await updateCloudPaymentStatus({
      paymentId: String(tx.cloud_payment_id || tx.transaction_ref || tx.order_number || ''),
      orderNumber: String(tx.order_number || ''),
      status: 'Paid',
      alsoUpdateOrderStatus: 'Processing',
    }).catch(() => false);

    if (sqlMsg || cloudOk) {
      notify(sqlMsg || 'Payment verified and synced.', 'success');
      load();
    } else {
      notify('Verification failed. Connect Cloud DB Sync in header if offline.', 'error');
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

      {/* Mobile, Tablet & Compact Laptop Stacked Payment Cards */}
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
                    onClick={() => void handleVerify(t)}
                    className="px-2.5 py-1.5 rounded border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10"
                  >
                    {t.checkout_session_id ? 'Verify PayMongo' : 'Confirm Paid'}
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                    <CheckCircle2 className="w-2.5 h-2.5" />
                    Checked
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Desktop Payment Table */}
      <div className="hidden xl:block bg-[#0F131C] border border-white/10 rounded-xl overflow-hidden">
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
            {data.transactions.map((t, idx) => {
              let meta: { paymentReference?: string } = {};
              try {
                meta = JSON.parse(String(t.raw_metadata_json || '{}'));
              } catch {
                meta = {};
              }
              return (
                <tr key={String(t.cloud_payment_id || t.transaction_ref || t.order_number || t.id || idx)}>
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
                        onClick={() => void handleVerify(t)}
                        className="px-2.5 py-1 rounded border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10"
                      >
                        {t.checkout_session_id ? 'Verify PayMongo' : 'Confirm Paid'}
                      </button>
                    ) : (
                      <span className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                        <CheckCircle2 className="w-2.5 h-2.5" />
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
  const { cloudOperatorInquiries, updateCloudInquiryStatus } = useFirebase();
  const [sqlInquiries, setSqlInquiries] = useState<Record<string, unknown>[]>([]);

  const load = () => {
    apiFetch<Record<string, unknown>[]>('/api/staff/inquiries')
      .then(setSqlInquiries)
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  useLiveSync(['inquiries'], load);

  const inquiries = React.useMemo(() => {
    const byKey = new Map<string, Record<string, unknown>>();
    for (const inq of sqlInquiries) {
      const key = `${String(inq.email || '').toLowerCase()}:${String(inq.subject || '').toLowerCase()}`;
      byKey.set(key, inq);
    }
    for (const ci of cloudOperatorInquiries) {
      const key = `${ci.authorEmail.toLowerCase()}:${ci.subject.toLowerCase()}`;
      const existing = byKey.get(key);
      if (existing) {
        byKey.set(key, { ...existing, cloud_id: ci.id, status: ci.status });
      } else {
        byKey.set(ci.id, {
          id: 0,
          cloud_id: ci.id,
          name: ci.authorName,
          email: ci.authorEmail,
          inquiry_type: ci.inquiryType,
          subject: ci.subject,
          message: ci.message,
          status: ci.status,
        });
      }
    }
    return Array.from(byKey.values());
  }, [sqlInquiries, cloudOperatorInquiries]);

  const updateStatus = async (
    inq: Record<string, unknown>,
    status: 'Open' | 'In Progress' | 'Resolved'
  ) => {
    let sqlOk = false;
    const numericId = Number(inq.id || 0);
    if (numericId > 0) {
      try {
        await apiFetch(`/api/staff/inquiries/${numericId}`, {
          method: 'PUT',
          body: JSON.stringify({ status }),
        });
        sqlOk = true;
      } catch {
        sqlOk = false;
      }
    }

    const cloudId = String(inq.cloud_id || inq.id || '');
    const cloudOk = cloudId
      ? await updateCloudInquiryStatus(cloudId, status).catch(() => false)
      : false;

    if (sqlOk || cloudOk) {
      notify(`Inquiry marked ${status}.`, 'success');
      load();
    } else {
      notify('Unable to update inquiry status.', 'error');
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
              key={String(inq.cloud_id || inq.id)}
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
                    onClick={() => void updateStatus(inq, st)}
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
            <UserCheck className="w-3 h-3" />
            Permanent Staff Profile
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-emerald-300 inline-flex items-center gap-1">
              <MailCheck className="w-3 h-3" />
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
            <KeyRound className="w-3 h-3 text-emerald-400" />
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
            <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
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
                className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-16 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-400"
              />
              <button
                type="button"
                onClick={() => setShowCurrentPw((v) => !v)}
                aria-label={showCurrentPw ? 'Hide current password' : 'Show current password'}
                className="absolute right-3 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
              >
                {showCurrentPw ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                <span>{showCurrentPw ? 'Hide' : 'Show'}</span>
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
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-16 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-400"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPw((v) => !v)}
                  aria-label={showNewPw ? 'Hide new password' : 'Show new password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                >
                  {showNewPw ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                  <span>{showNewPw ? 'Hide' : 'Show'}</span>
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
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg pl-3.5 pr-16 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-400"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPw((v) => !v)}
                  aria-label={showConfirmPw ? 'Hide confirm password' : 'Show confirm password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                >
                  {showConfirmPw ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                  <span>{showConfirmPw ? 'Hide' : 'Show'}</span>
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
            <KeyRound className="w-3 h-3" />
            {saving ? 'Updating Password...' : 'Save New Password'}
          </button>
        </div>
      </form>
    </div>
  );
}
