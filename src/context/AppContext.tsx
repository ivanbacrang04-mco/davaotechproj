import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { apiFetch, getAuthToken, setAuthToken } from '../lib/api.ts';
import { useFirebase } from './FirebaseContext.tsx';
import type { CartItemView, Product, StoreSettings, UserSession } from '../shared/types.ts';

export type LiveSyncTopic =
  | 'products'
  | 'inventory'
  | 'orders'
  | 'payments'
  | 'inquiries'
  | 'settings';

export interface LiveSyncEvent {
  topics: LiveSyncTopic[];
  ts: number;
  source?: 'admin' | 'staff' | 'store';
  productId?: number;
  orderId?: number;
}

export interface CategoryItem {
  id: number;
  parent_group: string;
  name: string;
  slug: string;
  product_count: number;
}

export interface BrandItem {
  id: number;
  name: string;
  slug: string;
  country: string;
}

interface ToastMsg {
  id: number;
  text: string;
  type: 'success' | 'error' | 'info';
}

interface AppContextValue {
  route: string;
  navigate: (to: string) => void;
  user: UserSession | null;
  authRestoring: boolean;
  loginSession: (token: string, user: UserSession) => void;
  logoutSession: () => void;
  refreshMe: () => Promise<void>;
  settings: Partial<StoreSettings>;
  refreshSettings: () => Promise<void>;
  categories: CategoryItem[];
  refreshCategories: () => Promise<void>;
  brands: BrandItem[];
  cart: CartItemView[];
  cartOpen: boolean;
  setCartOpen: (open: boolean) => void;
  addToCart: (product: Product, qty?: number, variantId?: number | null) => void;
  buyNow: (product: Product, qty?: number, variantId?: number | null) => void;
  updateCartQty: (productId: number, variantId: number | null, qty: number) => void;
  removeFromCart: (productId: number, variantId: number | null) => void;
  clearCart: () => void;
  wishlistIds: number[];
  toggleWishlist: (productId: number) => Promise<void>;
  compareList: Product[];
  toggleCompare: (product: Product) => void;
  compareOpen: boolean;
  setCompareOpen: (open: boolean) => void;
  quickViewProduct: Product | null;
  setQuickViewProduct: (product: Product | null) => void;
  recentlyViewed: Product[];
  recordProductView: (product: Product) => void;
  notify: (text: string, type?: 'success' | 'error' | 'info') => void;
  unreadNotifications: number;
  refreshNotificationCount: () => Promise<void>;
  subscribeLiveSync: (
    topics: LiveSyncTopic[],
    listener: (ev: LiveSyncEvent) => void
  ) => () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const { firebaseUser, cloudWishlist, toggleCloudWishlist, cloudStoreContact } = useFirebase();
  const [route, setRoute] = useState<string>(() => window.location.pathname + window.location.search);
  const [user, setUser] = useState<UserSession | null>(null);
  const [authRestoring, setAuthRestoring] = useState<boolean>(() => Boolean(getAuthToken()));
  const [settings, setSettings] = useState<Partial<StoreSettings>>({});
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [brands, setBrands] = useState<BrandItem[]>([]);
  const [cart, setCart] = useState<CartItemView[]>([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [wishlistIds, setWishlistIds] = useState<number[]>([]);
  const [compareList, setCompareList] = useState<Product[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [quickViewProduct, setQuickViewProduct] = useState<Product | null>(null);
  const [recentlyViewed, setRecentlyViewed] = useState<Product[]>(() => {
    try {
      const raw = localStorage.getItem('dtb_recent_views');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return [];
  });
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const [unreadNotifications, setUnreadNotifications] = useState(0);

  useEffect(() => {
    if (!user && firebaseUser?.emailVerified) {
      const ids = cloudWishlist
        .map((w) => Number(w.productId))
        .filter((n) => Number.isFinite(n) && n > 0);
      setWishlistIds(ids);
    }
  }, [user, firebaseUser, cloudWishlist]);

  useEffect(() => {
    const handlePop = () => {
      setRoute(window.location.pathname + window.location.search);
    };
    window.addEventListener('popstate', handlePop);
    return () => window.removeEventListener('popstate', handlePop);
  }, []);

  const navigate = useCallback((to: string) => {
    if (to === window.location.pathname + window.location.search) return;
    window.history.pushState({}, '', to);
    setRoute(to);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const notify = useCallback((text: string, type: 'success' | 'error' | 'info' = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev, { id, text, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const refreshSettings = useCallback(async () => {
    try {
      const s = await apiFetch<Partial<StoreSettings>>('/api/store/settings');
      setSettings(s);
    } catch {
      // ignore transient error
    }
  }, []);

  const syncListenersRef = useRef<
    Set<{ topics: LiveSyncTopic[]; listener: (ev: LiveSyncEvent) => void }>
  >(new Set());
  const cartLenRef = useRef(0);
  const quickViewIdRef = useRef<number | null>(null);

  useEffect(() => {
    cartLenRef.current = cart.length;
  }, [cart.length]);

  useEffect(() => {
    quickViewIdRef.current = quickViewProduct?.id ?? null;
  }, [quickViewProduct?.id]);

  const subscribeLiveSync = useCallback(
    (topics: LiveSyncTopic[], listener: (ev: LiveSyncEvent) => void) => {
      const entry = { topics, listener };
      syncListenersRef.current.add(entry);
      return () => {
        syncListenersRef.current.delete(entry);
      };
    },
    []
  );

  const refreshCategories = useCallback(async () => {
    try {
      const cats = await apiFetch<CategoryItem[]>('/api/categories');
      if (Array.isArray(cats)) setCategories(cats);
    } catch {
      // ignore transient error
    }
  }, []);

  const refreshStorefrontMetadata = useCallback(() => {
    refreshSettings();
    void refreshCategories();
    apiFetch<BrandItem[]>('/api/brands')
      .then((rows) => {
        if (Array.isArray(rows)) setBrands(rows);
      })
      .catch(() => {});
  }, [refreshSettings, refreshCategories]);

  const syncLiveCartAndQuickView = useCallback(async () => {
    if (cartLenRef.current === 0 && !quickViewIdRef.current) return;
    try {
      const allProducts = await apiFetch<Product[]>('/api/products');
      if (!Array.isArray(allProducts)) return;
      const byId = new Map(allProducts.map((p) => [p.id, p]));
      if (quickViewIdRef.current) {
        const updatedQv = byId.get(quickViewIdRef.current);
        if (updatedQv) {
          setQuickViewProduct(updatedQv);
        }
      }
      if (cartLenRef.current > 0) {
        setCart((prev) =>
          prev.map((item) => {
            const p = byId.get(item.product_id);
            if (!p) return item;
            const chosenVariant = item.variant_id
              ? p.variants.find((v) => v.id === item.variant_id)
              : undefined;
            const basePrice = p.sale_price_centavos ?? p.price_centavos;
            const unitPrice = basePrice + (chosenVariant?.price_delta_centavos || 0);
            const liveStock = p.status === 'Active' ? p.stock_qty : 0;
            const clampedQty =
              liveStock > 0 ? Math.min(liveStock, Math.max(1, item.quantity)) : item.quantity;
            return {
              ...item,
              stock_qty: liveStock,
              unit_price_centavos: unitPrice,
              product_name: chosenVariant ? `${p.name} (${chosenVariant.variant_name})` : p.name,
              quantity: clampedQty,
            };
          })
        );
      }
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    refreshStorefrontMetadata();
  }, [refreshStorefrontMetadata]);

  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/events');
    let hasConnectedOnce = false;

    const dispatchSync = (evData: LiveSyncEvent) => {
      if (evData.topics.includes('settings')) {
        refreshSettings();
      }
      if (evData.topics.includes('products')) {
        apiFetch<CategoryItem[]>('/api/categories')
          .then((rows) => {
            if (Array.isArray(rows)) setCategories(rows);
          })
          .catch(() => {});
        apiFetch<BrandItem[]>('/api/brands')
          .then((rows) => {
            if (Array.isArray(rows)) setBrands(rows);
          })
          .catch(() => {});
      }
      if (evData.topics.includes('products') || evData.topics.includes('inventory')) {
        void syncLiveCartAndQuickView();
      }
      for (const entry of syncListenersRef.current) {
        if (entry.topics.some((t) => evData.topics.includes(t))) {
          entry.listener(evData);
        }
      }
    };

    es.addEventListener('connected', (msg) => {
      try {
        const parsed = JSON.parse((msg as MessageEvent).data || '{}') as { live?: boolean };
        if (parsed.live === false) {
          es.close();
          return;
        }
      } catch {
        // ignore parse issues and treat as live stream
      }
      if (hasConnectedOnce) {
        dispatchSync({
          topics: ['products', 'inventory', 'orders', 'payments', 'inquiries', 'settings'],
          ts: Date.now(),
        });
      }
      hasConnectedOnce = true;
    });

    es.addEventListener('sync', (msg) => {
      try {
        const parsed = JSON.parse((msg as MessageEvent).data) as LiveSyncEvent;
        if (Array.isArray(parsed?.topics)) {
          dispatchSync(parsed);
        }
      } catch {
        // ignore malformed frame
      }
    });

    return () => {
      es.close();
    };
  }, [refreshSettings, syncLiveCartAndQuickView]);

  const refreshNotificationCount = useCallback(async () => {
    if (!user) {
      setUnreadNotifications(0);
      return;
    }
    try {
      const audience =
        user.role === 'Customer'
          ? 'customer'
          : user.role === 'Super Admin' || user.role === 'Admin'
          ? 'admin'
          : 'staff';
      const rows = await apiFetch<{ is_read: number }[]>(`/api/notifications?audience=${audience}`);
      setUnreadNotifications(rows.filter((r) => !r.is_read).length);
    } catch {
      // ignore
    }
  }, [user]);

  const refreshMe = useCallback(async () => {
    try {
      const data = await apiFetch<{ user: UserSession }>('/api/auth/me');
      setUser(data.user);
      if (data.user.role === 'Customer') {
        const wl = await apiFetch<Product[]>('/api/customer/wishlist');
        setWishlistIds(wl.map((p) => p.id));
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const token = getAuthToken();
    if (!token) {
      setAuthRestoring(false);
      return;
    }
    let active = true;
    apiFetch<{ user: UserSession }>('/api/auth/me')
      .then((data) => {
        if (!active) return;
        setUser(data.user);
        if (data.user.role === 'Customer') {
          apiFetch<Product[]>('/api/customer/wishlist')
            .then((wl) => {
              if (active) setWishlistIds(wl.map((p) => p.id));
            })
            .catch(() => {});
        }
      })
      .catch(() => {
        if (!active) return;
        setAuthToken(null);
        setUser(null);
      })
      .finally(() => {
        if (active) setAuthRestoring(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    refreshNotificationCount();
  }, [refreshNotificationCount]);

  const loginSession = useCallback(
    (token: string, nextUser: UserSession) => {
      setAuthToken(token);
      setUser(nextUser);
      if (nextUser.role === 'Customer') {
        apiFetch<Product[]>('/api/customer/wishlist')
          .then((wl) => setWishlistIds(wl.map((p) => p.id)))
          .catch(() => {});
      }
    },
    []
  );

  const logoutSession = useCallback(() => {
    setAuthToken(null);
    setUser(null);
    setWishlistIds([]);
    setUnreadNotifications(0);
    notify('Signed out.', 'info');
  }, [notify]);

  const addToCart = useCallback(
    (product: Product, qty = 1, variantId: number | null = null) => {
      if (product.stock_qty <= 0 || product.status !== 'Active') {
        notify('This component is currently out of stock.', 'error');
        return;
      }
      const chosenVariant = variantId ? product.variants.find((v) => v.id === variantId) : undefined;
      const basePrice = product.sale_price_centavos ?? product.price_centavos;
      const unitPrice = basePrice + (chosenVariant?.price_delta_centavos || 0);
      const sku = chosenVariant ? `${product.sku}-${chosenVariant.sku_suffix}` : product.sku;
      const imageUrl = product.images[0]?.image_url || '';

      setCart((prev) => {
        const idx = prev.findIndex((i) => i.product_id === product.id && i.variant_id === variantId);
        if (idx >= 0) {
          const nextQty = Math.min(product.stock_qty, prev[idx].quantity + qty);
          const updated = [...prev];
          updated[idx] = { ...updated[idx], quantity: nextQty, stock_qty: product.stock_qty };
          return updated;
        }
        return [
          ...prev,
          {
            id: Date.now() + Math.floor(Math.random() * 1000),
            product_id: product.id,
            variant_id: variantId,
            variant_name: chosenVariant?.variant_name,
            quantity: Math.min(product.stock_qty, qty),
            product_name: chosenVariant ? `${product.name} (${chosenVariant.variant_name})` : product.name,
            sku,
            unit_price_centavos: unitPrice,
            stock_qty: product.stock_qty,
            image_url: imageUrl,
            category_name: product.category_name,
          },
        ];
      });
      const addedQty = Math.min(product.stock_qty, Math.max(1, qty));
      notify(`Added ${addedQty} × ${product.name} to cart.`, 'success');
    },
    [notify]
  );

  const buyNow = useCallback(
    (product: Product, qty = 1, variantId: number | null = null) => {
      if (product.stock_qty <= 0 || product.status !== 'Active') {
        notify('This component is currently out of stock.', 'error');
        return;
      }
      const chosenVariant = variantId ? product.variants.find((v) => v.id === variantId) : undefined;
      const basePrice = product.sale_price_centavos ?? product.price_centavos;
      const unitPrice = basePrice + (chosenVariant?.price_delta_centavos || 0);
      const sku = chosenVariant ? `${product.sku}-${chosenVariant.sku_suffix}` : product.sku;
      const imageUrl = product.images[0]?.image_url || '';
      const targetQty = Math.min(product.stock_qty, Math.max(1, qty));

      setCart((prev) => {
        const idx = prev.findIndex((i) => i.product_id === product.id && i.variant_id === variantId);
        if (idx >= 0) {
          const updated = [...prev];
          updated[idx] = {
            ...updated[idx],
            quantity: targetQty,
            stock_qty: product.stock_qty,
            unit_price_centavos: unitPrice,
            product_name: chosenVariant ? `${product.name} (${chosenVariant.variant_name})` : product.name,
            image_url: imageUrl,
            category_name: product.category_name,
          };
          return updated;
        }
        return [
          ...prev,
          {
            id: Date.now() + Math.floor(Math.random() * 1000),
            product_id: product.id,
            variant_id: variantId,
            variant_name: chosenVariant?.variant_name,
            quantity: targetQty,
            product_name: chosenVariant ? `${product.name} (${chosenVariant.variant_name})` : product.name,
            sku,
            unit_price_centavos: unitPrice,
            stock_qty: product.stock_qty,
            image_url: imageUrl,
            category_name: product.category_name,
          },
        ];
      });
      setCartOpen(false);
      navigate('/checkout');
    },
    [notify, navigate]
  );

  const updateCartQty = useCallback((productId: number, variantId: number | null, qty: number) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.product_id === productId && item.variant_id === variantId) {
            const clamped = Math.min(item.stock_qty, Math.max(0, qty));
            return { ...item, quantity: clamped };
          }
          return item;
        })
        .filter((i) => i.quantity > 0)
    );
  }, []);

  const removeFromCart = useCallback((productId: number, variantId: number | null) => {
    setCart((prev) => prev.filter((i) => !(i.product_id === productId && i.variant_id === variantId)));
  }, []);

  const clearCart = useCallback(() => setCart([]), []);

  const toggleWishlist = useCallback(
    async (productId: number) => {
      if (!user && firebaseUser?.emailVerified) {
        try {
          const allProducts = await apiFetch<Product[]>('/api/products');
          const match = allProducts.find((p) => p.id === productId);
          if (match) {
            const saved = await toggleCloudWishlist(match);
            notify(saved ? 'Saved to cloud wishlist.' : 'Removed from cloud wishlist.', 'success');
            return;
          }
        } catch (err: unknown) {
          notify(err instanceof Error ? err.message : 'Unable to update cloud wishlist.', 'error');
          return;
        }
      }
      if (!user) {
        setWishlistIds((prev) => {
          const exists = prev.includes(productId);
          notify(exists ? 'Removed from wishlist.' : 'Saved to wishlist.', 'success');
          return exists ? prev.filter((id) => id !== productId) : [...prev, productId];
        });
        return;
      }
      try {
        const res = await apiFetch<{ saved: boolean }>(`/api/customer/wishlist/${productId}`, {
          method: 'POST',
        });
        setWishlistIds((prev) =>
          res.saved ? [...new Set([...prev, productId])] : prev.filter((id) => id !== productId)
        );
        notify(res.saved ? 'Saved to wishlist.' : 'Removed from wishlist.', 'success');
      } catch (err: unknown) {
        notify(err instanceof Error ? err.message : 'Unable to update wishlist.', 'error');
      }
    },
    [user, firebaseUser, toggleCloudWishlist, notify]
  );

  const toggleCompare = useCallback(
    (product: Product) => {
      setCompareList((prev) => {
        const exists = prev.some((p) => p.id === product.id);
        if (exists) {
          return prev.filter((p) => p.id !== product.id);
        }
        if (prev.length >= 3) {
          notify('Compare up to 3 products side-by-side.', 'info');
          return [...prev.slice(1), product];
        }
        notify(`Added ${product.name} to comparison.`, 'info');
        return [...prev, product];
      });
    },
    [notify]
  );

  const recordProductView = useCallback((product: Product) => {
    setRecentlyViewed((prev) => {
      const next = [product, ...prev.filter((p) => p.id !== product.id)].slice(0, 6);
      try {
        localStorage.setItem('dtb_recent_views', JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, []);

  const mergedSettings = useMemo<Partial<StoreSettings>>(() => {
    if (!cloudStoreContact) return settings;
    return {
      ...settings,
      store_name: cloudStoreContact.storeName || settings.store_name || 'DAVAO TECH BARGAIN',
      store_email: cloudStoreContact.storeEmail ?? settings.store_email ?? '',
      store_phone: cloudStoreContact.storePhone ?? settings.store_phone ?? '',
      store_address: cloudStoreContact.storeAddress ?? settings.store_address ?? '',
      facebook_url: cloudStoreContact.facebookUrl ?? settings.facebook_url ?? '',
      messenger_url: cloudStoreContact.messengerUrl ?? settings.messenger_url ?? '',
    };
  }, [settings, cloudStoreContact]);

  return (
    <AppContext.Provider
      value={{
        route,
        navigate,
        user,
        authRestoring,
        loginSession,
        logoutSession,
        refreshMe,
        settings: mergedSettings,
        refreshSettings,
        categories,
        refreshCategories,
        brands,
        cart,
        cartOpen,
        setCartOpen,
        addToCart,
        buyNow,
        updateCartQty,
        removeFromCart,
        clearCart,
        wishlistIds,
        toggleWishlist,
        compareList,
        toggleCompare,
        compareOpen,
        setCompareOpen,
        quickViewProduct,
        setQuickViewProduct,
        recentlyViewed,
        recordProductView,
        notify,
        unreadNotifications,
        refreshNotificationCount,
        subscribeLiveSync,
      }}
    >
      {children}
      {/* Toast Notifications */}
      <div className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 max-w-sm pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto px-4 py-3 rounded-lg border text-sm font-medium shadow-lg transition-all ${
              t.type === 'error'
                ? 'bg-[#191216] border-red-500/40 text-red-200'
                : t.type === 'success'
                ? 'bg-[#0F1722] border-[#0088FF]/50 text-[#F4F6FA]'
                : 'bg-[#12161E] border-white/15 text-[#F4F6FA]'
            }`}
          >
            {t.text}
          </div>
        ))}
      </div>
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}

export function useLiveSync(
  topics: LiveSyncTopic[],
  onSync: (ev: LiveSyncEvent) => void
): void {
  const { subscribeLiveSync } = useApp();
  const callbackRef = useRef(onSync);
  callbackRef.current = onSync;
  const topicsKey = topics.join(',');

  useEffect(() => {
    const topicList = topicsKey.split(',').filter(Boolean) as LiveSyncTopic[];
    return subscribeLiveSync(topicList, (ev) => {
      callbackRef.current(ev);
    });
  }, [subscribeLiveSync, topicsKey]);
}
