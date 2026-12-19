import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Heart,
  MessageSquare,
  Minus,
  Plus,
  ShieldCheck,
  ShoppingCart,
  Star,
  X,
  ZoomIn,
} from 'lucide-react';
import { useApp, useLiveSync } from '../../context/AppContext.tsx';
import { apiFetch, formatPHP } from '../../lib/api.ts';
import { ProductImage } from '../BrandMark.tsx';
import { ProductCard } from './ProductCard.tsx';
import type { Product } from '../../shared/types.ts';

interface ReviewItem {
  id: number;
  author_name: string;
  rating: number;
  title: string;
  comment: string;
  is_verified_purchase: number;
  created_at: string;
}

export function ProductDetailPage({ slug }: { slug: string }) {
  const {
    navigate,
    addToCart,
    buyNow,
    wishlistIds,
    toggleWishlist,
    user,
    recordProductView,
    notify,
    mergeStoreProducts,
    findFallbackProductBySlug,
  } = useApp();
  const [product, setProduct] = useState<Product | null>(null);
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [related, setRelated] = useState<Product[]>([]);
  const [selectedImage, setSelectedImage] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const [zoomOrigin, setZoomOrigin] = useState({ x: 50, y: 50 });
  const [selectedVariantId, setSelectedVariantId] = useState<number | null>(null);
  const [qty, setQty] = useState(1);
  const [loading, setLoading] = useState(true);

  const [askModalOpen, setAskModalOpen] = useState(false);
  const [askName, setAskName] = useState(user?.fullName || '');
  const [askEmail, setAskEmail] = useState(user?.email || '');
  const [askMsg, setAskMsg] = useState('');
  const [askSending, setAskSending] = useState(false);

  const [revAuthor, setRevAuthor] = useState(user?.fullName || '');
  const [revRating, setRevRating] = useState(5);
  const [revTitle, setRevTitle] = useState('');
  const [revComment, setRevComment] = useState('');

  const loadProduct = (silent = false) => {
    if (!silent) setLoading(true);
    apiFetch<{ product: Product; reviews: ReviewItem[]; related: Product[] }>(
      `/api/products/${encodeURIComponent(slug)}`
    )
      .then((res) => {
        const healed = mergeStoreProducts([res.product], { subsetOnly: true })[0] || null;
        setProduct(healed);
        setReviews(res.reviews);
        setRelated(mergeStoreProducts(res.related || [], { subsetOnly: true }));
        if (healed) {
          if (!silent) {
            setSelectedImage(0);
            setZoomed(false);
            setSelectedVariantId(healed.variants[0]?.id ?? null);
            setQty(1);
          }
          recordProductView(healed);
        }
      })
      .catch(() => {
        const fallback = findFallbackProductBySlug(slug);
        if (fallback) {
          setProduct(fallback);
          setReviews([]);
          setRelated([]);
          if (!silent) {
            setSelectedImage(0);
            setZoomed(false);
            setSelectedVariantId(fallback.variants[0]?.id ?? null);
            setQty(1);
          }
          recordProductView(fallback);
        } else if (!silent) {
          setProduct(null);
        }
      })
      .finally(() => {
        if (!silent) setLoading(false);
      });
  };

  useEffect(() => {
    loadProduct(false);
  }, [slug]);

  useLiveSync(['products', 'inventory'], () => {
    loadProduct(true);
  });

  const activeProduct = product
    ? (mergeStoreProducts([product], { subsetOnly: true })[0] || null)
    : findFallbackProductBySlug(slug);

  useEffect(() => {
    if (!activeProduct) return;
    setQty((prev) => Math.min(Math.max(1, activeProduct.stock_qty), Math.max(1, prev)));
  }, [activeProduct?.stock_qty]);

  if (loading) {
    return (
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="h-[520px] rounded-xl bg-[#12161E] border border-white/10 animate-pulse" />
      </div>
    );
  }

  if (!activeProduct) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-20 text-center space-y-4">
        <h1 className="font-display text-2xl font-bold text-white">Product Not Found</h1>
        <button
          onClick={() => navigate('/shop')}
          className="px-5 py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold"
        >
          Back to Catalog
        </button>
      </div>
    );
  }

  const chosenVariant = activeProduct.variants.find((v) => v.id === selectedVariantId);
  const basePrice = activeProduct.sale_price_centavos ?? activeProduct.price_centavos;
  const finalPrice = basePrice + (chosenVariant?.price_delta_centavos || 0);
  const inStock = activeProduct.stock_qty > 0 && activeProduct.status === 'Active';
  const isSaved = wishlistIds.includes(activeProduct.id);

  const handleSubmitInquiry = async (e: React.FormEvent) => {
    e.preventDefault();
    setAskSending(true);
    try {
      await apiFetch('/api/inquiries', {
        method: 'POST',
        body: JSON.stringify({
          name: askName,
          email: askEmail,
          inquiryType: 'Product Inquiry',
          referenceCode: activeProduct.sku,
          subject: `Product Question: ${activeProduct.name}`,
          message: askMsg,
        }),
      });
      notify('Your question was sent to our hardware specialists.', 'success');
      setAskModalOpen(false);
      setAskMsg('');
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to send inquiry.', 'error');
    } finally {
      setAskSending(false);
    }
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch(`/api/products/${activeProduct.id}/reviews`, {
        method: 'POST',
        body: JSON.stringify({
          authorName: revAuthor,
          rating: revRating,
          title: revTitle,
          comment: revComment,
        }),
      });
      notify('Review published.', 'success');
      setRevTitle('');
      setRevComment('');
      loadProduct();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to submit review.', 'error');
    }
  };

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10 pb-28 lg:pb-12 space-y-12 sm:space-y-16">
      <button
        onClick={() => navigate('/shop')}
        className="inline-flex items-center gap-2 text-sm text-slate-400 hover:text-white transition-colors"
      >
        <ArrowLeft className="w-3 h-3" />
        Back to Catalog
      </button>

      {/* Contiguous Purchase Module */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
        {/* Left Gallery with Interactive Zoom */}
        <div className="lg:col-span-7 space-y-4 lg:sticky lg:top-24">
          <div
            onClick={() => setZoomed((z) => !z)}
            onMouseMove={(e) => {
              if (!zoomed) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const x = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
              const y = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
              setZoomOrigin({ x, y });
            }}
            onMouseLeave={() => setZoomed(false)}
            className="relative aspect-[4/3] rounded-xl overflow-hidden border border-white/10 bg-[#12161E] cursor-zoom-in"
          >
            <div
              className="w-full h-full transition-transform duration-150"
              style={{
                transform: zoomed ? 'scale(1.65)' : 'scale(1)',
                transformOrigin: `${zoomOrigin.x}% ${zoomOrigin.y}%`,
              }}
            >
              <ProductImage
                src={activeProduct.images[selectedImage]?.image_url}
                alt={activeProduct.name}
              />
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setZoomed((z) => !z);
              }}
              aria-label="Toggle photo zoom"
              className="absolute bottom-3 right-3 px-2.5 py-1.5 rounded-md bg-[#090B0F]/85 border border-white/15 text-xs text-slate-200 hover:text-white inline-flex items-center gap-1.5"
            >
              <ZoomIn className="w-2.5 h-2.5 text-[#0088FF]" />
              {zoomed ? 'Reset Zoom' : 'Inspect Zoom'}
            </button>
          </div>
          {activeProduct.images.length > 1 && (
            <div className="grid grid-cols-4 sm:flex sm:flex-wrap gap-2.5 pb-1">
              {activeProduct.images.map((img, idx) => (
                <button
                  key={img.id}
                  onClick={() => {
                    setSelectedImage(idx);
                    setZoomed(false);
                  }}
                  className={`w-full sm:w-24 aspect-[4/3] rounded-lg overflow-hidden border shrink-0 ${
                    selectedImage === idx ? 'border-[#0088FF]' : 'border-white/10'
                  }`}
                >
                  <ProductImage src={img.image_url} alt={img.alt_text || activeProduct.name} />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right Purchase Details */}
        <div className="lg:col-span-5 bg-[#12161E] border border-white/10 rounded-xl p-4 sm:p-8 space-y-5 sm:space-y-6">
          <div className="space-y-2">
            <p className="text-xs text-slate-400 break-words">
              {activeProduct.brand_name} · {activeProduct.category_name} · SKU {activeProduct.sku}
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-white leading-tight break-words">
              {activeProduct.name}
            </h1>
            {activeProduct.model && (
              <p className="text-xs font-mono text-slate-400">Model: {activeProduct.model}</p>
            )}
          </div>

          <div className="flex flex-wrap items-baseline justify-between gap-2 border-y border-white/10 py-4">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <span className="font-mono text-2xl sm:text-3xl font-bold tabular-nums text-white">
                {formatPHP(finalPrice)}
              </span>
              {activeProduct.sale_price_centavos && (
                <span className="font-mono text-sm tabular-nums text-slate-500 line-through">
                  {formatPHP(activeProduct.price_centavos)}
                </span>
              )}
            </div>
            <span
              className={`text-xs font-medium tabular-nums ${
                !inStock
                  ? 'text-red-400'
                  : activeProduct.stock_qty <= Math.max(1, activeProduct.low_stock_threshold)
                  ? 'text-amber-400'
                  : 'text-emerald-400'
              }`}
            >
              {inStock ? `${activeProduct.stock_qty} left in stock` : 'Out of Stock'}
            </span>
          </div>

          <p className="text-sm text-slate-300 leading-relaxed">{activeProduct.description}</p>

          {activeProduct.variants.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-2">
                Select Edition / Variant
              </label>
              <div className="flex flex-wrap gap-2">
                {activeProduct.variants.map((v) => (
                  <button
                    key={v.id}
                    onClick={() => setSelectedVariantId(v.id)}
                    className={`px-3.5 py-2 rounded-lg text-xs font-medium border transition-colors ${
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

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div>
                  <span className="text-xs font-medium text-slate-300 block">Quantity</span>
                  <span className="text-[11px] text-slate-400 tabular-nums">
                    {inStock ? `${activeProduct.stock_qty} left in stock` : 'Out of Stock'}
                  </span>
                </div>
                <div className="inline-flex items-center border border-white/15 rounded-lg bg-[#0B0E14]">
                  <button
                    type="button"
                    onClick={() => setQty((q) => Math.max(1, q - 1))}
                    disabled={!inStock || qty <= 1}
                    aria-label="Decrease quantity"
                    className="p-2.5 text-slate-300 hover:text-white disabled:opacity-35 disabled:cursor-not-allowed"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <span className="px-4 min-w-[2.5rem] text-center text-sm font-mono tabular-nums text-white">
                    {inStock ? qty : 0}
                  </span>
                  <button
                    type="button"
                    onClick={() => setQty((q) => Math.min(Math.max(1, activeProduct.stock_qty), q + 1))}
                    disabled={!inStock || qty >= activeProduct.stock_qty}
                    aria-label="Increase quantity"
                    className="p-2.5 text-slate-300 hover:text-white disabled:opacity-35 disabled:cursor-not-allowed"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </div>
              </div>
              {inStock && (
                <div className="text-right">
                  <span className="text-[11px] text-slate-400 block">Subtotal ({qty} {qty === 1 ? 'item' : 'items'})</span>
                  <span className="font-mono text-base font-semibold tabular-nums text-[#0088FF]">
                    {formatPHP(finalPrice * qty)}
                  </span>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 text-xs text-slate-300">
              <ShieldCheck className="w-3 h-3 text-[#0088FF] shrink-0" />
              <span>{activeProduct.warranty_info}</span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
            <button
              onClick={() => addToCart(activeProduct, qty, selectedVariantId)}
              disabled={!inStock}
              className="px-5 py-3 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB] disabled:opacity-40 inline-flex items-center justify-center gap-2"
            >
              <ShoppingCart className="w-3 h-3" />
              Add to Cart ({inStock ? qty : 0})
            </button>
            <button
              onClick={() => {
                if (!inStock) return;
                buyNow(activeProduct, qty, selectedVariantId);
              }}
              disabled={!inStock}
              className="px-5 py-3 rounded-lg bg-white text-slate-950 text-sm font-semibold hover:bg-slate-200 disabled:opacity-40"
            >
              Buy Now ({inStock ? qty : 0})
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
            <button
              onClick={() => toggleWishlist(activeProduct.id)}
              className={`px-4 py-2.5 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-2 ${
                isSaved
                  ? 'border-[#0088FF] text-[#0088FF]'
                  : 'border-white/15 text-slate-300 hover:text-white'
              }`}
            >
              <Heart className="w-2.5 h-2.5" />
              {isSaved ? 'Saved to Wishlist' : 'Add to Wishlist'}
            </button>
            <button
              onClick={() => setAskModalOpen(true)}
              className="px-4 py-2.5 rounded-lg border border-white/15 text-slate-300 hover:text-white text-xs font-medium inline-flex items-center justify-center gap-2"
            >
              <MessageSquare className="w-2.5 h-2.5" />
              Ask About This Product
            </button>
          </div>

          {/* Store Bench-Test & Inspection Checklist */}
          <div className="rounded-lg border border-white/10 bg-[#0B0E14] p-4 space-y-2.5">
            <p className="text-xs font-semibold text-white">Store Inspection & Buyer Guarantee</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-300">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                Hardware & Port Tested
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                Thermal & Load Verified
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                Serial-Tracked Receipt
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                Pickup or Insured Pack
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Technical Specifications & Reviews */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 border-t border-white/10 pt-12">
        <div className="lg:col-span-5">
          <h2 className="font-display text-xl font-bold text-white mb-4">
            Technical Specifications
          </h2>
          <div className="bg-[#12161E] border border-white/10 rounded-xl divide-y divide-white/8">
            {Object.entries(activeProduct.specs || {}).map(([key, val]) => (
              <div key={key} className="px-5 py-3 flex justify-between gap-4 text-sm">
                <span className="text-slate-400">{key}</span>
                <span className="text-white font-medium text-right">{val}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-7 space-y-6">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-xl font-bold text-white">
              Customer Reviews ({reviews.length})
            </h2>
            <span className="text-sm font-mono tabular-nums text-slate-300">
              {activeProduct.rating_avg.toFixed(1)} / 5.0 average
            </span>
          </div>

          <div className="space-y-4">
            {reviews.map((r) => (
              <div
                key={r.id}
                className="bg-[#12161E] border border-white/10 rounded-xl p-5 space-y-2"
              >
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>
                    {r.author_name}
                    {r.is_verified_purchase ? ' · Verified Purchase' : ''}
                  </span>
                  <span className="inline-flex items-center gap-1 text-amber-400">
                    <Star className="w-2.5 h-2.5 fill-amber-400" />
                    {r.rating}.0
                  </span>
                </div>
                {r.title && <p className="text-sm font-semibold text-white">{r.title}</p>}
                <p className="text-sm text-slate-300 leading-relaxed">{r.comment}</p>
              </div>
            ))}
          </div>

          <form
            onSubmit={handleReviewSubmit}
            className="bg-[#12161E] border border-white/10 rounded-xl p-5 space-y-4"
          >
            <h3 className="text-sm font-semibold text-white">Write a Review</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                value={revAuthor}
                onChange={(e) => setRevAuthor(e.target.value)}
                placeholder="Your Name (Optional)"
                className="bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
              />
              <select
                value={revRating}
                onChange={(e) => setRevRating(Number(e.target.value))}
                className="bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
              >
                <option value={5}>5 Stars — Excellent</option>
                <option value={4}>4 Stars — Very Good</option>
                <option value={3}>3 Stars — Satisfactory</option>
                <option value={2}>2 Stars — Fair</option>
                <option value={1}>1 Star — Poor</option>
              </select>
              <input
                type="text"
                value={revTitle}
                onChange={(e) => setRevTitle(e.target.value)}
                placeholder="Review headline"
                className="bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
              />
            </div>
            <textarea
              rows={3}
              value={revComment}
              onChange={(e) => setRevComment(e.target.value)}
              required
              placeholder="Share benchmark temps, build fitment, or shipping feedback..."
              className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB]"
            >
              Submit Review
            </button>
          </form>
        </div>
      </div>

      {/* Related Products */}
      {(() => {
        const displayedRelated = mergeStoreProducts(related, { subsetOnly: true });
        if (displayedRelated.length === 0) return null;
        return (
          <section className="border-t border-white/10 pt-12">
            <h2 className="font-display text-2xl font-bold text-white mb-6">
              Related Hardware
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
              {displayedRelated.map((item) => (
                <ProductCard key={item.id} product={item} />
              ))}
            </div>
          </section>
        );
      })()}

      {/* Ask About Product Modal */}
      {askModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75">
          <div className="w-full max-w-md bg-[#12161E] border border-white/15 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-semibold text-white">
                Ask About {activeProduct.sku}
              </h3>
              <button
                type="button"
                onClick={() => setAskModalOpen(false)}
                aria-label="Close inquiry modal"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5"
              >
                <X className="w-3 h-3" />
                <span>Close</span>
              </button>
            </div>
            <form onSubmit={handleSubmitInquiry} className="space-y-3">
              <input
                type="text"
                required
                value={askName}
                onChange={(e) => setAskName(e.target.value)}
                placeholder="Your Name"
                className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
              />
              <input
                type="email"
                required
                value={askEmail}
                onChange={(e) => setAskEmail(e.target.value)}
                placeholder="Email Address"
                className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
              />
              <textarea
                rows={4}
                required
                value={askMsg}
                onChange={(e) => setAskMsg(e.target.value)}
                placeholder="Ask about BIOS version, clearance, or warranty..."
                className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
              />
              <button
                type="submit"
                disabled={askSending}
                className="w-full py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB]"
              >
                {askSending ? 'Sending...' : 'Send Product Inquiry'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Compact Sticky Mobile Buy Bar */}
      <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#0E121A]/95 backdrop-blur-md border-t border-white/12 px-3 py-2 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 basis-[120px]">
          <p className="text-[11px] text-slate-400 truncate">{activeProduct.name}</p>
          <p className="font-mono text-sm font-bold tabular-nums text-white">
            {formatPHP(finalPrice * qty)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <div className="inline-flex items-center border border-white/15 rounded-lg bg-[#0B0E14]">
            <button
              type="button"
              onClick={() => setQty((q) => Math.max(1, q - 1))}
              disabled={!inStock || qty <= 1}
              aria-label="Decrease quantity"
              className="p-1.5 text-slate-300 hover:text-white disabled:opacity-35"
            >
              <Minus className="w-2.5 h-2.5" />
            </button>
            <span className="px-2 text-xs font-mono tabular-nums text-white">
              {inStock ? qty : 0}
            </span>
            <button
              type="button"
              onClick={() => setQty((q) => Math.min(Math.max(1, activeProduct.stock_qty), q + 1))}
              disabled={!inStock || qty >= activeProduct.stock_qty}
              aria-label="Increase quantity"
              className="p-1.5 text-slate-300 hover:text-white disabled:opacity-35"
            >
              <Plus className="w-2.5 h-2.5" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!inStock) return;
              addToCart(activeProduct, qty, selectedVariantId);
            }}
            disabled={!inStock}
            aria-label="Add to Cart"
            className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border border-white/15 bg-[#12161E] text-xs font-semibold text-white hover:bg-white/10 disabled:opacity-40 whitespace-nowrap"
          >
            <ShoppingCart className="w-3 h-3 text-[#0088FF] shrink-0" />
            <span>Add</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (!inStock) return;
              buyNow(activeProduct, qty, selectedVariantId);
            }}
            disabled={!inStock}
            className="px-2.5 sm:px-3 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] disabled:opacity-40 whitespace-nowrap"
          >
            Buy Now
          </button>
        </div>
      </div>
    </div>
  );
}
