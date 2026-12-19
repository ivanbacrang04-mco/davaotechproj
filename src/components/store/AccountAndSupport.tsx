import React, { useEffect, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  CreditCard,
  Heart,
  LogOut,
  MapPin,
  Package,
  Search,
  Trash2,
  User,
} from 'lucide-react';
import { useApp, useLiveSync } from '../../context/AppContext.tsx';
import { useFirebase } from '../../context/FirebaseContext.tsx';
import { GooglePopupBlockedError, isGoogleAuthInEmbeddedFrame } from '../../lib/firebase.ts';
import { apiFetch, formatPHP } from '../../lib/api.ts';
import { ProductCard } from './ProductCard.tsx';
import { StoreContactCards } from './StoreContactCards.tsx';
import { PushNotificationControl } from '../PWAControls.tsx';
import type { Product } from '../../shared/types.ts';

export function CustomerAccountPage() {
  const { user, logoutSession, refreshMe, navigate, notify, refreshNotificationCount, wishlistIds, mergeStoreProducts } =
    useApp();
  const {
    firebaseUser,
    authReady,
    firestoreConnected,
    cloudWishlist,
    cloudAddresses,
    cloudInquiries,
    customerCloudOrders,
    customerCloudPayments,
    loginWithGoogle,
    loginWithGoogleRedirect,
    logoutGoogle,
    saveCloudAddress,
    removeCloudAddress,
  } = useFirebase();
  const [guestCatalog, setGuestCatalog] = useState<Product[]>([]);
  const [quickTrackOrder, setQuickTrackOrder] = useState('');
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googlePopupBlocked, setGooglePopupBlocked] = useState(false);
  const [cloudAddrForm, setCloudAddrForm] = useState({
    label: 'Home',
    recipientName: '',
    phone: '',
    streetAddress: '',
    city: 'Davao City',
    province: 'Davao del Sur',
    postalCode: '8000',
  });

  const [activeTab, setActiveTab] = useState<
    'profile' | 'orders' | 'payments' | 'addresses' | 'wishlist' | 'notifications'
  >('profile');

  const [orders, setOrders] = useState<Record<string, unknown>[]>([]);
  const [payments, setPayments] = useState<Record<string, unknown>[]>([]);
  const [addresses, setAddresses] = useState<Record<string, unknown>[]>([]);
  const [wishlist, setWishlist] = useState<Product[]>([]);
  const [notifications, setNotifications] = useState<Record<string, unknown>[]>([]);
  const [pendingVerifyToken, setPendingVerifyToken] = useState<string | null>(null);

  const mergedOrders = React.useMemo(() => {
    const byNum = new Map<string, Record<string, unknown>>();
    for (const o of orders) {
      const num = String(o.order_number || '').trim().toUpperCase();
      if (num) byNum.set(num, o);
    }
    for (const c of customerCloudOrders) {
      const num = String(c.orderNumber || '').trim().toUpperCase();
      if (!num || byNum.has(num)) continue;
      byNum.set(num, {
        id: num,
        order_number: num,
        order_status: c.orderStatus,
        payment_status: c.paymentStatus,
        total_centavos: c.totalCentavos,
        created_at: c.createdAtIso,
      });
    }
    return Array.from(byNum.values()).sort((a, b) =>
      String(b.created_at || '').localeCompare(String(a.created_at || ''))
    );
  }, [orders, customerCloudOrders]);

  const mergedPayments = React.useMemo(() => {
    const byRef = new Map<string, Record<string, unknown>>();
    for (const p of payments) {
      const ref = String(p.transaction_ref || p.order_number || p.id || '').trim().toUpperCase();
      if (ref) byRef.set(ref, p);
    }
    for (const cp of customerCloudPayments) {
      const ref = String(cp.transactionRef || cp.orderNumber || cp.paymentId).trim().toUpperCase();
      if (!ref || byRef.has(ref)) continue;
      byRef.set(ref, {
        id: cp.paymentId,
        transaction_ref: cp.transactionRef,
        order_number: cp.orderNumber,
        payment_method: cp.paymentMethod,
        amount_centavos: cp.amountCentavos,
        status: cp.status,
        is_simulated: cp.isSimulated ? 1 : 0,
        created_at: cp.createdAtIso,
      });
    }
    return Array.from(byRef.values()).sort((a, b) =>
      String(b.created_at || '').localeCompare(String(a.created_at || ''))
    );
  }, [payments, customerCloudPayments]);

  const [editName, setEditName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [currPw, setCurrPw] = useState('');
  const [nextPw, setNextPw] = useState('');

  const [addrLabel, setAddrLabel] = useState('Home');
  const [addrRecipient, setAddrRecipient] = useState('');
  const [addrPhone, setAddrPhone] = useState('');
  const [addrStreet, setAddrStreet] = useState('');
  const [addrCity, setAddrCity] = useState('');
  const [addrProvince, setAddrProvince] = useState('');
  const [addrPostal, setAddrPostal] = useState('');

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const t = q.get('tab');
    if (t && ['profile', 'orders', 'payments', 'addresses', 'wishlist', 'notifications'].includes(t)) {
      setActiveTab(t as typeof activeTab);
    }
  }, []);

  useEffect(() => {
    if (!user) {
      apiFetch<Product[]>('/api/products').then(setGuestCatalog).catch(() => {});
    }
  }, [user]);

  useLiveSync(['products', 'inventory'], () => {
    if (!user) {
      apiFetch<Product[]>('/api/products').then(setGuestCatalog).catch(() => {});
    } else if (user.role === 'Customer') {
      apiFetch<Product[]>('/api/customer/wishlist').then(setWishlist).catch(() => {});
    }
  });

  const loadAccountData = async () => {
    if (!user) return;
    setEditName(user.fullName);
    setEditUsername(user.username || '');
    setEditPhone(user.phone || '');
    try {
      const me = await apiFetch<{ pendingVerificationToken: string | null }>('/api/auth/me');
      setPendingVerifyToken(me.pendingVerificationToken);
      const [o, p, a, w, n] = await Promise.all([
        apiFetch<Record<string, unknown>[]>('/api/customer/orders'),
        apiFetch<Record<string, unknown>[]>('/api/customer/payments'),
        apiFetch<Record<string, unknown>[]>('/api/customer/addresses'),
        apiFetch<Product[]>('/api/customer/wishlist'),
        apiFetch<Record<string, unknown>[]>('/api/notifications?audience=customer'),
      ]);
      setOrders(o);
      setPayments(p);
      setAddresses(a);
      setWishlist(w);
      setNotifications(n);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (user && user.role === 'Customer') {
      loadAccountData();
    }
  }, [user]);

  if (!user) {
    const liveGuestCatalog = mergeStoreProducts(guestCatalog);
    const guestWishlistProducts = liveGuestCatalog.filter((p) => wishlistIds.includes(p.id));
    return (
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6 border-b border-white/10 pb-6">
          <div>
            <h1 className="font-display text-3xl font-bold text-white">
              Wishlist & Order Lookup
            </h1>
            <p className="text-sm text-slate-400 mt-1">
              No customer sign-in required — browse hardware, save wishlist items, and track orders directly.
            </p>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!quickTrackOrder.trim()) return;
              navigate(`/track/${encodeURIComponent(quickTrackOrder.trim().toUpperCase())}`);
            }}
            className="flex flex-col sm:flex-row gap-2 w-full lg:w-auto"
          >
            <div className="relative flex-1 lg:w-64">
              <Search className="w-3 h-3 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={quickTrackOrder}
                onChange={(e) => setQuickTrackOrder(e.target.value)}
                placeholder="Order No. (e.g. DTB-2026-...)"
                className="w-full bg-[#12161E] border border-white/15 rounded-lg pl-9 pr-3 py-2 text-xs text-white uppercase font-mono"
              />
            </div>
            <button
              type="submit"
              className="w-full sm:w-auto px-4 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] whitespace-nowrap"
            >
              Track Order
            </button>
          </form>
        </div>

        <div className="flex items-center gap-2 text-xs font-medium text-white">
          <Heart className="w-3 h-3 text-[#0088FF]" />
          <span>Saved Wishlist ({guestWishlistProducts.length})</span>
        </div>

        {guestWishlistProducts.length === 0 ? (
          <div className="bg-[#12161E] border border-white/10 rounded-xl p-10 text-center space-y-4">
            <Heart className="w-3.5 h-3.5 text-slate-500 mx-auto" />
            <p className="text-sm text-slate-300">Your wishlist is currently empty.</p>
            <button
              onClick={() => navigate('/shop')}
              className="px-5 py-2.5 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB]"
            >
              Explore Hardware Catalog
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {guestWishlistProducts.map((p) => (
              <ProductCard key={p.id} product={p} />
            ))}
          </div>
        )}

        {/* Google Sign-In & Firebase Cloud Sync */}
        <div className="bg-[#12161E] border border-white/10 rounded-xl p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <User className="w-3 h-3 text-[#0088FF]" />
                <h2 className="font-display text-lg font-bold text-white">
                  {firebaseUser ? 'Google Cloud Sync Active' : 'Customer Cloud Account (Google Sign-In)'}
                </h2>
              </div>
              <p className="text-xs text-slate-400">
                {firebaseUser
                  ? `Signed in as ${firebaseUser.displayName || 'Customer'} (${firebaseUser.email}) · Wishlist, delivery addresses, and support tickets sync via Firestore.`
                  : 'Sign in with Google to sync your wishlist, saved delivery addresses, and support inquiries across devices.'}
              </p>
            </div>

            {authReady && (
              firebaseUser ? (
                <button
                  type="button"
                  onClick={async () => {
                    await logoutGoogle();
                    notify('Signed out of Google Cloud Sync.', 'info');
                  }}
                  className="px-4 py-2 rounded-lg border border-white/15 text-xs font-medium text-slate-200 hover:bg-white/5 inline-flex items-center gap-2 shrink-0 self-start"
                >
                  <LogOut className="w-2.5 h-2.5" />
                  Sign Out Google
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2 shrink-0 self-start">
                  <button
                    type="button"
                    disabled={googleBusy}
                    onClick={async () => {
                      setGoogleBusy(true);
                      try {
                        await loginWithGoogle();
                        setGooglePopupBlocked(false);
                        notify('Signed in with Google. Cloud sync enabled.', 'success');
                      } catch (err: unknown) {
                        if (err instanceof GooglePopupBlockedError) {
                          setGooglePopupBlocked(true);
                        }
                        notify(err instanceof Error ? err.message : 'Google sign-in cancelled or failed.', 'error');
                      } finally {
                        setGoogleBusy(false);
                      }
                    }}
                    className="px-4 py-2.5 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] disabled:opacity-50 whitespace-nowrap"
                  >
                    {googleBusy ? 'Connecting...' : 'Sign in with Google'}
                  </button>
                  {googlePopupBlocked && (
                    isGoogleAuthInEmbeddedFrame() ? (
                      <a
                        href={typeof window !== 'undefined' ? window.location.href : '/account'}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3.5 py-2.5 rounded-lg border border-[#0088FF]/50 bg-[#0088FF]/15 text-xs font-semibold text-[#66B8FF] hover:bg-[#0088FF]/25 whitespace-nowrap"
                      >
                        Open in New Tab
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          void loginWithGoogleRedirect().catch((err: unknown) => {
                            notify(err instanceof Error ? err.message : 'Full-page sign-in failed.', 'error');
                          })
                        }
                        className="px-3.5 py-2.5 rounded-lg border border-[#0088FF]/50 bg-[#0088FF]/15 text-xs font-semibold text-[#66B8FF] hover:bg-[#0088FF]/25 whitespace-nowrap"
                      >
                        Use Full-Page Sign-In
                      </button>
                    )
                  )}
                </div>
              )
            )}
          </div>

          {firebaseUser && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-4 border-t border-white/10">
              <div className="space-y-3">
                <h3 className="text-xs font-semibold text-white uppercase tracking-wider flex items-center gap-1.5">
                  <MapPin className="w-2.5 h-2.5 text-[#0088FF]" />
                  Cloud Saved Delivery Addresses ({cloudAddresses.length})
                </h3>
                {cloudAddresses.map((addr) => (
                  <div
                    key={addr.id}
                    className="bg-[#0B0E14] border border-white/10 rounded-lg p-3 flex items-start justify-between gap-3 text-xs"
                  >
                    <div>
                      <p className="font-semibold text-white">
                        {addr.label} · {addr.recipientName}
                      </p>
                      <p className="text-slate-400 mt-0.5">
                        {addr.streetAddress}, {addr.city}, {addr.province} {addr.postalCode}
                      </p>
                      <p className="text-slate-400 font-mono">{addr.phone}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void removeCloudAddress(addr.id)}
                      aria-label="Remove address"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-500/25 text-xs font-medium text-red-300 hover:bg-red-500/10 shrink-0"
                    >
                      <Trash2 className="w-3 h-3 shrink-0" />
                      <span>Remove</span>
                    </button>
                  </div>
                ))}

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      await saveCloudAddress({
                        ...cloudAddrForm,
                        isDefault: cloudAddresses.length === 0,
                      });
                      setCloudAddrForm({
                        label: 'Home',
                        recipientName: '',
                        phone: '',
                        streetAddress: '',
                        city: 'Davao City',
                        province: 'Davao del Sur',
                        postalCode: '8000',
                      });
                      notify('Delivery address synced to Firestore.', 'success');
                    } catch (err: unknown) {
                      notify(err instanceof Error ? err.message : 'Could not save cloud address.', 'error');
                    }
                  }}
                  className="bg-[#0B0E14] border border-white/10 rounded-lg p-3.5 space-y-2.5 text-xs"
                >
                  <p className="font-semibold text-slate-200">Add Cloud Delivery Address</p>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      value={cloudAddrForm.label}
                      onChange={(e) => setCloudAddrForm({ ...cloudAddrForm, label: e.target.value })}
                      placeholder="Label (Home/Office)"
                      className="bg-[#12161E] border border-white/15 rounded px-2.5 py-1.5 text-white"
                    />
                    <input
                      type="text"
                      required
                      value={cloudAddrForm.recipientName}
                      onChange={(e) =>
                        setCloudAddrForm({ ...cloudAddrForm, recipientName: e.target.value })
                      }
                      placeholder="Recipient Name"
                      className="bg-[#12161E] border border-white/15 rounded px-2.5 py-1.5 text-white"
                    />
                    <input
                      type="text"
                      required
                      value={cloudAddrForm.phone}
                      onChange={(e) => setCloudAddrForm({ ...cloudAddrForm, phone: e.target.value })}
                      placeholder="Mobile Phone"
                      className="bg-[#12161E] border border-white/15 rounded px-2.5 py-1.5 text-white"
                    />
                    <input
                      type="text"
                      required
                      value={cloudAddrForm.postalCode}
                      onChange={(e) =>
                        setCloudAddrForm({ ...cloudAddrForm, postalCode: e.target.value })
                      }
                      placeholder="Postal Code"
                      className="bg-[#12161E] border border-white/15 rounded px-2.5 py-1.5 text-white"
                    />
                  </div>
                  <input
                    type="text"
                    required
                    value={cloudAddrForm.streetAddress}
                    onChange={(e) =>
                      setCloudAddrForm({ ...cloudAddrForm, streetAddress: e.target.value })
                    }
                    placeholder="Street Address / Barangay"
                    className="w-full bg-[#12161E] border border-white/15 rounded px-2.5 py-1.5 text-white"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      value={cloudAddrForm.city}
                      onChange={(e) => setCloudAddrForm({ ...cloudAddrForm, city: e.target.value })}
                      placeholder="City"
                      className="bg-[#12161E] border border-white/15 rounded px-2.5 py-1.5 text-white"
                    />
                    <input
                      type="text"
                      required
                      value={cloudAddrForm.province}
                      onChange={(e) =>
                        setCloudAddrForm({ ...cloudAddrForm, province: e.target.value })
                      }
                      placeholder="Province"
                      className="bg-[#12161E] border border-white/15 rounded px-2.5 py-1.5 text-white"
                    />
                  </div>
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 rounded bg-[#0088FF] text-white font-semibold hover:bg-[#0073DB]"
                  >
                    Save Cloud Address
                  </button>
                </form>
              </div>

              <div className="space-y-4">
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-white uppercase tracking-wider flex items-center gap-1.5">
                    <Heart className="w-3 h-3 text-[#0088FF]" />
                    Cloud Synced Wishlist ({cloudWishlist.length})
                  </h3>
                  {cloudWishlist.length === 0 ? (
                    <p className="text-xs text-slate-400">
                      Save any laptop or hardware item with the heart icon to sync across devices.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {cloudWishlist.map((w) => (
                        <div
                          key={w.id}
                          className="bg-[#0B0E14] border border-white/10 rounded-lg px-3 py-2 flex items-center justify-between text-xs"
                        >
                          <span className="text-slate-200 truncate">{w.productName}</span>
                          <span className="font-mono text-[#0088FF] shrink-0">
                            {formatPHP(w.priceCentavos)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-2 pt-2 border-t border-white/10">
                  <h3 className="text-xs font-semibold text-white uppercase tracking-wider flex items-center gap-1.5">
                    <Package className="w-3 h-3 text-[#0088FF]" />
                    My Cloud Orders ({customerCloudOrders.length})
                  </h3>
                  {customerCloudOrders.length === 0 ? (
                    <p className="text-xs text-slate-400">
                      Orders placed while signed in with Google appear here for cross-device tracking.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {customerCloudOrders.map((co) => (
                        <div
                          key={co.orderNumber}
                          className="bg-[#0B0E14] border border-white/10 rounded-lg px-3 py-2 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="font-mono text-white font-semibold truncate">{co.orderNumber}</p>
                            <p className="text-[11px] text-slate-400 truncate">
                              {co.orderStatus} · {co.paymentStatus} · {formatPHP(co.totalCentavos)}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => navigate(`/track/${encodeURIComponent(co.orderNumber)}`)}
                            className="px-2.5 py-1 rounded border border-[#0088FF]/45 text-[#0088FF] hover:bg-[#0088FF]/10 text-[11px] font-medium shrink-0"
                          >
                            Track
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-2 pt-2 border-t border-white/10">
                  <h3 className="text-xs font-semibold text-white uppercase tracking-wider flex items-center gap-1.5">
                    <Bell className="w-3 h-3 text-[#0088FF]" />
                    My Cloud Support Inquiries ({cloudInquiries.length})
                  </h3>
                  {cloudInquiries.length === 0 ? (
                    <p className="text-xs text-slate-400">
                      Inquiries sent from Support while signed in appear here with live status.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {cloudInquiries.map((inq) => (
                        <div
                          key={inq.id}
                          className="bg-[#0B0E14] border border-white/10 rounded-lg px-3 py-2 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="text-white font-medium truncate">{inq.subject}</p>
                            <p className="text-[11px] text-slate-400">{inq.inquiryType}</p>
                          </div>
                          <span className="text-[11px] font-mono text-[#0088FF] shrink-0">
                            {inq.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <p className="text-[11px] text-slate-500">
                  Firestore connection:{' '}
                  {firestoreConnected === false ? 'Offline / Cached' : 'Connected (asia-east1)'}
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-6">
        <div>
          <h1 className="font-display text-3xl font-bold text-white">{user.fullName}</h1>
          <p className="text-sm text-slate-400">
            {user.username ? `@${user.username} · ` : ''}{user.email} · {user.emailVerified ? 'Email Verified' : 'Email Pending Verification'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start">
          {authReady && !firebaseUser?.emailVerified && (
            <>
              <button
                type="button"
                disabled={googleBusy}
                onClick={async () => {
                  setGoogleBusy(true);
                  try {
                    await loginWithGoogle();
                    setGooglePopupBlocked(false);
                    notify('Google Cloud Sync connected.', 'success');
                  } catch (err: unknown) {
                    if (err instanceof GooglePopupBlockedError) {
                      setGooglePopupBlocked(true);
                    }
                    notify(err instanceof Error ? err.message : 'Google sign-in cancelled.', 'info');
                  } finally {
                    setGoogleBusy(false);
                  }
                }}
                className="px-3.5 py-2 rounded-lg border border-[#0088FF]/50 text-xs font-medium text-[#0088FF] hover:bg-[#0088FF]/10"
              >
                {googleBusy ? 'Connecting...' : 'Connect Google Sync'}
              </button>
              {googlePopupBlocked && (
                isGoogleAuthInEmbeddedFrame() ? (
                  <a
                    href={typeof window !== 'undefined' ? window.location.href : '/account'}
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
                        notify(err instanceof Error ? err.message : 'Full-page sign-in failed.', 'error');
                      })
                    }
                    className="px-3.5 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0077E0]"
                  >
                    Use Full-Page Sign-In
                  </button>
                )
              )}
            </>
          )}
          <button
            onClick={() => {
              logoutSession();
              navigate('/');
            }}
            className="px-4 py-2 rounded-lg border border-white/15 text-xs font-medium text-slate-300 hover:text-white inline-flex items-center gap-2"
          >
            <LogOut className="w-3 h-3" />
            Sign Out
          </button>
        </div>
      </div>

      {!user.emailVerified && pendingVerifyToken && (
        <div className="bg-[#0F1B2E] border border-[#0088FF]/40 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-sm text-slate-200">
            Verify your email address to receive order and payment alerts.
          </div>
          <button
            onClick={async () => {
              await apiFetch('/api/auth/verify-email', {
                method: 'POST',
                body: JSON.stringify({ token: pendingVerifyToken }),
              });
              await refreshMe();
              notify('Email verified.', 'success');
            }}
            className="px-4 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold whitespace-nowrap"
          >
            Verify Email Now
          </button>
        </div>
      )}

      {/* Account Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-white/10 pb-4">
        {[
          { id: 'profile', label: 'Profile & Security', icon: User },
          { id: 'orders', label: 'Orders', icon: Package },
          { id: 'payments', label: 'Payments', icon: CreditCard },
          { id: 'addresses', label: 'Addresses', icon: MapPin },
          { id: 'wishlist', label: 'Wishlist', icon: Heart },
          { id: 'notifications', label: 'Notifications', icon: Bell },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as typeof activeTab)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
              activeTab === tab.id
                ? 'bg-[#0088FF] text-white'
                : 'bg-[#12161E] text-slate-300 hover:text-white border border-white/10'
            }`}
          >
            <tab.icon className="w-2.5 h-2.5" />
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === 'profile' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await apiFetch('/api/auth/profile', {
                  method: 'PUT',
                  body: JSON.stringify({ fullName: editName, username: editUsername, phone: editPhone }),
                });
                await refreshMe();
                notify('Profile saved.', 'success');
              } catch (err: unknown) {
                notify(err instanceof Error ? err.message : 'Unable to save profile.', 'error');
              }
            }}
            className="bg-[#12161E] border border-white/10 rounded-xl p-4 sm:p-6 space-y-4"
          >
            <h2 className="font-display text-lg font-semibold text-white">Profile Information</h2>
            <input
              type="text"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              placeholder="Full Name"
              className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
            />
            <input
              type="text"
              value={editUsername}
              onChange={(e) => setEditUsername(e.target.value)}
              placeholder="Username (for Sign In)"
              className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
            />
            <input
              type="text"
              value={editPhone}
              onChange={(e) => setEditPhone(e.target.value)}
              placeholder="Phone Number"
              className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
            />
            <button
              type="submit"
              className="px-5 py-2.5 rounded-lg bg-[#0088FF] text-white text-xs font-semibold"
            >
              Save Profile
            </button>
          </form>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await apiFetch('/api/auth/change-password', {
                  method: 'POST',
                  body: JSON.stringify({ currentPassword: currPw, newPassword: nextPw }),
                });
                setCurrPw('');
                setNextPw('');
                notify('Password updated.', 'success');
              } catch (err: unknown) {
                notify(err instanceof Error ? err.message : 'Unable to change password.', 'error');
              }
            }}
            className="bg-[#12161E] border border-white/10 rounded-xl p-4 sm:p-6 space-y-4"
          >
            <h2 className="font-display text-lg font-semibold text-white">Change Password</h2>
            <input
              type="password"
              required
              value={currPw}
              onChange={(e) => setCurrPw(e.target.value)}
              placeholder="Current Password"
              className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
            />
            <input
              type="password"
              required
              minLength={8}
              value={nextPw}
              onChange={(e) => setNextPw(e.target.value)}
              placeholder="New Password (8+ chars)"
              className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
            />
            <button
              type="submit"
              className="px-5 py-2.5 rounded-lg border border-white/15 text-white text-xs font-semibold hover:bg-white/5"
            >
              Update Password
            </button>
          </form>
        </div>
      )}

      {activeTab === 'orders' && (
        <div className="space-y-4">
          {mergedOrders.length === 0 ? (
            <p className="text-sm text-slate-400">You have not placed any orders yet.</p>
          ) : (
            mergedOrders.map((o) => (
              <div
                key={String(o.order_number || o.id)}
                className="bg-[#12161E] border border-white/10 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div>
                  <p className="font-mono text-sm font-semibold text-white">
                    {String(o.order_number)}
                  </p>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {new Date(String(o.created_at)).toLocaleDateString('en-PH')} · Payment:{' '}
                    {String(o.payment_status)} · Order: {String(o.order_status)}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3 sm:gap-4">
                  <span className="font-mono text-base font-bold tabular-nums text-[#0088FF]">
                    {formatPHP(Number(o.total_centavos))}
                  </span>
                  <button
                    onClick={() => navigate(`/track/${String(o.order_number)}`)}
                    className="px-3.5 py-2 rounded-lg border border-white/15 text-xs font-medium text-white hover:bg-white/5"
                  >
                    Track Order
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {activeTab === 'payments' && (
        <div className="space-y-3">
          <div className="lg:hidden space-y-2.5">
            {mergedPayments.map((p) => (
              <div
                key={String(p.transaction_ref || p.id)}
                className="bg-[#12161E] border border-white/10 rounded-xl p-4 space-y-1.5 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-white font-semibold truncate">
                      {String(p.order_number)}
                    </p>
                    <p className="font-mono text-[11px] text-slate-400 truncate">
                      {String(p.transaction_ref)}
                      {Number(p.is_simulated) === 1 ? ' (Simulated)' : ''}
                    </p>
                  </div>
                  <span className="font-mono font-bold text-[#0088FF] shrink-0">
                    {formatPHP(Number(p.amount_centavos))}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-white/8 text-slate-300">
                  <span>
                    {String(p.payment_method)} · {String(p.status)}
                  </span>
                  <span className="text-slate-400">
                    {new Date(String(p.created_at)).toLocaleDateString('en-PH')}
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="hidden lg:block bg-[#12161E] border border-white/10 rounded-xl overflow-hidden">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-white/10 text-xs text-slate-400">
                <tr>
                  <th className="py-3 px-4">Transaction Ref</th>
                  <th className="py-3 px-4">Order</th>
                  <th className="py-3 px-4">Method</th>
                  <th className="py-3 px-4">Amount</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/8">
                {mergedPayments.map((p) => (
                  <tr key={String(p.transaction_ref || p.id)}>
                    <td className="py-3 px-4 font-mono text-xs text-white">
                      {String(p.transaction_ref)}
                      {Number(p.is_simulated) === 1 ? ' (Simulated)' : ''}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-300">
                      {String(p.order_number)}
                    </td>
                    <td className="py-3 px-4 text-slate-300">{String(p.payment_method)}</td>
                    <td className="py-3 px-4 font-mono tabular-nums text-white">
                      {formatPHP(Number(p.amount_centavos))}
                    </td>
                    <td className="py-3 px-4 text-slate-200">{String(p.status)}</td>
                    <td className="py-3 px-4 text-xs text-slate-400">
                      {new Date(String(p.created_at)).toLocaleDateString('en-PH')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'addresses' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-7 space-y-3">
            {addresses.map((a) => (
              <div
                key={String(a.id)}
                className="bg-[#12161E] border border-white/10 rounded-xl p-4 flex justify-between items-start gap-4"
              >
                <div className="text-sm">
                  <p className="font-semibold text-white">
                    {String(a.label)} — {String(a.recipient_name)}
                  </p>
                  <p className="text-slate-400 mt-0.5">
                    {String(a.street_address)}, {String(a.city)}, {String(a.province)}{' '}
                    {String(a.postal_code)}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">{String(a.phone)}</p>
                </div>
                <button
                  onClick={async () => {
                    await apiFetch(`/api/customer/addresses/${String(a.id)}`, { method: 'DELETE' });
                    loadAccountData();
                  }}
                  aria-label="Remove address"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-500/25 text-xs font-medium text-red-300 hover:bg-red-500/10 shrink-0"
                >
                  <Trash2 className="w-3 h-3 shrink-0" />
                  <span>Remove</span>
                </button>
              </div>
            ))}
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await apiFetch('/api/customer/addresses', {
                method: 'POST',
                body: JSON.stringify({
                  label: addrLabel,
                  recipientName: addrRecipient,
                  phone: addrPhone,
                  streetAddress: addrStreet,
                  city: addrCity,
                  province: addrProvince,
                  postalCode: addrPostal,
                  isDefault: true,
                }),
              });
              setAddrStreet('');
              loadAccountData();
              notify('Address added.', 'success');
            }}
            className="lg:col-span-5 bg-[#12161E] border border-white/10 rounded-xl p-6 space-y-3"
          >
            <h3 className="font-display text-base font-semibold text-white">Add Shipping Address</h3>
            <input
              type="text"
              required
              value={addrLabel}
              onChange={(e) => setAddrLabel(e.target.value)}
              placeholder="Label (Home / Office)"
              className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
            <input
              type="text"
              required
              value={addrRecipient}
              onChange={(e) => setAddrRecipient(e.target.value)}
              placeholder="Recipient Name"
              className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
            <input
              type="text"
              required
              value={addrPhone}
              onChange={(e) => setAddrPhone(e.target.value)}
              placeholder="Phone Number"
              className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
            <input
              type="text"
              required
              value={addrStreet}
              onChange={(e) => setAddrStreet(e.target.value)}
              placeholder="Street / Unit / Barangay"
              className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                required
                value={addrCity}
                onChange={(e) => setAddrCity(e.target.value)}
                placeholder="City"
                className="bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
              />
              <input
                type="text"
                required
                value={addrProvince}
                onChange={(e) => setAddrProvince(e.target.value)}
                placeholder="Province"
                className="bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
              />
              <input
                type="text"
                required
                value={addrPostal}
                onChange={(e) => setAddrPostal(e.target.value)}
                placeholder="Postal"
                className="bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2.5 rounded-lg bg-[#0088FF] text-white text-xs font-semibold"
            >
              Save Address
            </button>
          </form>
        </div>
      )}

      {activeTab === 'wishlist' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {mergeStoreProducts(wishlist, { subsetOnly: true }).map((p) => (
              <ProductCard key={p.id} product={p} />
            ))}
        </div>
      )}

      {activeTab === 'notifications' && (
        <div className="space-y-3">
          <PushNotificationControl audience="customer" variant="panel" />
          <button
            onClick={async () => {
              await apiFetch('/api/notifications/read-all', {
                method: 'POST',
                body: JSON.stringify({ audience: 'customer' }),
              });
              loadAccountData();
              refreshNotificationCount();
            }}
            className="text-xs text-[#0088FF] hover:underline"
          >
            Mark all as read
          </button>
          {notifications.length === 0 ? (
            <p className="text-xs text-slate-400 py-4">No notifications yet.</p>
          ) : (
            notifications.map((n) => (
              <div
                key={String(n.id)}
                className={`p-4 rounded-xl border ${
                  Number(n.is_read) === 0
                    ? 'border-[#0088FF]/40 bg-[#0F1B2E]'
                    : 'border-white/10 bg-[#12161E]'
                }`}
              >
                <p className="text-sm font-semibold text-white">{String(n.title)}</p>
                <p className="text-xs text-slate-300 mt-1">{String(n.message)}</p>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export function SupportAndAboutPage({ mode }: { mode: 'support' | 'about' }) {
  const { settings, user, notify } = useApp();
  const { firebaseUser, submitCloudInquiry } = useFirebase();
  const [name, setName] = useState(user?.fullName || firebaseUser?.displayName || '');
  const [email, setEmail] = useState(user?.email || firebaseUser?.email || '');
  const [inquiryType, setInquiryType] = useState('General');
  const [referenceCode, setReferenceCode] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/inquiries', {
        method: 'POST',
        body: JSON.stringify({ name, email, inquiryType, referenceCode, subject, message }),
      });
      if (firebaseUser?.emailVerified) {
        const mappedType =
          inquiryType === 'Order Inquiry'
            ? 'Order Support'
            : inquiryType === 'Warranty & RMA'
            ? 'Warranty & RMA'
            : inquiryType === 'Trade-In / Sell Laptop'
            ? 'Trade-In / Sell Laptop'
            : 'General';
        await submitCloudInquiry({
          inquiryType: mappedType,
          subject,
          message,
        }).catch(() => {});
      }
      setSent(true);
      setSubject('');
      setMessage('');
      notify('Inquiry received by DAVAO TECH BARGAIN support.', 'success');
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to send inquiry.', 'error');
    }
  };

  const faqs = [
    {
      q: 'Which PayMongo online payment methods are supported?',
      a: 'We support GCash, Maya, Credit Card, Debit Card, and QR Ph subject to merchant activation and provider availability. Payments are verified via signed webhooks before dispatch.',
    },
    {
      q: 'Do you offer store pick up and door-to-door delivery?',
      a: 'Yes. During checkout, you can choose between Store Pick Up (₱0 shipping fee) or Door-to-Door Delivery with your complete delivery address.',
    },
    {
      q: 'How do warranty claims work?',
      a: 'Every item carries its listed store or local distributor warranty. Keep your downloadable order invoice for serial-number verification.',
    },
  ];

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-14">
      <div className="max-w-3xl space-y-3">
        <h1 className="font-display text-3xl sm:text-4xl font-bold text-white">
          {mode === 'about'
            ? 'About DAVAO TECH BARGAIN'
            : 'Customer Support & Inquiries'}
        </h1>
        <p className="text-base text-slate-300 leading-relaxed">
          {mode === 'about'
            ? 'DAVAO TECH BARGAIN supplies enthusiast-grade PC components, custom workstations, and gaming peripherals backed by centralized inventory control and PayMongo online payments.'
            : 'Submit product questions, order inquiries, or warranty requests directly to our engineering & fulfillment team.'}
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
        <div className="lg:col-span-7 bg-[#12161E] border border-white/10 rounded-xl p-6 sm:p-8">
          <h2 className="font-display text-xl font-bold text-white mb-4">Send an Inquiry</h2>
          {sent ? (
            <div className="p-5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-sm text-emerald-200 flex items-center gap-3">
              <CheckCircle2 className="w-3 h-3 shrink-0" />
              <span>Your message has been logged in our centralized support queue.</span>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Full Name"
                  className="bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
                />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Email Address"
                  className="bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <select
                  value={inquiryType}
                  onChange={(e) => setInquiryType(e.target.value)}
                  className="bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
                >
                  <option value="General">General Inquiry</option>
                  <option value="Product Inquiry">Product Inquiry</option>
                  <option value="Order Inquiry">Order Inquiry</option>
                </select>
                <input
                  type="text"
                  value={referenceCode}
                  onChange={(e) => setReferenceCode(e.target.value)}
                  placeholder="Order No. or SKU (Optional)"
                  className="bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white font-mono"
                />
              </div>
              <input
                type="text"
                required
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Subject"
                className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
              />
              <textarea
                rows={4}
                required
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="How can we help with your build or order?"
                className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
              />
              <button
                type="submit"
                className="px-6 py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB]"
              >
                Submit Inquiry
              </button>
            </form>
          )}
        </div>

        <div className="lg:col-span-5 space-y-6">
          <div className="space-y-3">
            <div>
              <h2 className="font-display text-lg font-bold text-white">Official Store Contact</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Click any contact channel below to email, call, open directions, or message our team.
              </p>
            </div>
            <StoreContactCards variant="support" />
          </div>

          <div className="bg-[#12161E] border border-white/10 rounded-xl p-6 space-y-4">
            <h2 className="font-display text-lg font-bold text-white">Frequently Asked Questions</h2>
            {faqs.map((f) => (
              <div key={f.q} className="border-t border-white/8 pt-3">
                <p className="text-sm font-semibold text-white">{f.q}</p>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">{f.a}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
