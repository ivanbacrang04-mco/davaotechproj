import { useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Eye,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import { useApp, useLiveSync } from '../../context/AppContext.tsx';
import { apiFetch, formatPHP } from '../../lib/api.ts';
import { ProductImage } from '../BrandMark.tsx';
import { ProductCard } from './ProductCard.tsx';
import type { Product } from '../../shared/types.ts';

export function HomePage() {
  const { navigate, categories, settings, addToCart, setCartOpen, setQuickViewProduct, recordProductView } =
    useApp();
  const [products, setProducts] = useState<Product[]>([]);
  const [activeTab, setActiveTab] = useState<'featured' | 'bestseller' | 'new' | 'sale'>('featured');
  const [spotlightIdx, setSpotlightIdx] = useState(0);
  const [spotlightPaused, setSpotlightPaused] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    apiFetch<Product[]>('/api/products')
      .then((rows) => {
        if (Array.isArray(rows)) setProducts(rows);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useLiveSync(['products', 'inventory'], () => {
    apiFetch<Product[]>('/api/products')
      .then((rows) => {
        if (Array.isArray(rows)) setProducts(rows);
      })
      .catch(() => {});
  });

  const safeProducts = Array.isArray(products) ? products : [];
  const safeCategories = Array.isArray(categories) ? categories : [];

  const spotlightItems = safeProducts
    .filter((p) => p.status === 'Active' && p.stock_qty > 0)
    .sort((a, b) => {
      const aDeal = a.sale_price_centavos !== null ? 2 : a.is_featured ? 1 : 0;
      const bDeal = b.sale_price_centavos !== null ? 2 : b.is_featured ? 1 : 0;
      return bDeal - aDeal || b.id - a.id;
    })
    .slice(0, 4);

  useEffect(() => {
    if (spotlightItems.length <= 1 || spotlightPaused) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    const timer = window.setInterval(() => {
      setSpotlightIdx((idx) => (idx + 1) % spotlightItems.length);
    }, 5500);
    return () => window.clearInterval(timer);
  }, [spotlightItems.length, spotlightPaused]);

  const activeSpotlight = spotlightItems[spotlightIdx % Math.max(1, spotlightItems.length)];

  const displayedProducts = safeProducts
    .filter((p) => {
      if (activeTab === 'featured') return p.is_featured === 1;
      if (activeTab === 'bestseller') return p.is_bestseller === 1;
      if (activeTab === 'new') return p.is_new_arrival === 1;
      return p.sale_price_centavos !== null;
    })
    .slice(0, 6);

  const parentGroups = [
    {
      name: 'LAPTOPS',
      label: 'Laptops',
      image: '/src/assets/images/gaming_peripheral_desk_1796350821776.jpg',
      summary: 'Gaming Laptops, Office Laptops, Mall Pull-Out Units, Budget Laptops & MacBooks',
    },
    {
      name: 'DESKTOP',
      label: 'Desktop',
      image: '/src/assets/images/pc_chassis_airflow_1796350821547.jpg',
      summary: 'Custom Gaming Desktops, Workstations, Mini PCs & All-in-One Units',
    },
    {
      name: 'PARTS & OTHERS',
      label: 'Parts & Others',
      image: '/src/assets/images/gpu_flagship_card_1796350820485.jpg',
      summary: 'Laptop & Desktop RAM, NVMe SSDs, Processors, Graphics Cards, PSUs & Cooling',
    },
    {
      name: 'MONITORS & ACCESSORIES',
      label: 'Monitors & Accessories',
      image: '/src/assets/images/motherboard_flagship_1796350821853.jpg',
      summary: 'Monitors, Keyboards, Mice, Laptop Chargers, Bags, USB Hubs & Desk Gear',
    },
  ];

  const budgetRanges = [
    { label: 'Bargain Offers', path: '/shop?onSale=1' },
    { label: 'Under ₱15,000', path: '/shop?maxPrice=15000' },
    { label: '₱15,000 – ₱30,000', path: '/shop?minPrice=15000&maxPrice=30000' },
    { label: '₱30,000 – ₱50,000', path: '/shop?minPrice=30000&maxPrice=50000' },
    { label: '₱50,000+ Flagship', path: '/shop?minPrice=50000' },
    { label: 'In Stock Ready', path: '/shop?inStock=1' },
  ];

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8">
      {/* 1. Split Hero Focal Anchor */}
      <section className="py-10 lg:py-16 grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
        <div className="lg:col-span-5 flex flex-col justify-center space-y-6">
          <p className="text-xs font-medium tracking-wide text-[#0088FF]">
            Laptops · Desktop · Davao City Hub
          </p>
          <h1 className="font-display text-4xl sm:text-5xl font-bold text-white leading-[1.08] tracking-tight [text-wrap:balance]">
            Quality Hardware & Laptops at Bargain Value
          </h1>
          <p className="text-base text-slate-300 leading-relaxed max-w-xl">
            Brand new and pre-owned laptops, desktops, components, and accessories with verified store warranties and GCash, BPI, Cash on Delivery, and Cash Payment support.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              onClick={() => navigate('/shop')}
              className="px-6 py-3 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB] transition-colors inline-flex items-center gap-2 whitespace-nowrap"
            >
              Shop Now
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => navigate('/categories')}
              className="px-5 py-3 rounded-lg border border-white/15 text-slate-100 text-sm font-medium hover:bg-white/5 transition-colors whitespace-nowrap"
            >
              Explore Products
            </button>
          </div>
        </div>

        <div
          className="lg:col-span-7"
          onMouseEnter={() => setSpotlightPaused(true)}
          onMouseLeave={() => setSpotlightPaused(false)}
        >
          <div className="relative aspect-[16/9] lg:h-full min-h-[280px] rounded-xl overflow-hidden border border-white/10 bg-[#12161E]">
            {activeSpotlight ? (
              <>
                <ProductImage
                  src={
                    activeSpotlight.images[0]?.image_url ||
                    '/src/assets/images/hero_custom_workstation_1796350819942.jpg'
                  }
                  alt={activeSpotlight.name}
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#090B0F] via-[#090B0F]/65 to-transparent" />

                <div className="absolute top-4 left-4 right-4 flex items-center justify-between gap-3">
                  <span className="px-2.5 py-1 rounded-md bg-[#090B0F]/85 border border-white/15 text-xs font-medium text-slate-200">
                    Deal Spotlight · {activeSpotlight.brand_name}
                  </span>
                  {spotlightItems.length > 1 && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setSpotlightIdx(
                            (idx) => (idx - 1 + spotlightItems.length) % spotlightItems.length
                          )
                        }
                        aria-label="Previous spotlight deal"
                        className="p-1.5 rounded-md bg-[#090B0F]/85 border border-white/15 text-slate-200 hover:text-white"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSpotlightIdx((idx) => (idx + 1) % spotlightItems.length)
                        }
                        aria-label="Next spotlight deal"
                        className="p-1.5 rounded-md bg-[#090B0F]/85 border border-white/15 text-slate-200 hover:text-white"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                <div className="absolute bottom-0 inset-x-0 p-5 sm:p-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <p className="text-xs text-slate-300 truncate">
                      {activeSpotlight.category_name} · {activeSpotlight.stock_qty} left in stock
                    </p>
                    <h2 className="font-display text-lg sm:text-2xl font-bold text-white truncate">
                      {activeSpotlight.name}
                    </h2>
                    <div className="flex items-baseline gap-2.5">
                      <span className="font-mono text-xl font-bold tabular-nums text-[#0088FF]">
                        {formatPHP(
                          activeSpotlight.sale_price_centavos ?? activeSpotlight.price_centavos
                        )}
                      </span>
                      {activeSpotlight.sale_price_centavos !== null &&
                        activeSpotlight.sale_price_centavos < activeSpotlight.price_centavos && (
                          <span className="font-mono text-xs tabular-nums text-slate-400 line-through">
                            {formatPHP(activeSpotlight.price_centavos)}
                          </span>
                        )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        recordProductView(activeSpotlight);
                        setQuickViewProduct(activeSpotlight);
                      }}
                      className="px-3.5 py-2 rounded-lg bg-[#12161E]/90 border border-white/20 text-xs font-medium text-white hover:border-[#0088FF] inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Eye className="w-3 h-3 text-[#0088FF]" />
                      Inspect
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        addToCart(activeSpotlight, 1);
                        setCartOpen(false);
                        navigate('/checkout');
                      }}
                      className="px-4 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] whitespace-nowrap"
                    >
                      Buy Now
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <>
                <ProductImage
                  src="/src/assets/images/hero_custom_workstation_1796350819942.jpg"
                  alt="Hardware and computing setups at DAVAO TECH BARGAIN"
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#090B0F]/85 via-transparent to-transparent" />
                <div className="absolute bottom-4 left-5 right-5 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-xs text-[#0088FF] font-medium">Davao Store Counter & Nationwide Shipping</p>
                    <p className="font-display text-lg font-semibold text-white">
                      Laptops, Custom Desktops & Bench-Tested Parts
                    </p>
                  </div>
                  <button
                    onClick={() => navigate('/shop')}
                    className="px-3.5 py-2 rounded-lg bg-[#12161E]/90 border border-white/15 text-xs font-medium text-white hover:border-[#0088FF] shrink-0"
                  >
                    Browse Catalog
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Value Pillars Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 py-6 border-y border-white/8">
        <div className="flex items-start gap-3 p-3">
          <ShieldCheck className="w-3.5 h-3.5 text-[#0088FF] shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-white">Verified Local Warranty</p>
            <p className="text-xs text-slate-400 mt-0.5">Authorized store and distributor coverage</p>
          </div>
        </div>
        <div className="flex items-start gap-3 p-3">
          <CheckCircle2 className="w-3.5 h-3.5 text-[#0088FF] shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-white">Pick Up or Delivery</p>
            <p className="text-xs text-slate-400 mt-0.5">Choose store pickup or door-to-door shipping</p>
          </div>
        </div>
        <div className="flex items-start gap-3 p-3">
          <CreditCard className="w-3.5 h-3.5 text-[#0088FF] shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-white">PayMongo Checkout</p>
            <p className="text-xs text-slate-400 mt-0.5">GCash, Maya, Credit/Debit Card, and QR Ph</p>
          </div>
        </div>
        <div className="flex items-start gap-3 p-3">
          <Truck className="w-3.5 h-3.5 text-[#0088FF] shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-white">
              {settings.shipping_mode === 'flat' || settings.shipping_mode === 'distance'
                ? 'Tracked Nationwide Dispatch'
                : 'No Shipping Fee'}
            </p>
            <p className="text-xs text-slate-400 mt-0.5">
              {settings.shipping_mode === 'flat'
                ? Number(settings.free_shipping_threshold_centavos ?? '0') > 0
                  ? `Flat ${formatPHP(Number(settings.shipping_flat_fee_centavos ?? '15000'))} shipping · Free at ${formatPHP(Number(settings.free_shipping_threshold_centavos ?? '0'))}+`
                  : `Flat nationwide shipping fee of ${formatPHP(Number(settings.shipping_flat_fee_centavos ?? '15000'))}`
                : settings.shipping_mode === 'distance'
                ? Number(settings.free_shipping_threshold_centavos ?? '0') > 0
                  ? `Auto distance rate from ₱${Math.round(Number(settings.shipping_base_fee_centavos ?? '4500') / 100) + 5} · Free at ${formatPHP(Number(settings.free_shipping_threshold_centavos ?? '0'))}+`
                  : `Auto distance-based shipping from Davao City Hub`
                : '₱0.00 shipping fee · Pay exact product total directly'}
            </p>
          </div>
        </div>
      </section>

      {/* Shop by Budget Quick-Discovery Bar */}
      <section className="py-6 border-b border-white/8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-sm font-semibold text-white">Shop by Budget & Deals</h2>
          <p className="text-xs text-slate-400">Jump straight to hardware matching your target price</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {budgetRanges.map((b) => (
            <button
              key={b.label}
              type="button"
              onClick={() => navigate(b.path)}
              className="px-3.5 py-2 rounded-lg bg-[#12161E] border border-white/12 text-xs font-medium text-slate-200 hover:border-[#0088FF] hover:text-white transition-colors whitespace-nowrap"
            >
              {b.label}
            </button>
          ))}
        </div>
      </section>

      {/* 2. Featured / Best Sellers / New Arrivals / Sale Showcase */}
      <section className="py-14">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
          <div>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-white">
              Hardware Showcase
            </h2>
            <p className="text-sm text-slate-400 mt-1">
              Curated enthusiast components ready for immediate dispatch
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#12161E] border border-white/10 rounded-lg self-start max-w-full">
            {[
              { id: 'featured', label: 'Featured' },
              { id: 'bestseller', label: 'Best Sellers' },
              { id: 'new', label: 'New Arrivals' },
              { id: 'sale', label: 'Special Offers' },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as typeof activeTab)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'bg-[#0088FF] text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-96 rounded-xl bg-[#12161E] border border-white/10 animate-pulse" />
            ))}
          </div>
        ) : displayedProducts.length === 0 ? (
          <div className="bg-[#12161E] border border-white/10 rounded-xl p-10 text-center space-y-2">
            <p className="text-base font-medium text-white">No products available yet.</p>
            <p className="text-xs text-slate-400">
              New hardware listings added by the store will appear here.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {displayedProducts.map((p) => (
              <ProductCard key={p.id} product={p} />
            ))}
          </div>
        )}

        <div className="mt-8 text-center">
          <button
            onClick={() => navigate('/shop')}
            className="px-6 py-2.5 rounded-lg border border-white/15 text-sm font-medium text-slate-200 hover:text-white hover:bg-white/5 inline-flex items-center gap-2"
          >
            View Full Hardware Catalog
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </section>

      {/* 3. Product Categories Directory */}
      <section className="py-12 border-t border-white/8">
        <div className="flex items-end justify-between mb-8">
          <div>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-white">
              Browse by Department
            </h2>
            <p className="text-sm text-slate-400 mt-1">
              Brand new, mall pull-out, pre-owned, and trade-in laptops, desktops, parts & others, and accessories
            </p>
          </div>
          <button
            onClick={() => navigate('/categories')}
            className="text-sm font-medium text-[#0088FF] hover:underline whitespace-nowrap"
          >
            All Categories
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
          {parentGroups.map((grp) => {
            const subcats = safeCategories.filter((c) => c.parent_group === grp.name);
            return (
              <div
                key={grp.name}
                className="group bg-[#12161E] border border-white/10 rounded-xl overflow-hidden flex flex-col justify-between hover:border-white/20 transition-colors"
              >
                <div>
                  <button
                    type="button"
                    onClick={() => navigate(`/shop?group=${encodeURIComponent(grp.name)}`)}
                    className="relative aspect-[16/9] w-full block overflow-hidden bg-[#0B0E14]"
                  >
                    <ProductImage
                      src={grp.image}
                      alt={grp.label}
                      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-[#12161E] via-[#12161E]/35 to-transparent" />
                  </button>
                  <div className="p-5 pt-2">
                    <h3 className="font-display text-lg font-semibold text-white">
                      {grp.label}
                    </h3>
                    <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                      {grp.summary}
                    </p>
                    <div className="mt-4 flex flex-wrap gap-x-3 gap-y-1.5 text-xs text-slate-300">
                      {subcats.slice(0, 5).map((sub) => (
                        <button
                          key={sub.id}
                          onClick={() => navigate(`/shop?category=${sub.slug}`)}
                          className="hover:text-[#0088FF] transition-colors text-left"
                        >
                          {sub.name}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="px-5 pb-5">
                  <button
                    onClick={() => navigate(`/shop?group=${encodeURIComponent(grp.name)}`)}
                    className="text-xs font-semibold text-[#0088FF] hover:underline inline-flex items-center gap-1"
                  >
                    Shop {grp.label}
                    <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 4. Store Story & Verified Builder Reviews */}
      <section className="py-12 border-t border-white/8 grid grid-cols-1 lg:grid-cols-12 gap-10">
        <div className="lg:col-span-5 space-y-4">
          <h2 className="font-display text-2xl sm:text-3xl font-bold text-white">
            Built by Hardware Specialists
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            DAVAO TECH BARGAIN equips gamers, engineers, and creators across Davao and the Philippines with vetted, serial-tracked computer components and stress-tested custom builds.
          </p>
          <p className="text-sm text-slate-400 leading-relaxed">
            Every order passes through live inventory checks, verified PayMongo payment processing, and real-time fulfillment tracking from bench assembly to courier handoff.
          </p>
          <div className="flex gap-3 pt-2">
            <button
              onClick={() => navigate('/about')}
              className="px-4 py-2 rounded-lg border border-white/15 text-xs font-medium text-slate-200 hover:bg-white/5"
            >
              About the Store
            </button>
            <button
              onClick={() => navigate('/support')}
              className="px-4 py-2 rounded-lg border border-white/15 text-xs font-medium text-slate-200 hover:bg-white/5"
            >
              Contact & Support
            </button>
          </div>
        </div>

        <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-5">
          <div className="bg-[#12161E] border border-white/10 rounded-xl p-6 space-y-3">
            <p className="text-xs text-slate-400">Verified Buyer · Davao City</p>
            <p className="text-sm text-slate-200 leading-relaxed">
              "Picked up a ThinkPad business laptop in great condition for remote work. Smooth store pickup process and honest specs listing."
            </p>
            <p className="text-xs font-semibold text-white">Marco D. · Software Engineer</p>
          </div>
          <div className="bg-[#12161E] border border-white/10 rounded-xl p-6 space-y-3">
            <p className="text-xs text-slate-400">Verified Buyer · Makati City</p>
            <p className="text-sm text-slate-200 leading-relaxed">
              "GCash checkout via PayMongo confirmed in seconds and the tracking timeline updated at every stage from bench prep to courier dispatch."
            </p>
            <p className="text-xs font-semibold text-white">Clarisse V. · 3D Motion Designer</p>
          </div>
        </div>
      </section>
    </div>
  );
}
