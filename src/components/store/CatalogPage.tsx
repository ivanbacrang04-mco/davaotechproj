import { useEffect, useState } from 'react';
import { ArrowRight, LayoutGrid, List, Search, SlidersHorizontal } from 'lucide-react';
import { useApp, useLiveSync } from '../../context/AppContext.tsx';
import { apiFetch, formatPHP } from '../../lib/api.ts';
import { ProductImage } from '../BrandMark.tsx';
import { ProductCard } from './ProductCard.tsx';
import type { Product } from '../../shared/types.ts';

export function CategoriesDirectoryPage() {
  const { categories, navigate } = useApp();
  const groups = [
    'GAMING & OFFICE LAPTOPS',
    'DESKTOP PCS & SYSTEMS',
    'PARTS & UPGRADES',
    'MONITORS & ACCESSORIES',
  ];

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-12">
      <div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold text-white">
          All Hardware Categories
        </h1>
        <p className="text-sm text-slate-400 mt-2">
          Select any department or specialized component category to filter our live inventory.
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
                  <ArrowRight className="w-3.5 h-3.5" />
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
  const { route, categories, brands, recentlyViewed, navigate, recordProductView } = useApp();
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
      .then(setProducts)
      .catch(() => {})
      .finally(() => {
        if (!silent) setLoading(false);
      });
  };

  useEffect(() => {
    fetchProducts(false);
  }, [q, group, category, brand, minPrice, maxPrice, onSale, inStockOnly, sort]);

  useLiveSync(['products', 'inventory'], () => fetchProducts(true));

  const clearFilters = () => {
    setQ('');
    setGroup('');
    setCategory('');
    setBrand('');
    setMinPrice('');
    setMaxPrice('');
    setOnSale(false);
    setInStockOnly(false);
    setSort('featured');
  };

  const applyBudgetPreset = (min: string, max: string) => {
    const isSame = minPrice === min && maxPrice === max;
    setMinPrice(isSame ? '' : min);
    setMaxPrice(isSame ? '' : max);
  };

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-white/10">
        <div>
          <h1 className="font-display text-3xl font-bold text-white">Hardware Catalog</h1>
          <p className="text-sm text-slate-400 mt-1 tabular-nums">
            Showing {products.length} {products.length === 1 ? 'product' : 'products'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Filter by name, SKU, or brand..."
              className="bg-[#12161E] border border-white/15 rounded-lg pl-9 pr-4 py-2 text-sm text-white placeholder:text-slate-400 focus:outline-none focus:border-[#0088FF] w-64"
            />
          </div>

          <select
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            aria-label="Sort products"
            className="bg-[#12161E] border border-white/15 rounded-lg px-3.5 py-2 text-sm text-white focus:outline-none focus:border-[#0088FF]"
          >
            <option value="featured">Sort: Featured</option>
            <option value="price_asc">Lowest Price</option>
            <option value="price_desc">Highest Price</option>
            <option value="newest">Newest Arrivals</option>
            <option value="bestseller">Best-Selling</option>
            <option value="rating">Highest Rated</option>
          </select>

          <div className="inline-flex items-center p-1 bg-[#12161E] border border-white/15 rounded-lg">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              aria-label="Grid view"
              className={`p-1.5 rounded ${
                viewMode === 'grid' ? 'bg-[#0088FF] text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              aria-label="List view"
              className={`p-1.5 rounded ${
                viewMode === 'list' ? 'bg-[#0088FF] text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <List className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Quick Filter Chips */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={clearFilters}
          className={`px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
            !q && !group && !category && !brand && !minPrice && !maxPrice && !onSale && !inStockOnly
              ? 'bg-[#0088FF] border-[#0088FF] text-white'
              : 'bg-[#12161E] border-white/12 text-slate-300 hover:text-white'
          }`}
        >
          All Items
        </button>
        <button
          type="button"
          onClick={() => setOnSale((v) => !v)}
          className={`px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
            onSale
              ? 'bg-[#0088FF] border-[#0088FF] text-white'
              : 'bg-[#12161E] border-white/12 text-slate-300 hover:text-white'
          }`}
        >
          On Sale
        </button>
        <button
          type="button"
          onClick={() => setInStockOnly((v) => !v)}
          className={`px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
            inStockOnly
              ? 'bg-[#0088FF] border-[#0088FF] text-white'
              : 'bg-[#12161E] border-white/12 text-slate-300 hover:text-white'
          }`}
        >
          In Stock Only
        </button>
        <button
          type="button"
          onClick={() => applyBudgetPreset('', '15000')}
          className={`px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
            minPrice === '' && maxPrice === '15000'
              ? 'bg-[#0088FF] border-[#0088FF] text-white'
              : 'bg-[#12161E] border-white/12 text-slate-300 hover:text-white'
          }`}
        >
          Under ₱15k
        </button>
        <button
          type="button"
          onClick={() => applyBudgetPreset('15000', '30000')}
          className={`px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
            minPrice === '15000' && maxPrice === '30000'
              ? 'bg-[#0088FF] border-[#0088FF] text-white'
              : 'bg-[#12161E] border-white/12 text-slate-300 hover:text-white'
          }`}
        >
          ₱15k – ₱30k
        </button>
        <button
          type="button"
          onClick={() => applyBudgetPreset('30000', '')}
          className={`px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
            minPrice === '30000' && maxPrice === ''
              ? 'bg-[#0088FF] border-[#0088FF] text-white'
              : 'bg-[#12161E] border-white/12 text-slate-300 hover:text-white'
          }`}
        >
          ₱30k+ Builds
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Sidebar Filters */}
        <aside className="lg:col-span-3 space-y-6">
          <div className="bg-[#12161E] border border-white/10 rounded-xl p-5 space-y-5">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-white inline-flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-[#0088FF]" />
                Filters
              </span>
              <button
                onClick={clearFilters}
                className="text-xs text-[#0088FF] hover:underline"
              >
                Reset
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Department
              </label>
              <select
                value={group}
                onChange={(e) => {
                  setGroup(e.target.value);
                  setCategory('');
                }}
                className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#0088FF]"
              >
                <option value="">All Departments</option>
                <option value="GAMING & OFFICE LAPTOPS">Gaming & Office Laptops</option>
                <option value="DESKTOP PCS & SYSTEMS">Desktop PCs & Systems</option>
                <option value="PARTS & UPGRADES">Parts & Upgrades</option>
                <option value="MONITORS & ACCESSORIES">Monitors & Accessories</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Category
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#0088FF]"
              >
                <option value="">All Categories</option>
                {categories
                  .filter((c) => !group || c.parent_group === group)
                  .map((c) => (
                    <option key={c.id} value={c.slug}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Brand
              </label>
              <select
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#0088FF]"
              >
                <option value="">All Brands</option>
                {brands.map((b) => (
                  <option key={b.id} value={b.slug}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Price Range (₱)
              </label>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  min={0}
                  value={minPrice}
                  onChange={(e) => setMinPrice(e.target.value)}
                  placeholder="Min ₱"
                  className="bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white tabular-nums focus:outline-none focus:border-[#0088FF]"
                />
                <input
                  type="number"
                  min={0}
                  value={maxPrice}
                  onChange={(e) => setMaxPrice(e.target.value)}
                  placeholder="Max ₱"
                  className="bg-[#0B0E14] border border-white/15 rounded-lg px-3 py-2 text-sm text-white tabular-nums focus:outline-none focus:border-[#0088FF]"
                />
              </div>
            </div>
          </div>
        </aside>

        {/* Product Grid / List */}
        <div className="lg:col-span-9">
          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <div
                  key={n}
                  className="h-96 rounded-xl bg-[#12161E] border border-white/10 animate-pulse"
                />
              ))}
            </div>
          ) : products.length === 0 ? (
            <div className="bg-[#12161E] border border-white/10 rounded-xl p-12 text-center space-y-3">
              {q || group || category || brand || minPrice || maxPrice || onSale || inStockOnly ? (
                <>
                  <p className="text-base font-medium text-white">
                    No hardware matches your current filters.
                  </p>
                  <button
                    onClick={clearFilters}
                    className="px-4 py-2 rounded-lg bg-[#0088FF] text-white text-sm font-medium hover:bg-[#0073DB]"
                  >
                    Clear All Filters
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
                  : 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6'
              }
            >
              {products.map((p) => (
                <ProductCard key={p.id} product={p} layout={viewMode} />
              ))}
            </div>
          )}
        </div>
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
