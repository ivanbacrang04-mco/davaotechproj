import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { apiFetch, getAuthToken, setAuthToken, syncClientAuthEpoch } from '../lib/api.ts';
import {
  deriveProductDocId,
  getAdminCatalogVault,
  getAdminSettingsVault,
  getAdminStockOverrides,
  getCatalogDeletedMap,
  getLocalStockOverrides,
} from '../lib/storeVault.ts';
import { useFirebase, type CloudCatalogProduct } from './FirebaseContext.tsx';
import { saveAdminSelfSnapshot } from '../lib/adminVault.ts';
import { saveStaffSelfSnapshot } from '../lib/staffVault.ts';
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
  mergeStoreProducts: (
    apiProducts: Product[],
    filters?: {
      q?: string;
      group?: string;
      category?: string;
      brand?: string;
      minPrice?: number;
      maxPrice?: number;
      onSale?: boolean;
      inStock?: boolean;
      sort?: string;
    }
  ) => Product[];
  findFallbackProductBySlug: (slug: string) => Product | null;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const {
    firebaseUser,
    isBootstrapAdmin,
    cloudWishlist,
    toggleCloudWishlist,
    cloudStoreContact,
    cloudCatalog,
    cloudCategories,
    syncCategoriesToCloud,
    cloudBrands,
    syncBrandsToCloud,
  } = useFirebase();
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
  const [stockRevision, setStockRevision] = useState(0);

  useEffect(() => {
    const onStockUpdated = () => setStockRevision((r) => r + 1);
    window.addEventListener('dtb:stock-updated', onStockUpdated);
    return () => window.removeEventListener('dtb:stock-updated', onStockUpdated);
  }, []);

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

  useEffect(() => {
    if (!isBootstrapAdmin) return;
    if (categories.length > 0 && cloudCategories.length === 0) {
      void syncCategoriesToCloud(categories).catch(() => 0);
    }
  }, [isBootstrapAdmin, categories, cloudCategories.length, syncCategoriesToCloud]);

  useEffect(() => {
    if (!isBootstrapAdmin) return;
    if (brands.length > 0 && cloudBrands.length === 0) {
      void syncBrandsToCloud(brands).catch(() => 0);
    }
  }, [isBootstrapAdmin, brands, cloudBrands.length, syncBrandsToCloud]);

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
      const data = await apiFetch<{
        user: UserSession;
        authEpoch?: string;
        adminSnapshot?: string;
        staffSnapshot?: string;
      }>('/api/auth/me');
      if (syncClientAuthEpoch(data.authEpoch)) {
        setAuthToken(null);
        setUser(null);
        return;
      }
      setUser(data.user);
      if (data.adminSnapshot) {
        saveAdminSelfSnapshot(data.user, data.adminSnapshot);
      }
      if (data.staffSnapshot) {
        saveStaffSelfSnapshot(data.user, data.staffSnapshot);
      }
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
      apiFetch<{ authEpoch?: string }>('/api/auth/bootstrap-status')
        .then((s) => {
          syncClientAuthEpoch(s.authEpoch);
        })
        .catch(() => {});
      setAuthRestoring(false);
      return;
    }
    let active = true;
    apiFetch<{
      user: UserSession;
      authEpoch?: string;
      adminSnapshot?: string;
      staffSnapshot?: string;
    }>('/api/auth/me')
      .then((data) => {
        if (!active) return;
        if (syncClientAuthEpoch(data.authEpoch)) {
          setAuthToken(null);
          setUser(null);
          return;
        }
        if (data.user.role !== 'Customer' && !data.user.gmailConnected) {
          setAuthToken(null);
          setUser(null);
          return;
        }
        if (data.adminSnapshot) {
          saveAdminSelfSnapshot(data.user, data.adminSnapshot);
        }
        if (data.staffSnapshot) {
          saveStaffSelfSnapshot(data.user, data.staffSnapshot);
        }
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
        apiFetch<{ authEpoch?: string }>('/api/auth/bootstrap-status')
          .then((s) => {
            syncClientAuthEpoch(s.authEpoch);
          })
          .catch(() => {});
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
    const localVault = getAdminSettingsVault()?.settings;
    const pickText = (...vals: Array<string | undefined | null>) => {
      for (const v of vals) {
        if (typeof v === 'string' && v.trim() !== '') return v.trim();
      }
      return '';
    };
    const pickImage = (...vals: Array<string | undefined | null>) => {
      for (const v of vals) {
        if (typeof v === 'string' && v.trim() !== '' && !v.trim().startsWith('/uploads/')) {
          return v.trim();
        }
      }
      for (const v of vals) {
        if (typeof v === 'string' && v.trim() !== '') return v.trim();
      }
      return '';
    };
    const dbHasConfiguredContact = Boolean(
      settings.store_email ||
        settings.store_phone ||
        settings.facebook_url ||
        settings.messenger_url ||
        settings.gcash_account_name ||
        settings.bpi_account_name
    );

    const boolToFlag = (val: boolean | undefined, fallback: string | undefined) => {
      if (val !== undefined) return val ? '1' : '0';
      return fallback ?? '1';
    };

    return {
      ...settings,
      store_name: pickText(settings.store_name, cloudStoreContact?.storeName, localVault?.store_name) || 'DAVAO TECH BARGAIN',
      store_tagline: pickText(settings.store_tagline, cloudStoreContact?.storeTagline, localVault?.store_tagline),
      store_email: pickText(settings.store_email, cloudStoreContact?.storeEmail, localVault?.store_email),
      store_phone: pickText(settings.store_phone, cloudStoreContact?.storePhone, localVault?.store_phone),
      store_address: pickText(settings.store_address, cloudStoreContact?.storeAddress, localVault?.store_address),
      facebook_url: pickText(settings.facebook_url, cloudStoreContact?.facebookUrl, localVault?.facebook_url),
      messenger_url: pickText(settings.messenger_url, cloudStoreContact?.messengerUrl, localVault?.messenger_url),
      shipping_mode: dbHasConfiguredContact
        ? settings.shipping_mode || cloudStoreContact?.shippingMode || localVault?.shipping_mode || 'free'
        : cloudStoreContact?.shippingMode || localVault?.shipping_mode || settings.shipping_mode || 'free',
      shipping_base_fee_centavos: dbHasConfiguredContact
        ? settings.shipping_base_fee_centavos ?? String(cloudStoreContact?.shippingBaseFeeCentavos ?? localVault?.shipping_base_fee_centavos ?? '0')
        : String(cloudStoreContact?.shippingBaseFeeCentavos ?? localVault?.shipping_base_fee_centavos ?? settings.shipping_base_fee_centavos ?? '0'),
      shipping_flat_fee_centavos: dbHasConfiguredContact
        ? settings.shipping_flat_fee_centavos ?? String(cloudStoreContact?.shippingFlatFeeCentavos ?? localVault?.shipping_flat_fee_centavos ?? '0')
        : String(cloudStoreContact?.shippingFlatFeeCentavos ?? localVault?.shipping_flat_fee_centavos ?? settings.shipping_flat_fee_centavos ?? '0'),
      free_shipping_threshold_centavos: dbHasConfiguredContact
        ? settings.free_shipping_threshold_centavos ?? String(cloudStoreContact?.freeShippingThresholdCentavos ?? localVault?.free_shipping_threshold_centavos ?? '0')
        : String(cloudStoreContact?.freeShippingThresholdCentavos ?? localVault?.free_shipping_threshold_centavos ?? settings.free_shipping_threshold_centavos ?? '0'),
      paymongo_mode: dbHasConfiguredContact
        ? settings.paymongo_mode || cloudStoreContact?.paymongoMode || localVault?.paymongo_mode || 'test'
        : cloudStoreContact?.paymongoMode || localVault?.paymongo_mode || settings.paymongo_mode || 'test',
      gcash_enabled: dbHasConfiguredContact
        ? settings.gcash_enabled ?? boolToFlag(cloudStoreContact?.gcashEnabled, localVault?.gcash_enabled)
        : cloudStoreContact ? boolToFlag(cloudStoreContact.gcashEnabled, localVault?.gcash_enabled) : localVault?.gcash_enabled ?? settings.gcash_enabled ?? '1',
      gcash_mode: dbHasConfiguredContact
        ? settings.gcash_mode || cloudStoreContact?.gcashMode || localVault?.gcash_mode || 'direct_qr'
        : cloudStoreContact?.gcashMode || localVault?.gcash_mode || settings.gcash_mode || 'direct_qr',
      gcash_account_name: pickText(settings.gcash_account_name, cloudStoreContact?.gcashAccountName, localVault?.gcash_account_name),
      gcash_account_number: pickText(settings.gcash_account_number, cloudStoreContact?.gcashAccountNumber, localVault?.gcash_account_number),
      gcash_qr_url: pickImage(settings.gcash_qr_url, cloudStoreContact?.gcashQrUrl, localVault?.gcash_qr_url),
      gcash_instructions: pickText(settings.gcash_instructions, cloudStoreContact?.gcashInstructions, localVault?.gcash_instructions),
      bpi_enabled: dbHasConfiguredContact
        ? settings.bpi_enabled ?? boolToFlag(cloudStoreContact?.bpiEnabled, localVault?.bpi_enabled)
        : cloudStoreContact ? boolToFlag(cloudStoreContact.bpiEnabled, localVault?.bpi_enabled) : localVault?.bpi_enabled ?? settings.bpi_enabled ?? '1',
      bpi_account_name: pickText(settings.bpi_account_name, cloudStoreContact?.bpiAccountName, localVault?.bpi_account_name),
      bpi_account_number: pickText(settings.bpi_account_number, cloudStoreContact?.bpiAccountNumber, localVault?.bpi_account_number),
      bpi_qr_url: pickImage(settings.bpi_qr_url, cloudStoreContact?.bpiQrUrl, localVault?.bpi_qr_url),
      bpi_instructions: pickText(settings.bpi_instructions, cloudStoreContact?.bpiInstructions, localVault?.bpi_instructions),
      cod_enabled: dbHasConfiguredContact
        ? settings.cod_enabled ?? boolToFlag(cloudStoreContact?.codEnabled, localVault?.cod_enabled)
        : cloudStoreContact ? boolToFlag(cloudStoreContact.codEnabled, localVault?.cod_enabled) : localVault?.cod_enabled ?? settings.cod_enabled ?? '1',
      cash_payment_enabled: dbHasConfiguredContact
        ? settings.cash_payment_enabled ?? boolToFlag(cloudStoreContact?.cashPaymentEnabled, localVault?.cash_payment_enabled)
        : cloudStoreContact ? boolToFlag(cloudStoreContact.cashPaymentEnabled, localVault?.cash_payment_enabled) : localVault?.cash_payment_enabled ?? settings.cash_payment_enabled ?? '1',
    };
  }, [settings, cloudStoreContact]);

  const mergedCategories = useMemo<CategoryItem[]>(() => {
    const bySlug = new Map<string, CategoryItem>();
    for (const c of cloudCategories) {
      const slug = c.slug.trim().toLowerCase();
      if (!slug) continue;
      bySlug.set(slug, {
        id: c.numericId || Number(c.categoryId.replace(/\D/g, '')) || 1,
        parent_group: c.parentGroup,
        name: c.name,
        slug: c.slug,
        product_count: c.productCount,
      });
    }
    for (const sqlCat of categories) {
      const slug = sqlCat.slug.trim().toLowerCase();
      if (!slug) continue;
      bySlug.set(slug, sqlCat);
    }
    return Array.from(bySlug.values());
  }, [categories, cloudCategories]);

  const mergedBrands = useMemo<BrandItem[]>(() => {
    const bySlug = new Map<string, BrandItem>();
    for (const b of cloudBrands) {
      const slug = b.slug.trim().toLowerCase();
      if (!slug) continue;
      bySlug.set(slug, {
        id: b.numericId || Number(b.brandId.replace(/\D/g, '')) || 1,
        name: b.name,
        slug: b.slug,
        country: b.country,
      });
    }
    for (const sqlBrand of brands) {
      const slug = sqlBrand.slug.trim().toLowerCase();
      if (!slug) continue;
      bySlug.set(slug, sqlBrand);
    }
    return Array.from(bySlug.values());
  }, [brands, cloudBrands]);

  const fallbackCatalogProducts = useMemo<Product[]>(() => {
    const deletedMap = getCatalogDeletedMap();
    const localVault = getAdminCatalogVault();
    const adminStockMap = getAdminStockOverrides();
    const catById = new Map(mergedCategories.map((c) => [c.id, c]));
    const brandById = new Map(mergedBrands.map((b) => [b.id, b]));

    const toProduct = (
      src:
        | CloudCatalogProduct
        | {
            id?: number;
            productKey?: string;
            sku: string;
            name: string;
            slug: string;
            brandId: number;
            brandName: string;
            categoryId: number;
            categoryIds?: number[];
            categoryIdsCsv?: string;
            categoryName: string;
            model: string;
            description: string;
            warrantyInfo: string;
            priceCentavos: number;
            salePriceCentavos: number | null;
            stockQty: number;
            status: 'Active' | 'Inactive' | 'Out of Stock';
            isFeatured: boolean;
            primaryImageUrl: string;
          }
    ): Product | null => {
      const sku = String(src.sku || '').trim().toUpperCase();
      if (!sku) return null;
      const numericId =
        Number((src as { id?: number; productId?: string }).id ?? (src as { productId?: string }).productId) ||
        Math.abs(
          Array.from(sku).reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 7)
        ) ||
        1000;
      const docKey = deriveProductDocId((src as { productId?: string; productKey?: string }).productId || (src as { productKey?: string }).productKey || numericId);
      const skuKey = `sku_${deriveProductDocId(sku)}`;
      if (docKey in deletedMap || skuKey in deletedMap) return null;

      const parsedCats =
        Array.isArray((src as { categoryIds?: number[] }).categoryIds)
          ? (src as { categoryIds: number[] }).categoryIds
          : String((src as { categoryIdsCsv?: string }).categoryIdsCsv || src.categoryId || '1')
              .split(',')
              .map(Number)
              .filter((n) => Number.isInteger(n) && n > 0);
      const primaryCatId = src.categoryId || parsedCats[0] || 1;
      const catMeta = catById.get(primaryCatId);
      const brandMeta = brandById.get(src.brandId);
      const saleCentavos = src.salePriceCentavos && src.salePriceCentavos > 0 ? src.salePriceCentavos : null;
      const imgUrl = String(src.primaryImageUrl || '/src/assets/images/pc_chassis_airflow_1796350821547.jpg').trim();
      const adminOverride = adminStockMap[sku];
      const resolvedStockQty = adminOverride ? adminOverride.stockQty : src.stockQty;
      const resolvedStatus: Product['status'] = adminOverride
        ? src.status === 'Inactive'
          ? 'Inactive'
          : resolvedStockQty <= 0
          ? 'Out of Stock'
          : 'Active'
        : src.status;

      return {
        id: numericId,
        sku,
        name: src.name,
        slug: src.slug,
        brand_id: src.brandId || brandMeta?.id || 1,
        brand_name: brandMeta?.name || src.brandName || 'Davao Tech Bargain',
        category_id: primaryCatId,
        category_ids: parsedCats.length > 0 ? parsedCats : [primaryCatId],
        category_name: src.categoryName || catMeta?.name || 'Laptops',
        category_slug: catMeta?.slug || 'laptops',
        parent_group: catMeta?.parent_group || 'LAPTOPS',
        model: src.model || '',
        description: src.description || '',
        specs: {},
        compatibility: {},
        price_centavos: src.priceCentavos,
        sale_price_centavos: saleCentavos,
        warranty_info: src.warrantyInfo || '1 Year Local Warranty',
        status: resolvedStatus,
        is_featured: src.isFeatured ? 1 : 0,
        is_bestseller: 0,
        is_new_arrival: 1,
        rating_avg: 5,
        review_count: 0,
        stock_qty: resolvedStockQty,
        reserved_qty: 0,
        low_stock_threshold: 5,
        warehouse_location: 'Main Hub',
        images: imgUrl
          ? [{ id: numericId * 10 + 1, image_url: imgUrl, alt_text: src.name, is_primary: 1 }]
          : [],
        variants: [],
      };
    };

    const bySku = new Map<string, Product>();
    for (const v of localVault) {
      const converted = toProduct(v);
      if (converted && converted.status !== 'Inactive') {
        bySku.set(converted.sku, converted);
      }
    }
    for (const c of cloudCatalog) {
      const converted = toProduct(c);
      if (converted && converted.status !== 'Inactive') {
        bySku.set(converted.sku, converted);
      }
    }
    return Array.from(bySku.values());
  }, [cloudCatalog, mergedCategories, mergedBrands, stockRevision]);

  const mergeStoreProducts = useCallback(
    (
      apiProducts: Product[],
      filters?: {
        q?: string;
        group?: string;
        category?: string;
        brand?: string;
        minPrice?: number;
        maxPrice?: number;
        onSale?: boolean;
        inStock?: boolean;
        sort?: string;
      }
    ): Product[] => {
      const deletedMap = getCatalogDeletedMap();
      const adminStockMap = getAdminStockOverrides();
      const localStockMap = getLocalStockOverrides();
      const cloudBySku = new Map(cloudCatalog.map((c) => [c.sku.trim().toUpperCase(), c]));
      const cloudById = new Map(cloudCatalog.map((c) => [deriveProductDocId(c.productId), c]));
      const fallbackBySku = new Map(fallbackCatalogProducts.map((p) => [p.sku.toUpperCase(), p]));
      const fallbackById = new Map(fallbackCatalogProducts.map((p) => [p.id, p]));

      const applyLocalStockOverlay = (product: Product): Product => {
        const skuUpper = product.sku.toUpperCase();
        const adminOverride = adminStockMap[skuUpper];
        let baseProduct = product;
        if (adminOverride) {
          const adminNextStatus: Product['status'] =
            baseProduct.status === 'Inactive'
              ? 'Inactive'
              : adminOverride.stockQty <= 0
              ? 'Out of Stock'
              : 'Active';
          baseProduct = {
            ...baseProduct,
            stock_qty: adminOverride.stockQty,
            status: adminNextStatus,
          };
        }

        const override = localStockMap[skuUpper];
        if (!override) return baseProduct;
        if (adminOverride && adminOverride.updatedAt > override.updatedAt) {
          return baseProduct;
        }
        if (override.baselineStock !== baseProduct.stock_qty) return baseProduct;
        const nextStock = Math.max(0, baseProduct.stock_qty - override.deductedQty);
        const nextStatus: Product['status'] =
          baseProduct.status === 'Inactive'
            ? 'Inactive'
            : nextStock <= 0
            ? 'Out of Stock'
            : 'Active';
        return {
          ...baseProduct,
          stock_qty: nextStock,
          status: nextStatus,
        };
      };

      const mergedMap = new Map<string, Product>();
      for (const prod of apiProducts) {
        const skuUpper = prod.sku.toUpperCase();
        const docKey = deriveProductDocId(prod.id);
        const skuKey = `sku_${deriveProductDocId(skuUpper)}`;
        if (docKey in deletedMap || skuKey in deletedMap) continue;

        const cloudMatch = cloudBySku.get(skuUpper) || cloudById.get(docKey);
        const fallbackMatch = fallbackBySku.get(skuUpper) || fallbackById.get(prod.id);
        const currentImg = prod.images?.[0]?.image_url || '';
        const shouldHealImage =
          fallbackMatch?.images?.[0]?.image_url &&
          (!currentImg || currentImg.startsWith('/uploads/')) &&
          !fallbackMatch.images[0].image_url.startsWith('/uploads/');

        let merged: Product = shouldHealImage ? { ...prod, images: fallbackMatch.images } : prod;
        if (cloudMatch) {
          const cloudSale =
            cloudMatch.salePriceCentavos > 0 ? cloudMatch.salePriceCentavos : null;
          merged = {
            ...merged,
            name: cloudMatch.name || merged.name,
            price_centavos:
              cloudMatch.priceCentavos > 0 ? cloudMatch.priceCentavos : merged.price_centavos,
            sale_price_centavos: cloudSale,
            stock_qty: cloudMatch.stockQty,
            status: cloudMatch.status,
            is_featured: cloudMatch.isFeatured ? 1 : 0,
          };
        }

        mergedMap.set(skuUpper, applyLocalStockOverlay(merged));
      }

      for (const fb of fallbackCatalogProducts) {
        const skuUpper = fb.sku.toUpperCase();
        if (!mergedMap.has(skuUpper)) {
          mergedMap.set(skuUpper, applyLocalStockOverlay(fb));
        }
      }

      let list = Array.from(mergedMap.values()).filter((p) => p.status !== 'Inactive');

      if (filters) {
        const qNorm = (filters.q || '').trim().toLowerCase();
        if (qNorm) {
          list = list.filter(
            (p) =>
              p.name.toLowerCase().includes(qNorm) ||
              p.sku.toLowerCase().includes(qNorm) ||
              p.brand_name.toLowerCase().includes(qNorm) ||
              p.category_name.toLowerCase().includes(qNorm)
          );
        }
        if (filters.group) {
          const g = filters.group.trim().toUpperCase();
          list = list.filter(
            (p) =>
              p.parent_group.toUpperCase() === g ||
              Boolean(p.categories?.some((c) => c.parent_group.toUpperCase() === g))
          );
        }
        if (filters.category) {
          const catSlug = filters.category.trim().toLowerCase();
          list = list.filter(
            (p) =>
              p.category_slug.toLowerCase() === catSlug ||
              Boolean(p.categories?.some((c) => c.slug.toLowerCase() === catSlug))
          );
        }
        if (filters.brand) {
          const bSlug = filters.brand.trim().toLowerCase();
          const matchedBrand = mergedBrands.find((b) => b.slug.toLowerCase() === bSlug);
          list = list.filter(
            (p) =>
              (matchedBrand && p.brand_id === matchedBrand.id) ||
              p.brand_name.toLowerCase().replace(/[^a-z0-9]+/g, '-') === bSlug
          );
        }
        if (filters.minPrice && filters.minPrice > 0) {
          const minC = filters.minPrice * 100;
          list = list.filter((p) => (p.sale_price_centavos ?? p.price_centavos) >= minC);
        }
        if (filters.maxPrice && filters.maxPrice > 0) {
          const maxC = filters.maxPrice * 100;
          list = list.filter((p) => (p.sale_price_centavos ?? p.price_centavos) <= maxC);
        }
        if (filters.onSale) {
          list = list.filter((p) => p.sale_price_centavos !== null && p.sale_price_centavos < p.price_centavos);
        }
        if (filters.inStock) {
          list = list.filter((p) => p.stock_qty > 0 && p.status === 'Active');
        }
        if (filters.sort === 'price_asc') {
          list.sort((a, b) => (a.sale_price_centavos ?? a.price_centavos) - (b.sale_price_centavos ?? b.price_centavos));
        } else if (filters.sort === 'price_desc') {
          list.sort((a, b) => (b.sale_price_centavos ?? b.price_centavos) - (a.sale_price_centavos ?? a.price_centavos));
        }
      }

      return list;
    },
    [cloudCatalog, fallbackCatalogProducts, mergedBrands, stockRevision]
  );

  const findFallbackProductBySlug = useCallback(
    (slug: string): Product | null => {
      const target = slug.trim().toLowerCase();
      return (
        fallbackCatalogProducts.find((p) => p.slug.toLowerCase() === target) || null
      );
    },
    [fallbackCatalogProducts]
  );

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
        categories: mergedCategories,
        refreshCategories,
        brands: mergedBrands,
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
        mergeStoreProducts,
        findFallbackProductBySlug,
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
