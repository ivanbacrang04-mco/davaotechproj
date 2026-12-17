import { useEffect, useState } from 'react';
import { Eye, Heart, Minus, Plus, Scale, Share2, ShoppingCart } from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import { ProductImage } from '../BrandMark.tsx';
import { formatPHP } from '../../lib/api.ts';
import type { Product } from '../../shared/types.ts';

export function ProductCard({
  product,
  layout = 'grid',
}: {
  product: Product;
  layout?: 'grid' | 'list';
}) {
  const {
    navigate,
    addToCart,
    buyNow,
    wishlistIds,
    toggleWishlist,
    compareList,
    toggleCompare,
    setQuickViewProduct,
    recordProductView,
    notify,
  } = useApp();

  const [qty, setQty] = useState(1);

  useEffect(() => {
    setQty(1);
  }, [product.id]);

  useEffect(() => {
    setQty((prev) => Math.min(Math.max(1, product.stock_qty), Math.max(1, prev)));
  }, [product.stock_qty]);

  const effectivePrice = product.sale_price_centavos ?? product.price_centavos;
  const hasDiscount =
    product.sale_price_centavos !== null && product.sale_price_centavos < product.price_centavos;
  const savingsCentavos = hasDiscount
    ? product.price_centavos - (product.sale_price_centavos ?? product.price_centavos)
    : 0;
  const discountPct =
    hasDiscount && product.price_centavos > 0
      ? Math.round((savingsCentavos / product.price_centavos) * 100)
      : 0;

  const isSaved = wishlistIds.includes(product.id);
  const isCompared = compareList.some((p) => p.id === product.id);
  const inStock = product.stock_qty > 0 && product.status === 'Active';
  const lowStock = inStock && product.stock_qty <= Math.max(1, product.low_stock_threshold);

  const specSummary = Object.entries(product.specs || {})
    .slice(0, 3)
    .map(([k, v]) => `${k}: ${v}`)
    .join(' · ');

  const openDetails = () => {
    recordProductView(product);
    navigate(`/product/${product.slug}`);
  };

  const openQuickView = () => {
    recordProductView(product);
    setQuickViewProduct(product);
  };

  const handleShare = async () => {
    const shareUrl = `${window.location.origin}/product/${product.slug}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      notify('Product link copied to clipboard.', 'success');
    } catch {
      notify(shareUrl, 'info');
    }
  };

  return (
    <article
      className={`group bg-[#12161E] border border-white/10 rounded-xl overflow-hidden flex transition-transform duration-150 hover:-translate-y-0.5 hover:border-white/20 ${
        layout === 'list' ? 'flex-col sm:flex-row' : 'flex-col'
      }`}
    >
      <div
        className={`relative bg-[#0C0F16] overflow-hidden shrink-0 ${
          layout === 'list' ? 'aspect-[4/3] sm:w-64 sm:aspect-auto' : 'aspect-[4/3] w-full'
        }`}
      >
        <button onClick={openDetails} className="w-full h-full block text-left">
          <ProductImage
            src={product.images[0]?.image_url}
            alt={product.name}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
        </button>

        {hasDiscount && discountPct > 0 && (
          <span className="absolute top-3 left-3 px-2 py-1 rounded-md bg-[#090B0F]/90 border border-[#0088FF]/40 text-[11px] font-mono font-semibold text-[#0088FF]">
            {discountPct}% Off
          </span>
        )}

        <button
          type="button"
          onClick={openQuickView}
          aria-label={`Quick view ${product.name}`}
          className="absolute top-3 right-3 px-2.5 py-1.5 rounded-md bg-[#090B0F]/85 border border-white/15 text-[11px] font-medium text-slate-100 hover:text-white hover:border-[#0088FF] inline-flex items-center gap-1.5 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100"
        >
          <Eye className="w-2.5 h-2.5 text-[#0088FF]" />
          Quick View
        </button>
      </div>

      <div className="p-5 flex-1 flex flex-col justify-between min-w-0">
        <div>
          <div className="flex items-center gap-1.5 text-xs text-slate-400 mb-1.5 truncate">
            <span>{product.brand_name}</span>
            <span aria-hidden="true">·</span>
            <span>{product.category_name}</span>
          </div>

          <button
            onClick={openDetails}
            className={`text-left font-display text-base font-semibold text-[#F4F6FA] hover:text-[#0088FF] transition-colors line-clamp-2 ${
              layout === 'list' ? '' : 'min-h-[2.75rem]'
            }`}
          >
            {product.name}
          </button>

          {specSummary && (
            <p className="mt-1.5 text-xs text-slate-400 truncate" title={specSummary}>
              {specSummary}
            </p>
          )}

          <div className="mt-2 flex items-center justify-between text-xs text-slate-400">
            <span className="font-mono">{product.sku}</span>
            <span
              className={
                !inStock
                  ? 'text-red-400'
                  : lowStock
                  ? 'text-amber-400 font-medium'
                  : 'text-emerald-400'
              }
            >
              {!inStock
                ? 'Out of Stock'
                : lowStock
                ? `Only ${product.stock_qty} left in stock`
                : `${product.stock_qty} left in stock`}
            </span>
          </div>
        </div>

        <div>
          <div className="mt-4 pt-3 border-t border-white/8 flex items-baseline justify-between gap-2">
            <div className="min-w-0">
              <span className="font-mono text-lg font-semibold tabular-nums text-white">
                {formatPHP(effectivePrice)}
              </span>
              {hasDiscount && (
                <span className="ml-2 font-mono text-xs tabular-nums text-slate-500 line-through">
                  {formatPHP(product.price_centavos)}
                </span>
              )}
              {hasDiscount && (
                <span className="block text-[11px] font-medium text-emerald-400 tabular-nums">
                  Save {formatPHP(savingsCentavos)}
                </span>
              )}
            </div>
            <span className="text-xs text-slate-300 tabular-nums shrink-0">
              {product.rating_avg.toFixed(1)} / 5 ({product.review_count})
            </span>
          </div>

          {/* Quantity selector */}
          <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#0B0E14] px-2.5 py-1.5">
            <div className="min-w-0">
              <span className="text-[11px] text-slate-400 block leading-tight">Quantity</span>
              <span className="text-xs font-mono tabular-nums text-[#0088FF] font-semibold">
                {inStock ? formatPHP(effectivePrice * qty) : 'Out of stock'}
              </span>
            </div>
            <div className="inline-flex items-center border border-white/15 rounded-md bg-[#12161E] shrink-0">
              <button
                type="button"
                onClick={() => setQty((q) => Math.max(1, q - 1))}
                disabled={!inStock || qty <= 1}
                aria-label="Decrease quantity"
                className="p-1.5 text-slate-300 hover:text-white disabled:opacity-35 disabled:cursor-not-allowed"
              >
                <Minus className="w-2.5 h-2.5" />
              </button>
              <span className="px-2.5 min-w-[2rem] text-center text-xs font-mono tabular-nums text-white">
                {inStock ? qty : 0}
              </span>
              <button
                type="button"
                onClick={() => setQty((q) => Math.min(Math.max(1, product.stock_qty), q + 1))}
                disabled={!inStock || qty >= product.stock_qty}
                aria-label="Increase quantity"
                className="p-1.5 text-slate-300 hover:text-white disabled:opacity-35 disabled:cursor-not-allowed"
              >
                <Plus className="w-2.5 h-2.5" />
              </button>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              onClick={() => {
                if (!inStock) return;
                addToCart(product, qty);
                setQty(1);
              }}
              disabled={!inStock}
              className="px-3 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <ShoppingCart className="w-2.5 h-2.5" />
              Add to Cart
            </button>
            <button
              onClick={() => {
                if (!inStock) return;
                buyNow(product, qty);
              }}
              disabled={!inStock}
              className="px-3 py-2 rounded-lg border border-white/15 text-slate-200 text-xs font-medium hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
            >
              Buy Now
            </button>
          </div>

          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <button
              onClick={openDetails}
              className="font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap"
            >
              View Details
            </button>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                onClick={() => toggleWishlist(product.id)}
                aria-label="Add to wishlist"
                title="Add to Wishlist"
                className={`inline-flex items-center gap-1 px-2 py-1 rounded border transition-colors whitespace-nowrap ${
                  isSaved
                    ? 'border-[#0088FF]/45 bg-[#0088FF]/10 text-[#66B8FF]'
                    : 'border-white/10 text-slate-300 hover:text-white hover:bg-white/5'
                }`}
              >
                <Heart className="w-2.5 h-2.5 shrink-0" />
                <span>{isSaved ? 'Saved' : 'Save'}</span>
              </button>
              <button
                onClick={() => toggleCompare(product)}
                aria-label="Compare product"
                title="Compare Product"
                className={`inline-flex items-center gap-1 px-2 py-1 rounded border transition-colors whitespace-nowrap ${
                  isCompared
                    ? 'border-[#0088FF]/45 bg-[#0088FF]/10 text-[#66B8FF]'
                    : 'border-white/10 text-slate-300 hover:text-white hover:bg-white/5'
                }`}
              >
                <Scale className="w-2.5 h-2.5 shrink-0" />
                <span>{isCompared ? 'Compared' : 'Compare'}</span>
              </button>
              <button
                onClick={handleShare}
                aria-label="Share product"
                title="Share Product"
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 text-slate-300 hover:text-white hover:bg-white/5 transition-colors whitespace-nowrap"
              >
                <Share2 className="w-2.5 h-2.5 shrink-0" />
                <span>Share</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </article>
  );
}
