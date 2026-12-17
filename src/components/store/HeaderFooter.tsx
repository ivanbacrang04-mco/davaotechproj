import React, { useEffect, useRef, useState } from 'react';
import {
  Search,
  ShoppingCart,
  Heart,
  Menu,
  X,
  Trash2,
  Plus,
  Minus,
  Scale,
  ArrowRight,
  Eye,
  ShieldCheck,
} from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import { BrandLogoMark, ProductImage } from '../BrandMark.tsx';
import { formatPHP } from '../../lib/api.ts';
import { calculateShippingQuote } from '../../shared/shipping.ts';
import { PushNotificationControl } from '../PWAControls.tsx';
import { StoreContactCards } from './StoreContactCards.tsx';

export function StoreHeader() {
  const {
    route,
    navigate,
    cart,
    setCartOpen,
    wishlistIds,
    compareList,
    setCompareOpen,
  } = useApp();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);

  const navItems = [
    { label: 'Shop', path: '/shop' },
    { label: 'Product Categories', path: '/categories' },
    { label: 'Track Order', path: '/track' },
  ];

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    setSearchOpen(false);
    navigate(q ? `/shop?q=${encodeURIComponent(q)}` : '/shop');
  };

  return (
    <header className="sticky top-0 z-40 border-b border-white/10 bg-[#090B0F]/95 backdrop-blur-md">
      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 lg:px-8 min-h-12 sm:min-h-14 py-1.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-x-2 gap-y-1.5">
        {/* Zone 1: Brand wordmark */}
        <button
          onClick={() => navigate('/')}
          className="flex items-center gap-1.5 text-left min-w-0 shrink focus-visible:outline-2 focus-visible:outline-[#0088FF] rounded"
        >
          <BrandLogoMark className="w-4 h-4 shrink-0" />
          <span className="font-display text-[11px] sm:text-base font-bold tracking-tight text-[#F4F6FA] truncate">
            DAVAO TECH BARGAIN
          </span>
        </button>

        {/* Zone 2: Concise single-line navigation links */}
        <nav className="hidden lg:flex items-center gap-6 text-sm font-medium">
          {navItems.map((item) => {
            const active =
              item.path === '/shop'
                ? route === '/' || route.startsWith('/shop')
                : route.startsWith(item.path);
            return (
              <button
                key={item.path}
                onClick={() => navigate(item.path)}
                className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                  active
                    ? 'text-[#F4F6FA] border-[#0088FF]'
                    : 'text-slate-300 border-transparent hover:text-white hover:border-white/30'
                }`}
              >
                {item.label}
              </button>
            );
          })}
          <button
            onClick={() => navigate('/support')}
            className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
              route.startsWith('/support')
                ? 'text-[#F4F6FA] border-[#0088FF]'
                : 'text-slate-300 border-transparent hover:text-white hover:border-white/30'
            }`}
          >
            Support
          </button>
        </nav>

        {/* Zone 3: Functional action controls */}
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 shrink-0">
          <button
            onClick={() => setSearchOpen((v) => !v)}
            aria-label="Search catalog"
            className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-lg border border-white/10 bg-white/5 text-[11px] sm:text-xs font-medium text-slate-200 hover:text-white hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
          >
            <Search className="w-3 h-3 text-[#0088FF] shrink-0" />
            <span>Search</span>
          </button>

          {compareList.length > 0 && (
            <button
              onClick={() => setCompareOpen(true)}
              aria-label="Compare products"
              className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
            >
              <Scale className="w-3 h-3 text-[#0088FF] shrink-0" />
              <span className="tabular-nums">Compare ({compareList.length})</span>
            </button>
          )}

          <button
            onClick={() => navigate('/account?tab=wishlist')}
            aria-label="Wishlist"
            className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/10 bg-white/5 text-xs font-medium text-slate-200 hover:text-white hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
          >
            <Heart className="w-3 h-3 text-[#0088FF] shrink-0" />
            <span className="tabular-nums">
              Wishlist{wishlistIds.length > 0 ? ` (${wishlistIds.length})` : ''}
            </span>
          </button>

          <div className="hidden sm:flex items-center gap-1.5 shrink-0">
            <PushNotificationControl audience="customer" />
          </div>

          <button
            onClick={() => setCartOpen(true)}
            className="inline-flex items-center gap-1 px-2.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-semibold bg-[#0088FF] text-white hover:bg-[#0073DB] transition-colors whitespace-nowrap shrink-0"
          >
            <ShoppingCart className="w-3 h-3 shrink-0" />
            <span className="tabular-nums">Cart ({cartCount})</span>
          </button>

          <button
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label="Toggle menu"
            className="lg:hidden inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-white/10 bg-white/5 text-[11px] sm:text-xs font-medium text-slate-200 hover:text-white hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
          >
            {mobileMenuOpen ? <X className="w-3 h-3 shrink-0" /> : <Menu className="w-3 h-3 shrink-0" />}
            <span>{mobileMenuOpen ? 'Close' : 'Menu'}</span>
          </button>
        </div>
      </div>

      {/* Mobile Always-Visible Action Strip (Zero Hidden Buttons) */}
      <div className="sm:hidden border-t border-white/8 bg-[#0B0E14] px-2.5 py-1 flex flex-wrap items-center justify-between gap-1">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => navigate('/shop')}
            className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
              route === '/' || route.startsWith('/shop')
                ? 'bg-[#0088FF] text-white'
                : 'bg-white/5 text-slate-200'
            }`}
          >
            Shop
          </button>
          <button
            type="button"
            onClick={() => navigate('/track')}
            className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
              route.startsWith('/track') ? 'bg-[#0088FF] text-white' : 'bg-white/5 text-slate-200'
            }`}
          >
            Track
          </button>
          <button
            type="button"
            onClick={() => navigate('/account?tab=wishlist')}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-white/5 text-slate-200"
          >
            <Heart className="w-2.5 h-2.5 text-[#0088FF]" />
            <span className="tabular-nums">Wishlist{wishlistIds.length > 0 ? ` (${wishlistIds.length})` : ''}</span>
          </button>
          {compareList.length > 0 && (
            <button
              type="button"
              onClick={() => setCompareOpen(true)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#0088FF]/15 text-[#59B2FF] border border-[#0088FF]/30"
            >
              <Scale className="w-2.5 h-2.5" />
              <span className="tabular-nums">Compare ({compareList.length})</span>
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <PushNotificationControl audience="customer" />
        </div>
      </div>

      {/* Expandable Search Bar */}
      {searchOpen && (
        <div className="border-t border-white/10 bg-[#0D1017] px-3 sm:px-4 py-3">
          <form onSubmit={handleSearchSubmit} className="max-w-3xl mx-auto flex gap-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search processors, GPUs, laptops, SKUs..."
              autoFocus
              className="flex-1 min-w-0 bg-[#12161E] border border-white/15 rounded-lg px-3 sm:px-4 py-2 text-sm text-white placeholder:text-slate-400 focus:outline-none focus:border-[#0088FF]"
            />
            <button
              type="submit"
              className="px-4 sm:px-5 py-2 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB] transition-colors whitespace-nowrap shrink-0"
            >
              Search
            </button>
          </form>
        </div>
      )}

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden border-t border-white/10 bg-[#0D1017] px-4 py-4 space-y-1">
          {[
            ...navItems,
            { label: `Wishlist (${wishlistIds.length})`, path: '/account?tab=wishlist' },
            { label: 'Support', path: '/support' },
          ].map((item) => (
            <button
              key={item.path}
              onClick={() => {
                setMobileMenuOpen(false);
                navigate(item.path);
              }}
              className="block w-full text-left px-3 py-2.5 rounded-lg text-sm font-medium text-slate-200 hover:bg-white/5"
            >
              {item.label}
            </button>
          ))}
          {compareList.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                setCompareOpen(true);
              }}
              className="block w-full text-left px-3 py-2.5 rounded-lg text-sm font-medium text-[#59B2FF] hover:bg-white/5"
            >
              Compare Hardware ({compareList.length})
            </button>
          )}
          <div className="pt-2 border-t border-white/10 space-y-2">
            <PushNotificationControl audience="customer" variant="menu-item" />
          </div>
        </div>
      )}
    </header>
  );
}

export function CartDrawer() {
  const {
    cart,
    cartOpen,
    setCartOpen,
    updateCartQty,
    removeFromCart,
    navigate,
    settings,
  } = useApp();

  if (!cartOpen) return null;

  const subtotalCentavos = cart.reduce(
    (sum, item) => sum + item.unit_price_centavos * item.quantity,
    0
  );
  const shippingMode: 'free' | 'distance' | 'flat' =
    settings.shipping_mode === 'flat'
      ? 'flat'
      : settings.shipping_mode === 'distance'
      ? 'distance'
      : 'free';
  const threshold =
    shippingMode === 'free' ? 0 : Number(settings.free_shipping_threshold_centavos ?? '0');
  const qualifiesFreeDelivery = threshold > 0 && subtotalCentavos >= threshold;
  const startingQuote = calculateShippingQuote({
    fulfillmentMethod: 'delivery',
    subtotalCentavos,
    config: {
      mode: shippingMode,
      baseFeeCentavos: Number(settings.shipping_base_fee_centavos ?? '0'),
      flatFeeCentavos: Number(settings.shipping_flat_fee_centavos ?? '0'),
      freeThresholdCentavos: threshold,
    },
  });
  const shippingCentavos = cart.length === 0 ? 0 : startingQuote.shippingFeeCentavos;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-black/70 backdrop-blur-xs"
        onClick={() => setCartOpen(false)}
      />
      <aside className="relative w-full max-w-md bg-[#0E121A] border-l border-white/10 h-full flex flex-col z-10">
        <div className="px-4 sm:px-6 py-4 sm:py-5 border-b border-white/10 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-semibold text-white">Shopping Cart</h2>
            <p className="text-xs text-slate-400 tabular-nums">
              {cart.reduce((s, i) => s + i.quantity, 0)} items selected
            </p>
          </div>
          <button
            onClick={() => setCartOpen(false)}
            aria-label="Close cart"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
          >
            <X className="w-3 h-3" />
            <span>Close</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {cart.length === 0 ? (
            <div className="py-16 text-center space-y-4">
              <ShoppingCart className="w-4 h-4 text-slate-600 mx-auto" />
              <p className="text-sm text-slate-300">Your hardware cart is empty.</p>
              <button
                onClick={() => {
                  setCartOpen(false);
                  navigate('/shop');
                }}
                className="px-4 py-2 rounded-lg bg-[#0088FF] text-white text-sm font-medium hover:bg-[#0073DB]"
              >
                Browse Components
              </button>
            </div>
          ) : (
            cart.map((item) => (
              <div
                key={`${item.product_id}-${item.variant_id ?? 'base'}`}
                className="flex gap-3 sm:gap-4 pb-4 border-b border-white/10"
              >
                <div className="w-20 h-16 rounded-lg overflow-hidden bg-[#151A24] shrink-0">
                  <ProductImage src={item.image_url} alt={item.product_name} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-white line-clamp-2 leading-snug">
                    {item.product_name}
                  </p>
                  <div className="flex items-center justify-between gap-2 mt-0.5">
                    <p className="text-xs text-slate-400 font-mono">
                      {item.sku} · {formatPHP(item.unit_price_centavos)}
                    </p>
                    <span className="text-xs font-mono tabular-nums font-semibold text-white">
                      {formatPHP(item.unit_price_centavos * item.quantity)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mt-3">
                    <div className="flex items-center gap-2">
                      <div className="inline-flex items-center border border-white/15 rounded-md bg-[#12161E]">
                        <button
                          onClick={() =>
                            updateCartQty(item.product_id, item.variant_id, item.quantity - 1)
                          }
                          aria-label="Decrease quantity"
                          className="p-1.5 text-slate-300 hover:text-white"
                        >
                          <Minus className="w-2.5 h-2.5" />
                        </button>
                        <span className="px-2.5 min-w-[2rem] text-center text-xs font-mono tabular-nums text-white">
                          {item.quantity}
                        </span>
                        <button
                          onClick={() =>
                            updateCartQty(item.product_id, item.variant_id, item.quantity + 1)
                          }
                          disabled={item.quantity >= item.stock_qty}
                          aria-label="Increase quantity"
                          className="p-1.5 text-slate-300 hover:text-white disabled:opacity-35 disabled:cursor-not-allowed"
                        >
                          <Plus className="w-2.5 h-2.5" />
                        </button>
                      </div>
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        {item.stock_qty > 0 ? `Stock left: ${item.stock_qty}` : 'Out of stock'}
                      </span>
                    </div>
                    <button
                      onClick={() => removeFromCart(item.product_id, item.variant_id)}
                      aria-label="Remove item"
                      className="text-xs text-slate-400 hover:text-red-400 inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                      Remove
                    </button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {cart.length > 0 && (
          <div className="p-4 sm:p-6 border-t border-white/10 bg-[#0B0E14] space-y-3">
            {shippingMode !== 'free' && threshold > 0 && (
              <div className="space-y-1.5 pb-2 border-b border-white/10">
                <div className="flex items-center justify-between text-xs">
                  <span className={qualifiesFreeDelivery ? 'text-emerald-400 font-medium' : 'text-slate-300'}>
                    {qualifiesFreeDelivery
                      ? 'Free Door-to-Door Delivery Unlocked'
                      : `Add ${formatPHP(threshold - subtotalCentavos)} for Free Delivery`}
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-slate-400">
                    {Math.min(100, Math.round((subtotalCentavos / threshold) * 100))}%
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                  <div
                    className={`h-full transition-all duration-200 ${
                      qualifiesFreeDelivery ? 'bg-emerald-400' : 'bg-[#0088FF]'
                    }`}
                    style={{ width: `${Math.min(100, Math.round((subtotalCentavos / threshold) * 100))}%` }}
                  />
                </div>
              </div>
            )}
            <div className="flex justify-between text-sm text-slate-300">
              <span>Subtotal</span>
              <span className="font-mono tabular-nums text-white">
                {formatPHP(subtotalCentavos)}
              </span>
            </div>
            <div className="flex justify-between text-sm text-slate-300">
              <span>{shippingMode === 'free' ? 'Shipping Fee' : 'Shipping Fee (Delivery)'}</span>
              <span className="font-mono tabular-nums text-white">
                {shippingMode === 'free' ? (
                  <span className="text-emerald-400">₱0.00 (Free)</span>
                ) : qualifiesFreeDelivery && startingQuote.originalFeeCentavos > 0 ? (
                  <>
                    <span className="line-through text-slate-500 mr-1.5">
                      {formatPHP(startingQuote.originalFeeCentavos)}
                    </span>
                    <span className="text-emerald-400">₱0.00 (Free Shipping)</span>
                  </>
                ) : shippingMode === 'distance' ? (
                  `From ${formatPHP(shippingCentavos)}`
                ) : (
                  formatPHP(shippingCentavos)
                )}
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              {shippingMode === 'free'
                ? 'Direct product total · No shipping fee added at checkout.'
                : shippingMode === 'distance'
                ? `Auto-computed at Checkout by distance from Davao City${threshold > 0 ? ` (Free at ${formatPHP(threshold)}+) ` : ' '}· Store Pick Up: ₱0.00`
                : `Flat rate: ${formatPHP(startingQuote.originalFeeCentavos)}${threshold > 0 ? ` (Free at ${formatPHP(threshold)}+) ` : ' '}· Store Pick Up: ₱0.00`}
            </p>
            <div className="flex justify-between text-base font-semibold text-white pt-2 border-t border-white/10">
              <span>{shippingMode === 'free' ? 'Total' : 'Estimated Total'}</span>
              <span className="font-mono tabular-nums">
                {formatPHP(subtotalCentavos + shippingCentavos)}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
              <button
                onClick={() => setCartOpen(false)}
                className="px-3.5 py-2.5 rounded-lg border border-white/15 text-xs sm:text-sm font-medium text-slate-200 hover:bg-white/5"
              >
                Continue Shopping
              </button>
              <button
                onClick={() => {
                  setCartOpen(false);
                  navigate('/checkout');
                }}
                className="px-3.5 py-2.5 rounded-lg bg-[#0088FF] text-white text-xs sm:text-sm font-semibold hover:bg-[#0073DB] inline-flex items-center justify-center gap-1.5"
              >
                Checkout
                <ArrowRight className="w-2.5 h-2.5" />
              </button>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}

export function CompareModal() {
  const { compareList, compareOpen, setCompareOpen, toggleCompare, addToCart } = useApp();
  if (!compareOpen) return null;

  const allSpecKeys = Array.from(
    new Set(compareList.flatMap((p) => Object.keys(p.specs || {})))
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs">
      <div className="w-full max-w-5xl bg-[#10141D] border border-white/12 rounded-xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-4 sm:px-6 py-4 border-b border-white/10 flex items-center justify-between gap-2 shrink-0">
          <h2 className="font-display text-base sm:text-lg font-semibold text-white">
            Hardware Comparison Matrix
          </h2>
          <button
            onClick={() => setCompareOpen(false)}
            aria-label="Close comparison"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
          >
            <X className="w-3 h-3" />
            <span>Close</span>
          </button>
        </div>

        <div className="overflow-y-auto p-4 sm:p-6">
          {compareList.length === 0 ? (
            <p className="text-sm text-slate-400 text-center py-10">
              Select products using the Compare button to inspect specifications side-by-side.
            </p>
          ) : (
            <>
              {/* Mobile, Tablet & Laptop Stacked/Grid Comparison Cards (Zero Side-Swipe) */}
              <div className="xl:hidden grid grid-cols-1 md:grid-cols-2 gap-4">
                {compareList.map((p) => (
                  <div
                    key={p.id}
                    className="bg-[#0B0E14] border border-white/10 rounded-xl p-4 space-y-3 text-xs flex flex-col justify-between"
                  >
                    <div className="space-y-3">
                      <div className="flex gap-3 items-start">
                        <div className="w-20 aspect-[4/3] rounded-lg overflow-hidden bg-[#151A24] shrink-0">
                          <ProductImage src={p.images[0]?.image_url} alt={p.name} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-slate-400">
                            {p.brand_name} · {p.category_name}
                          </p>
                          <p className="text-sm font-semibold text-white break-words">{p.name}</p>
                          <p className="text-sm font-mono tabular-nums text-[#0088FF] mt-0.5">
                            {formatPHP(p.sale_price_centavos ?? p.price_centavos)}
                          </p>
                        </div>
                      </div>
                      <div className="divide-y divide-white/8 border-t border-white/8 pt-2">
                        <div className="py-1.5 flex justify-between gap-2">
                          <span className="text-slate-400 shrink-0">SKU</span>
                          <span className="font-mono text-slate-200 break-all text-right">{p.sku}</span>
                        </div>
                        <div className="py-1.5 flex justify-between gap-2">
                          <span className="text-slate-400 shrink-0">Availability</span>
                          <span className="text-slate-200 tabular-nums text-right">
                            {p.stock_qty > 0 ? `${p.stock_qty} in stock` : 'Out of Stock'}
                          </span>
                        </div>
                        {allSpecKeys.map((specKey) => (
                          <div key={specKey} className="py-1.5 flex justify-between gap-2">
                            <span className="text-slate-400 shrink-0">{specKey}</span>
                            <span className="text-slate-200 text-right break-words">
                              {p.specs?.[specKey] || '—'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="flex gap-2 pt-1">
                      <button
                        onClick={() => addToCart(p, 1)}
                        className="flex-1 px-3 py-2 rounded bg-[#0088FF] text-white font-medium hover:bg-[#0073DB]"
                      >
                        Add to Cart
                      </button>
                      <button
                        onClick={() => toggleCompare(p)}
                        className="px-3 py-2 rounded border border-white/15 text-slate-300 hover:text-white"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Comparison Table */}
              <div className="hidden xl:block">
                <table className="w-full table-fixed text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-white/10">
                      <th className="py-3 pr-4 text-xs font-medium text-slate-400 w-40">Attribute</th>
                      {compareList.map((p) => (
                        <th key={p.id} className="py-3 px-3 align-top break-words">
                          <div className="aspect-[4/3] rounded-lg overflow-hidden bg-[#151A24] mb-3">
                            <ProductImage src={p.images[0]?.image_url} alt={p.name} />
                          </div>
                          <p className="text-xs text-slate-400">
                            {p.brand_name} · {p.category_name}
                          </p>
                          <p className="text-sm font-semibold text-white mt-0.5 break-words">{p.name}</p>
                          <p className="text-sm font-mono tabular-nums text-[#0088FF] mt-1">
                            {formatPHP(p.sale_price_centavos ?? p.price_centavos)}
                          </p>
                          <div className="flex flex-wrap gap-2 mt-3">
                            <button
                              onClick={() => addToCart(p, 1)}
                              className="px-3 py-1.5 rounded bg-[#0088FF] text-white text-xs font-medium hover:bg-[#0073DB]"
                            >
                              Add to Cart
                            </button>
                            <button
                              onClick={() => toggleCompare(p)}
                              className="px-2.5 py-1.5 rounded border border-white/15 text-xs text-slate-300 hover:text-white"
                            >
                              Remove
                            </button>
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8">
                    <tr>
                      <td className="py-2.5 pr-4 text-slate-400">SKU</td>
                      {compareList.map((p) => (
                        <td key={p.id} className="py-2.5 px-3 font-mono text-xs text-slate-200 break-all">
                          {p.sku}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-2.5 pr-4 text-slate-400">Availability</td>
                      {compareList.map((p) => (
                        <td key={p.id} className="py-2.5 px-3 text-slate-200 tabular-nums">
                          {p.stock_qty > 0 ? `${p.stock_qty} in stock` : 'Out of Stock'}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-2.5 pr-4 text-slate-400">Warranty</td>
                      {compareList.map((p) => (
                        <td key={p.id} className="py-2.5 px-3 text-slate-200 break-words">
                          {p.warranty_info}
                        </td>
                      ))}
                    </tr>
                    {allSpecKeys.map((specKey) => (
                      <tr key={specKey}>
                        <td className="py-2.5 pr-4 text-slate-400 break-words">{specKey}</td>
                        {compareList.map((p) => (
                          <td key={p.id} className="py-2.5 px-3 text-slate-200 break-words">
                            {p.specs?.[specKey] || '—'}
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
      </div>
    </div>
  );
}

export function QuickViewModal() {
  const {
    quickViewProduct,
    setQuickViewProduct,
    addToCart,
    buyNow,
    navigate,
  } = useApp();

  const [selectedImage, setSelectedImage] = useState(0);
  const [selectedVariantId, setSelectedVariantId] = useState<number | null>(null);
  const [qty, setQty] = useState(1);

  React.useEffect(() => {
    if (quickViewProduct) {
      setSelectedImage(0);
      setSelectedVariantId(quickViewProduct.variants[0]?.id ?? null);
      setQty(1);
    }
  }, [quickViewProduct]);

  if (!quickViewProduct) return null;

  const product = quickViewProduct;
  const chosenVariant = product.variants.find((v) => v.id === selectedVariantId);
  const basePrice = product.sale_price_centavos ?? product.price_centavos;
  const finalPrice = basePrice + (chosenVariant?.price_delta_centavos || 0);
  const inStock = product.stock_qty > 0 && product.status === 'Active';
  const hasDiscount =
    product.sale_price_centavos !== null && product.sale_price_centavos < product.price_centavos;
  const savingsCentavos = hasDiscount
    ? product.price_centavos - (product.sale_price_centavos ?? product.price_centavos)
    : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-xs">
      <div
        className="fixed inset-0"
        onClick={() => setQuickViewProduct(null)}
      />
      <div className="relative z-10 w-full max-w-4xl bg-[#10141D] border border-white/12 rounded-xl overflow-hidden max-h-[92dvh] flex flex-col">
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-white/10 flex items-center justify-between gap-4">
          <p className="text-xs text-slate-400 truncate">
            {product.brand_name} · {product.category_name} · SKU {product.sku}
          </p>
          <button
            onClick={() => setQuickViewProduct(null)}
            aria-label="Close quick view"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
          >
            <X className="w-3 h-3" />
            <span>Close</span>
          </button>
        </div>

        <div className="overflow-y-auto p-4 sm:p-6 grid grid-cols-1 md:grid-cols-12 gap-5 sm:gap-6">
          <div className="md:col-span-6 space-y-3">
            <div className="aspect-[4/3] rounded-lg overflow-hidden border border-white/10 bg-[#0B0E14]">
              <ProductImage
                src={product.images[selectedImage]?.image_url}
                alt={product.name}
                className="w-full h-full object-cover"
              />
            </div>
            {product.images.length > 1 && (
              <div className="flex flex-wrap gap-2 pb-1">
                {product.images.map((img, idx) => (
                  <button
                    key={img.id}
                    type="button"
                    onClick={() => setSelectedImage(idx)}
                    className={`w-16 aspect-[4/3] rounded-md overflow-hidden border shrink-0 ${
                      selectedImage === idx ? 'border-[#0088FF]' : 'border-white/10'
                    }`}
                  >
                    <ProductImage src={img.image_url} alt={img.alt_text || product.name} />
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="md:col-span-6 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <h2 className="font-display text-xl sm:text-2xl font-bold text-white leading-snug">
                {product.name}
              </h2>

              <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-white/10">
                <div>
                  <span className="font-mono text-2xl font-bold tabular-nums text-white">
                    {formatPHP(finalPrice)}
                  </span>
                  {hasDiscount && (
                    <>
                      <span className="ml-2 font-mono text-sm tabular-nums text-slate-500 line-through">
                        {formatPHP(product.price_centavos)}
                      </span>
                      <span className="ml-2 text-xs font-medium text-emerald-400">
                        Save {formatPHP(savingsCentavos)}
                      </span>
                    </>
                  )}
                </div>
                <span
                  className={`text-xs font-medium ${
                    !inStock
                      ? 'text-red-400'
                      : product.stock_qty <= product.low_stock_threshold
                      ? 'text-amber-400'
                      : 'text-emerald-400'
                  }`}
                >
                  {!inStock
                    ? 'Out of Stock'
                    : product.stock_qty <= product.low_stock_threshold
                    ? `Only ${product.stock_qty} left in stock`
                    : `${product.stock_qty} left in stock`}
                </span>
              </div>

              {product.description && (
                <p className="text-xs sm:text-sm text-slate-300 leading-relaxed line-clamp-3">
                  {product.description}
                </p>
              )}

              {Object.keys(product.specs || {}).length > 0 && (
                <div className="rounded-lg border border-white/10 bg-[#0B0E14] divide-y divide-white/8">
                  {Object.entries(product.specs).slice(0, 4).map(([k, v]) => (
                    <div key={k} className="px-3 py-2 flex justify-between gap-3 text-xs">
                      <span className="text-slate-400">{k}</span>
                      <span className="text-slate-100 font-medium text-right">{v}</span>
                    </div>
                  ))}
                </div>
              )}

              {product.variants.length > 0 && (
                <div>
                  <span className="block text-xs text-slate-400 mb-1.5">Variant</span>
                  <div className="flex flex-wrap gap-2">
                    {product.variants.map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => setSelectedVariantId(v.id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                          selectedVariantId === v.id
                            ? 'border-[#0088FF] bg-[#0088FF]/15 text-white'
                            : 'border-white/15 text-slate-300 hover:border-white/30'
                        }`}
                      >
                        {v.variant_name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-3 pt-2 border-t border-white/10">
              <div className="flex items-center justify-between gap-3">
                <div className="inline-flex items-center border border-white/15 rounded-lg bg-[#0B0E14]">
                  <button
                    type="button"
                    onClick={() => setQty((q) => Math.max(1, q - 1))}
                    disabled={!inStock || qty <= 1}
                    aria-label="Decrease quantity"
                    className="p-2 text-slate-300 hover:text-white disabled:opacity-35 disabled:cursor-not-allowed"
                  >
                    <Minus className="w-2.5 h-2.5" />
                  </button>
                  <span className="px-3 min-w-[2.25rem] text-center text-sm font-mono tabular-nums text-white">
                    {inStock ? qty : 0}
                  </span>
                  <button
                    type="button"
                    onClick={() => setQty((q) => Math.min(Math.max(1, product.stock_qty), q + 1))}
                    disabled={!inStock || qty >= product.stock_qty}
                    aria-label="Increase quantity"
                    className="p-2 text-slate-300 hover:text-white disabled:opacity-35 disabled:cursor-not-allowed"
                  >
                    <Plus className="w-2.5 h-2.5" />
                  </button>
                </div>
                <div className="text-right">
                  <span className="text-[11px] text-slate-400 block">Total</span>
                  <span className="font-mono text-base font-semibold tabular-nums text-[#0088FF]">
                    {inStock ? formatPHP(finalPrice * qty) : 'Unavailable'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    if (!inStock) return;
                    addToCart(product, qty, selectedVariantId);
                    setQuickViewProduct(null);
                  }}
                  disabled={!inStock}
                  className="px-4 py-2.5 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] disabled:opacity-40 inline-flex items-center justify-center gap-1.5"
                >
                  <ShoppingCart className="w-2.5 h-2.5" />
                  Add to Cart ({inStock ? qty : 0})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!inStock) return;
                    setQuickViewProduct(null);
                    buyNow(product, qty, selectedVariantId);
                  }}
                  disabled={!inStock}
                  className="px-4 py-2.5 rounded-lg bg-white text-slate-950 text-xs font-semibold hover:bg-slate-200 disabled:opacity-40"
                >
                  Buy Now
                </button>
              </div>

              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-2.5 h-2.5 text-[#0088FF]" />
                  {product.warranty_info || 'Store Warranty Covered'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const slug = product.slug;
                    setQuickViewProduct(null);
                    navigate(`/product/${slug}`);
                  }}
                  className="text-[#0088FF] hover:underline inline-flex items-center gap-1"
                >
                  <Eye className="w-2.5 h-2.5" />
                  Full Specs
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function StoreFooter() {
  const { navigate, settings, user } = useApp();
  const [portalAccessOpen, setPortalAccessOpen] = useState(false);
  const tapCountRef = useRef(0);
  const tapResetTimerRef = useRef<number | null>(null);

  const isAdminUser = Boolean(user && (user.role === 'Super Admin' || user.role === 'Admin'));
  const isStaffUser = Boolean(
    user && ['Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff'].includes(user.role)
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      if (e.altKey && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        navigate(isAdminUser ? '/admin' : '/admin/login');
      } else if (e.altKey && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        navigate(isStaffUser ? '/staff' : '/staff/login');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (tapResetTimerRef.current) window.clearTimeout(tapResetTimerRef.current);
    };
  }, [isAdminUser, isStaffUser, navigate]);

  const handleHiddenPortalTap = () => {
    tapCountRef.current += 1;
    if (tapResetTimerRef.current) window.clearTimeout(tapResetTimerRef.current);
    if (tapCountRef.current >= 5) {
      tapCountRef.current = 0;
      setPortalAccessOpen(true);
      return;
    }
    tapResetTimerRef.current = window.setTimeout(() => {
      tapCountRef.current = 0;
    }, 2800);
  };

  return (
    <footer className="border-t border-white/10 bg-[#07090D] mt-12 sm:mt-16">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14 grid grid-cols-1 md:grid-cols-12 gap-8 lg:gap-10">
        <div className="md:col-span-3 space-y-3">
          <div className="flex items-center gap-2.5">
            <BrandLogoMark className="w-4 h-4" />
            <span className="font-display text-base font-bold text-white">
              DAVAO TECH BARGAIN
            </span>
          </div>
          <p className="text-sm text-slate-400 leading-relaxed">
            {settings.store_tagline || 'Precision PC Hardware & Custom Engineering'}
          </p>
          <p className="text-xs text-slate-500">
            Official PayMongo checkout partner supporting GCash, Maya, Cards, and QR Ph.
          </p>
        </div>

        <div className="md:col-span-2">
          <h3 className="text-xs font-semibold text-white tracking-wide mb-3">Storefront</h3>
          <ul className="space-y-2 text-sm text-slate-400">
            <li>
              <button onClick={() => navigate('/shop')} className="hover:text-white">
                All Hardware
              </button>
            </li>
            <li>
              <button onClick={() => navigate('/categories')} className="hover:text-white">
                Product Categories
              </button>
            </li>
          </ul>
        </div>

        <div className="md:col-span-2">
          <h3 className="text-xs font-semibold text-white tracking-wide mb-3">
            Customer Care
          </h3>
          <ul className="space-y-2 text-sm text-slate-400">
            <li>
              <button onClick={() => navigate('/track')} className="hover:text-white">
                Track Order
              </button>
            </li>
            <li>
              <button onClick={() => navigate('/account?tab=wishlist')} className="hover:text-white">
                Wishlist
              </button>
            </li>
            <li>
              <button onClick={() => navigate('/support')} className="hover:text-white">
                Support & Inquiries
              </button>
            </li>
            <li>
              <button onClick={() => navigate('/about')} className="hover:text-white">
                About the Store
              </button>
            </li>
          </ul>
        </div>

        <div className="md:col-span-5">
          <div className="mb-3">
            <h3 className="text-xs font-semibold text-white tracking-wide">
              Store Contact
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Select any channel below to reach our store directly.
            </p>
          </div>
          <StoreContactCards variant="footer" />
        </div>
      </div>

      <div className="border-t border-white/8">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-5 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <span onClick={handleHiddenPortalTap} className="select-none cursor-default">
            © {new Date().getFullYear()} DAVAO TECH BARGAIN. Data Privacy Act
            of 2012 (RA 10173) Compliant.
          </span>
        </div>
      </div>

      {portalAccessOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs">
          <div
            className="fixed inset-0"
            onClick={() => setPortalAccessOpen(false)}
          />
          <div className="relative z-10 w-full max-w-sm bg-[#10141D] border border-white/15 rounded-xl p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-base font-semibold text-white">
                Operations Portal Access
              </h3>
              <button
                type="button"
                onClick={() => setPortalAccessOpen(false)}
                aria-label="Close portal access"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
              >
                <X className="w-3 h-3" />
                <span>Close</span>
              </button>
            </div>
            <p className="text-xs text-slate-400">
              Select the private portal to sign in.
            </p>
            <div className="grid grid-cols-1 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setPortalAccessOpen(false);
                  navigate(isAdminUser ? '/admin' : '/admin/login');
                }}
                className="w-full px-4 py-2.5 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] text-left flex items-center justify-between"
              >
                <span>{isAdminUser ? 'Open Admin Console' : 'Admin Login'}</span>
                <ArrowRight className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setPortalAccessOpen(false);
                  navigate(isStaffUser ? '/staff' : '/staff/login');
                }}
                className="w-full px-4 py-2.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-semibold hover:bg-emerald-500/25 text-left flex items-center justify-between"
              >
                <span>{isStaffUser ? 'Open Staff Portal' : 'Staff Login'}</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>
      )}
    </footer>
  );
}
