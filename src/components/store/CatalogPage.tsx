import { useEffect, useState } from 'react';
import { ArrowRight, LayoutGrid, List, Search } from 'lucide-react';
import { useApp, useLiveSync } from '../../context/AppContext.tsx';
import { apiFetch, formatPHP } from '../../lib/api.ts';
import { ProductImage } from '../BrandMark.tsx';
import { ProductCard } from './ProductCard.tsx';
import type { Product } from '../../shared/types.ts';

export function CategoriesDirectoryPage() {
  const { categories, navigate } = useApp();
  const groups = [
    'LAPTOPS',
    'DESKTOP',
    'PARTS & OTHERS',
    'MONITORS & ACCESSORIES',
  ];

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-12">
      <div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold text-white">
          Product Categories
        </h1>
        <p className="text-sm text-slate-400 mt-2">
          Select any department or specialized component category to browse our live inventory.
        </p>
      </div>

      <div className="space-y-10">
        {groups.map((grp) => {
          const items = categories.filter((c) => c.parent_group === grp);
          return (
            <section key={grp} className="border-t border-white/10 pt-8">
              <div className="flex items-center justify-between mb-5">
                <h2 className="font-display text-xl font-semibold text-white">{grp}</h2>
                <button
                  onClick={() => navigate(`/shop?group=${encodeURIComponent(grp)}`)}
                  className="text-xs font-medium text-[#0088FF] hover:underline inline-flex items-center gap-1"
                >
                  View all in {grp.toLowerCase()}
                  <ArrowRight className="w-2.5 h-2.5" />
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {items.map((cat) => (
                  <button
                    key={cat.id}
                    onClick={() => navigate(`/shop?category=${cat.slug}`)}
                    className="bg-[#12161E] border border-white/10 rounded-xl p-4 text-left hover:border-[#0088FF]/60 transition-colors"
                  >
                    <p className="text-sm font-semibold text-white">{cat.name}</p>
                    <p className="text-xs text-slate-400 mt-1 tabular-nums">
                      {cat.product_count} {cat.product_count === 1 ? 'product' : 'products'}
                    </p>
                  </button>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

export function CatalogPage() {
  const { route, recentlyViewed, navigate, recordProductView, mergeStoreProducts } = useApp();
  const params = new URLSearchParams(route.split('?')[1] || '');

  const [q, setQ] = useState(params.get('q') || '');
  const [group, setGroup] = useState(params.get('group') || '');
  const [category, setCategory] = useState(params.get('category') || '');
  const [brand, setBrand] = useState(params.get('brand') || '');
  const [minPrice, setMinPrice] = useState(params.get('minPrice') || '');
  const [maxPrice, setMaxPrice] = useState(params.get('maxPrice') || '');
  const [onSale, setOnSale] = useState(params.get('onSale') === '1');
  const [inStockOnly, setInStockOnly] = useState(params.get('inStock') === '1');
  const [sort, setSort] = useState(params.get('sort') || 'featured');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const p = new URLSearchParams(route.split('?')[1] || '');
    setQ(p.get('q') || '');
    setGroup(p.get('group') || '');
    setCategory(p.get('category') || '');
    setBrand(p.get('brand') || '');
    setMinPrice(p.get('minPrice') || '');
    setMaxPrice(p.get('maxPrice') || '');
    setOnSale(p.get('onSale') === '1');
    setInStockOnly(p.get('inStock') === '1');
  }, [route]);

  const fetchProducts = (silent = false) => {
    if (!silent) setLoading(true);
    const qs = new URLSearchParams();
    if (q) qs.set('q', q);
    if (group) qs.set('group', group);
    if (category) qs.set('category', category);
    if (brand) qs.set('brand', brand);
    if (minPrice) qs.set('minPrice', minPrice);
    if (maxPrice) qs.set('maxPrice', maxPrice);
    if (onSale) qs.set('onSale', '1');
    if (inStockOnly) qs.set('inStock', '1');
    if (sort) qs.set('sort', sort);

    apiFetch<Product[]>(`/api/products?${qs.toString()}`)
      .then((rows) => {
        if (Array.isArray(rows)) setProducts(rows);
      })
      .catch(() => {})
      .finally(() => {
        if (!silent) setLoading(false);
      });
  };

  useEffect(() => {
    fetchProducts(false);
  }, [q, group, category, brand, minPrice, maxPrice, onSale, inStockOnly, sort]);

  useLiveSync(['products', 'inventory'], () => fetchProducts(true));

  const clearSearchAndSelection = () => {
    setQ('');
    setGroup('');
    setCategory('');
    setBrand('');
    setMinPrice('');
    setMaxPrice('');
    setOnSale(false);
    setInStockOnly(false);
    setSort('featured');
    navigate('/shop');
  };

  const hasQuerySelection = Boolean(
    q || group || category || brand || minPrice || maxPrice || onSale || inStockOnly
  );

  const displayedCatalogProducts = mergeStoreProducts(products, {
    q,
    group,
    category,
    brand,
    minPrice: minPrice ? Number(minPrice) : 0,
    maxPrice: maxPrice ? Number(maxPrice) : 0,
    onSale,
    inStock: inStockOnly,
    sort,
  });

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-7">
      <section className="rounded-xl border border-white/10 bg-gradient-to-br from-[#121824] via-[#0E131D] to-[#090B0F] p-5 sm:p-7 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
        <div className="space-y-2 max-w-3xl">
          <p className="text-xs font-medium tracking-wide text-[#0088FF]">
            Laptops · Desktop · Davao City Hub
          </p>
          <h1 className="font-display text-2xl sm:text-3xl lg:text-4xl font-bold text-white tracking-tight [text-wrap:balance]">
            QUALITY HARDWARE & LAPTOPS AT BARGAIN VALUE
          </h1>
          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
            Brand new and pre-owned laptops, desktops, components, and accessories with verified store warranties and GCash, BPI, Cash on Delivery, and Cash Payment support.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              setOnSale(true);
              navigate('/shop?onSale=1');
            }}
            className={`px-4 py-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
              onSale
                ? 'bg-[#0088FF] text-white'
                : 'bg-[#0088FF]/15 border border-[#0088FF]/40 text-[#66B8FF] hover:bg-[#0088FF]/25'
            }`}
          >
            Bargain Offers
          </button>
          <button
            type="button"
            onClick={() => navigate('/categories')}
            className="px-4 py-2.5 rounded-lg border border-white/15 text-slate-100 text-xs font-medium hover:bg-white/5 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            Product Categories
            <ArrowRight className="w-3 h-3" />
          </button>
        </div>
      </section>

      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-white/10">
        <div>
          <h2 className="font-display text-xl sm:text-2xl font-bold text-white">Hardware Catalog</h2>
          <div className="flex flex-wrap items-center gap-3 mt-1">
            <p className="text-sm text-slate-400 tabular-nums">
              Showing {displayedCatalogProducts.length} {displayedCatalogProducts.length === 1 ? 'product' : 'products'}
            </p>
            {hasQuerySelection && (
              <button
                type="button"
                onClick={clearSearchAndSelection}
                className="text-xs text-[#0088FF] hover:underline"
              >
                Show All Products
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 w-full md:w-auto">
          <div className="relative basis-full sm:basis-auto sm:flex-initial min-w-0">
            <Search className="w-3 h-3 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name, SKU, or brand..."
              className="bg-[#12161E] border border-white/15 rounded-lg pl-9 pr-4 py-2 text-sm text-white placeholder:text-slate-400 focus:outline-none focus:border-[#0088FF] w-full sm:w-64"
            />
          </div>

          <select
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            aria-label="Sort products"
            className="flex-1 sm:flex-initial bg-[#12161E] border border-white/15 rounded-lg px-3.5 py-2 text-sm text-white focus:outline-none focus:border-[#0088FF]"
          >
            <option value="featured">Sort: Featured</option>
            <option value="price_asc">Lowest Price</option>
            <option value="price_desc">Highest Price</option>
            <option value="newest">Newest Arrivals</option>
            <option value="bestseller">Best-Selling</option>
            <option value="rating">Highest Rated</option>
          </select>

          <div className="inline-flex items-center p-1 bg-[#12161E] border border-white/15 rounded-lg shrink-0 gap-1">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              aria-label="Grid view"
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium whitespace-nowrap ${
                viewMode === 'grid' ? 'bg-[#0088FF] text-white' : 'text-slate-300 hover:text-white'
              }`}
            >
              <LayoutGrid className="w-3 h-3 shrink-0" />
              <span>Grid</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              aria-label="List view"
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium whitespace-nowrap ${
                viewMode === 'list' ? 'bg-[#0088FF] text-white' : 'text-slate-300 hover:text-white'
              }`}
            >
              <List className="w-3 h-3 shrink-0" />
              <span>List</span>
            </button>
          </div>
        </div>
      </div>

      {/* Product Grid / List */}
      <div>
        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <div
                key={n}
                className="h-96 rounded-xl bg-[#12161E] border border-white/10 animate-pulse"
              />
            ))}
          </div>
        ) : displayedCatalogProducts.length === 0 ? (
          <div className="bg-[#12161E] border border-white/10 rounded-xl p-12 text-center space-y-3">
            {hasQuerySelection ? (
              <>
                <p className="text-base font-medium text-white">
                  No matching hardware found.
                </p>
                <button
                  onClick={clearSearchAndSelection}
                  className="px-4 py-2 rounded-lg bg-[#0088FF] text-white text-sm font-medium hover:bg-[#0073DB]"
                >
                  Show All Products
                </button>
              </>
            ) : (
              <>
                <p className="text-base font-medium text-white">No products available yet.</p>
                <p className="text-xs text-slate-400">
                  Products added by the store will appear here.
                </p>
              </>
            )}
          </div>
        ) : (
          <div
            className={
              viewMode === 'list'
                ? 'space-y-4'
                : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6'
            }
          >
            {displayedCatalogProducts.map((p) => (
              <ProductCard key={p.id} product={p} layout={viewMode} />
            ))}
          </div>
        )}
      </div>

      {/* Recently Viewed Strip */}
      {recentlyViewed.length > 0 && (
        <section className="border-t border-white/10 pt-8 space-y-4">
          <h2 className="font-display text-lg font-semibold text-white">Recently Viewed</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            {recentlyViewed.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  recordProductView(item);
                  navigate(`/product/${item.slug}`);
                }}
                className="bg-[#12161E] border border-white/10 rounded-xl overflow-hidden text-left hover:border-[#0088FF]/60 transition-colors"
              >
                <div className="aspect-[4/3] bg-[#0B0E14] overflow-hidden">
                  <ProductImage
                    src={item.images[0]?.image_url}
                    alt={item.name}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="p-3 space-y-1">
                  <p className="text-xs font-medium text-white line-clamp-1">{item.name}</p>
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-mono text-xs font-semibold tabular-nums text-[#0088FF]">
                      {formatPHP(item.sale_price_centavos ?? item.price_centavos)}
                    </p>
                    <span
                      className={`text-[11px] tabular-nums ${
                        item.stock_qty > 0 && item.status === 'Active'
                          ? 'text-emerald-400'
                          : 'text-red-400'
                      }`}
                    >
                      {item.stock_qty > 0 && item.status === 'Active'
                        ? `${item.stock_qty} left`
                        : 'Out of Stock'}
                    </span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
