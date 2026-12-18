import crypto from 'node:crypto';
import { Router } from 'express';
import { db, checkpointDatabase } from './db.ts';
import { requireAuth, resolveUserById } from './routes-auth.ts';
import {
  extractBearerToken,
  verifyAuthToken,
  sanitizeText,
  verifyPayMongoWebhookSignature,
  getSandboxWebhookSecret,
  type AuthedRequest,
} from './security.ts';
import {
  createPayMongoCheckoutSession,
  verifyCheckoutSessionWithProvider,
  applyVerifiedPaymentOutcome,
  buildSignedSandboxWebhookPayload,
  isPayMongoConfigured,
} from './paymongo.ts';
import {
  getVapidPublicKey,
  upsertPushSubscription,
  removePushSubscription,
  sendPushNotification,
  sendPushTestToEndpoint,
  type PushAudience,
} from './push.ts';
import {
  calculateShippingQuote,
  detectAddressLandmark,
  inferApproximateAddressFromCoords,
  inferPhilippinePostalCode,
  resolveFallbackLocationPoint,
  STORE_ORIGIN,
} from '../shared/shipping.ts';
import { emitLiveSync } from './realtime.ts';
import type { PaymentMethod, Product } from '../shared/types.ts';

function parseOptionalCoord(rawLat: unknown, rawLng: unknown): { lat: number; lng: number } | null {
  if (rawLat === undefined || rawLat === null || rawLat === '' || rawLng === undefined || rawLng === null || rawLng === '') {
    return null;
  }
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

function getMapsRestApiKey(): string {
  return (
    process.env.VITE_GOOGLE_MAPS_API_KEY?.trim() ||
    process.env.GOOGLE_MAPS_API_KEY?.trim() ||
    ''
  );
}

interface GoogleAddressComponent {
  long_name: string;
  short_name: string;
  types: string[];
}

interface GoogleAddressDescriptor {
  landmarks?: {
    display_name?: { text?: string };
    types?: string[];
    spatial_relationship?: string;
    straight_line_distance_meters?: number;
  }[];
  areas?: {
    display_name?: { text?: string };
  }[];
}

interface GoogleGeocodeEntry {
  formatted_address?: string;
  types?: string[];
  geometry?: { location?: { lat?: number; lng?: number } };
  address_components?: GoogleAddressComponent[];
}

function isPlusCodeText(val: string): boolean {
  return /^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,}/i.test(val.trim());
}

function normalizePhProvince(city: string, rawProvince: string): string {
  const c = city.toLowerCase();
  const p = rawProvince.trim();
  if (c.includes('davao city') && (!p || p.toLowerCase() === 'davao region' || p.toLowerCase() === 'region xi')) {
    return 'Davao del Sur';
  }
  if (p.toLowerCase() === 'national capital region' || p.toLowerCase() === 'ncr') {
    return 'Metro Manila';
  }
  return p;
}

function parseGeocodeResult(
  result: GoogleGeocodeEntry,
  addressDescriptor?: GoogleAddressDescriptor
) {
  return parseGoogleGeocodeResults([result], addressDescriptor);
}

function formatGoogleDescriptorLandmark(
  addressDescriptor?: GoogleAddressDescriptor,
  fallbackPoi?: string,
  fallbackSublocality?: string
): string {
  const firstLandmark = addressDescriptor?.landmarks?.[0]?.display_name?.text?.trim();
  if (firstLandmark) {
    return `Near ${firstLandmark}`;
  }
  if (fallbackPoi) {
    return `Near ${fallbackPoi}`;
  }
  const firstArea = addressDescriptor?.areas?.[0]?.display_name?.text?.trim();
  if (firstArea) {
    return `Near ${firstArea}`;
  }
  if (fallbackSublocality) {
    return `Near ${fallbackSublocality}`;
  }
  return '';
}

function parseGoogleGeocodeResults(
  results: GoogleGeocodeEntry[],
  addressDescriptor?: GoogleAddressDescriptor
) {
  const allComps = results.flatMap((r) => r.address_components || []);
  const pick = (...types: string[]) => {
    for (const r of results) {
      const found = (r.address_components || []).find(
        (c) => types.some((t) => c.types.includes(t)) && !c.types.includes('plus_code')
      );
      if (found?.long_name && !isPlusCodeText(found.long_name)) return found.long_name;
    }
    const fallback = allComps.find(
      (c) => types.some((t) => c.types.includes(t)) && !c.types.includes('plus_code')
    );
    return fallback?.long_name && !isPlusCodeText(fallback.long_name) ? fallback.long_name : '';
  };

  const streetNumber = pick('street_number');
  const route = pick('route');
  const premise = pick('premise', 'subpremise', 'establishment', 'point_of_interest');
  const poiOnly = pick('point_of_interest', 'establishment', 'premise');
  const sublocality = pick(
    'sublocality_level_2',
    'sublocality_level_1',
    'sublocality',
    'neighborhood'
  );
  const city =
    pick('locality') ||
    pick('administrative_area_level_3') ||
    pick('administrative_area_level_2');
  const rawProvince =
    pick('administrative_area_level_2') || pick('administrative_area_level_1');
  const postalCode = pick('postal_code');

  const streetLine = [streetNumber, route].filter(Boolean).join(' ');
  const streetParts = Array.from(
    new Set([streetLine || premise, sublocality].filter(Boolean))
  );
  const nonPlusFormatted =
    results.find((r) => r.formatted_address && !isPlusCodeText(r.formatted_address))
      ?.formatted_address ||
    results[0]?.formatted_address ||
    '';
  const cleanedFormatted = nonPlusFormatted
    .replace(/^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,}\s*,?\s*/i, '')
    .trim();
  const streetAddress =
    streetParts.join(', ') ||
    cleanedFormatted.split(',').slice(0, 2).join(',').trim();

  const resolvedCity = city || (cleanedFormatted.includes('Davao') ? 'Davao City' : '');
  const resolvedProvince = normalizePhProvince(
    resolvedCity,
    rawProvince || (cleanedFormatted.includes('Davao') ? 'Davao del Sur' : '')
  );

  const lat = Number(results[0]?.geometry?.location?.lat);
  const lng = Number(results[0]?.geometry?.location?.lng);
  const descriptorLandmark = formatGoogleDescriptorLandmark(
    addressDescriptor,
    poiOnly,
    sublocality
  );
  const landmark =
    descriptorLandmark ||
    detectAddressLandmark({
      shippingAddress: streetAddress || cleanedFormatted,
      city: resolvedCity,
      province: resolvedProvince,
      postalCode,
      lat: Number.isFinite(lat) ? lat : null,
      lng: Number.isFinite(lng) ? lng : null,
    });

  return {
    formattedAddress: cleanedFormatted || nonPlusFormatted,
    streetAddress,
    city: resolvedCity,
    province: resolvedProvince,
    postalCode: postalCode || (resolvedCity ? inferPhilippinePostalCode(resolvedCity, resolvedProvince) : ''),
    lat,
    lng,
    landmark,
  };
}

async function reverseGeocodeViaNominatim(lat: number, lng: number) {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&addressdetails=1&zoom=18&accept-language=en`;
  const resp = await fetch(url, {
    headers: {
      'User-Agent': 'DavaoTechBargainStore/1.0 (https://circuit-enthusiast.local)',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(6000),
  });
  if (!resp.ok) return null;
  const data = (await resp.json()) as {
    name?: string;
    display_name?: string;
    address?: Record<string, string | undefined>;
  };
  const addr = data.address || {};
  const houseNumber = addr.house_number || '';
  const road = addr.road || addr.pedestrian || addr.footway || addr.residential || '';
  const area =
    addr.neighbourhood ||
    addr.quarter ||
    addr.suburb ||
    addr.village ||
    addr.hamlet ||
    addr.city_district ||
    '';
  const poi =
    addr.amenity ||
    addr.shop ||
    addr.mall ||
    addr.building ||
    (data.name && data.name !== road ? data.name : '') ||
    '';
  const line = [houseNumber, road].filter(Boolean).join(' ');
  const streetParts = Array.from(new Set([line || poi, area].filter(Boolean)));
  const city =
    addr.city ||
    addr.town ||
    addr.municipality ||
    addr.county ||
    (addr.state_district?.includes('Davao') ? 'Davao City' : '') ||
    '';
  const rawProvince =
    addr.province ||
    (city.toLowerCase().includes('davao') ? 'Davao del Sur' : '') ||
    addr.state ||
    addr.region ||
    '';
  const province = normalizePhProvince(city, rawProvince);
  const postalCode = addr.postcode || '';
  const streetAddress =
    streetParts.join(', ') ||
    (data.display_name ? data.display_name.split(',').slice(0, 2).join(',').trim() : '');

  const landmark =
    (poi ? `Near ${poi}` : '') ||
    (area ? `Near ${area}${city ? `, ${city}` : ''}` : '') ||
    detectAddressLandmark({
      shippingAddress: streetAddress,
      city,
      province,
      postalCode,
      lat,
      lng,
    });

  return {
    formattedAddress: data.display_name || [streetAddress, city, province].filter(Boolean).join(', '),
    streetAddress,
    city,
    province,
    postalCode,
    landmark,
  };
}

export const storeRouter = Router();

function optionalAuth(req: AuthedRequest): AuthedRequest['authUser'] | null {
  const token = extractBearerToken(req);
  if (!token) return null;
  const payload = verifyAuthToken(token);
  if (!payload) return null;
  return resolveUserById(payload.uid);
}

function hydrateProducts(rows: Record<string, unknown>[]): Product[] {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r.id));
  const placeholders = ids.map(() => '?').join(',');
  const images = db
    .prepare(`SELECT id, product_id, image_url, alt_text, is_primary FROM product_images WHERE product_id IN (${placeholders}) ORDER BY is_primary DESC, sort_order ASC`)
    .all(...ids) as { id: number; product_id: number; image_url: string; alt_text: string; is_primary: number }[];
  const variants = db
    .prepare(`SELECT id, product_id, variant_name, sku_suffix, price_delta_centavos FROM product_variants WHERE product_id IN (${placeholders})`)
    .all(...ids) as { id: number; product_id: number; variant_name: string; sku_suffix: string; price_delta_centavos: number }[];
  const catLinks = db
    .prepare(
      `SELECT pc.product_id, c.id, c.name, c.slug, c.parent_group
       FROM product_categories pc
       JOIN categories c ON c.id = pc.category_id
       WHERE pc.product_id IN (${placeholders})
       ORDER BY c.display_order ASC, c.id ASC`
    )
    .all(...ids) as {
    product_id: number;
    id: number;
    name: string;
    slug: string;
    parent_group: string;
  }[];

  return rows.map((r) => {
    let specs: Record<string, string> = {};
    let compatibility: Record<string, string | number | boolean> = {};
    try {
      specs = JSON.parse(String(r.specs_json || '{}'));
    } catch {
      specs = {};
    }
    try {
      compatibility = JSON.parse(String(r.compatibility_json || '{}'));
    } catch {
      compatibility = {};
    }
    const pid = Number(r.id);
    const prodCats = catLinks
      .filter((cl) => cl.product_id === pid)
      .map(({ id, name, slug, parent_group }) => ({ id, name, slug, parent_group }));
    const categoryIds = prodCats.length > 0 ? prodCats.map((c) => c.id) : [Number(r.category_id)];
    const categoryName =
      prodCats.length > 0 ? prodCats.map((c) => c.name).join(', ') : String(r.category_name);

    return {
      id: pid,
      sku: String(r.sku),
      name: String(r.name),
      slug: String(r.slug),
      brand_id: Number(r.brand_id),
      brand_name: String(r.brand_name),
      category_id: Number(r.category_id),
      category_ids: categoryIds,
      category_name: categoryName,
      category_slug: String(r.category_slug),
      parent_group: String(r.parent_group),
      categories: prodCats,
      model: String(r.model || ''),
      description: String(r.description || ''),
      specs,
      compatibility,
      price_centavos: Number(r.price_centavos),
      sale_price_centavos: r.sale_price_centavos !== null ? Number(r.sale_price_centavos) : null,
      warranty_info: String(r.warranty_info || ''),
      status: r.status as Product['status'],
      is_featured: Number(r.is_featured),
      is_bestseller: Number(r.is_bestseller),
      is_new_arrival: Number(r.is_new_arrival),
      rating_avg: Number(r.rating_avg),
      review_count: Number(r.review_count),
      stock_qty: Number(r.stock_qty ?? 0),
      reserved_qty: Number(r.reserved_qty ?? 0),
      low_stock_threshold: Number(r.low_stock_threshold ?? 5),
      warehouse_location: String(r.warehouse_location || 'Main Hub'),
      images: images.filter((i) => i.product_id === pid),
      variants: variants.filter((v) => v.product_id === pid),
    };
  });
}

storeRouter.get('/store/settings', (_req, res) => {
  const rows = db
    .prepare("SELECT setting_key, setting_value FROM store_settings WHERE setting_key NOT IN ('vapid_private_key')")
    .all() as {
    setting_key: string;
    setting_value: string;
  }[];
  const map: Record<string, string> = {};
  for (const r of rows) map[r.setting_key] = r.setting_value;
  map.paymongo_configured = isPayMongoConfigured() ? '1' : '0';
  res.json(map);
});

storeRouter.get('/categories', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT c.*, COUNT(DISTINCT p.id) as product_count
       FROM categories c
       LEFT JOIN product_categories pc ON pc.category_id = c.id
       LEFT JOIN products p ON p.id = pc.product_id AND p.status != 'Inactive'
       GROUP BY c.id
       ORDER BY c.display_order ASC`
    )
    .all();
  res.json(rows);
});

storeRouter.get('/brands', (_req, res) => {
  const rows = db.prepare('SELECT * FROM brands ORDER BY name ASC').all();
  res.json(rows);
});

storeRouter.get('/promotions', (_req, res) => {
  const promos = db
    .prepare("SELECT * FROM promotions WHERE is_active = 1 AND ends_at >= datetime('now') ORDER BY id DESC")
    .all();
  const coupons = db
    .prepare("SELECT code, discount_type, discount_value, min_order_centavos, expires_at FROM coupons WHERE is_active = 1 AND expires_at >= datetime('now')")
    .all();
  res.json({ promotions: promos, coupons });
});

storeRouter.get('/products', (req, res) => {
  const q = sanitizeText(req.query.q, 120);
  const category = sanitizeText(req.query.category, 80);
  const parentGroup = sanitizeText(req.query.group, 80);
  const brand = sanitizeText(req.query.brand, 80);
  const minPrice = Number(req.query.minPrice) || 0;
  const maxPrice = Number(req.query.maxPrice) || 0;
  const featured = req.query.featured === '1';
  const bestseller = req.query.bestseller === '1';
  const newArrival = req.query.newArrival === '1';
  const onSale = req.query.onSale === '1';
  const inStock = req.query.inStock === '1';
  const sort = sanitizeText(req.query.sort, 40);

  const clauses: string[] = ["p.status != 'Inactive'"];
  const params: (string | number)[] = [];

  if (q) {
    clauses.push(
      '(p.name LIKE ? OR p.sku LIKE ? OR b.name LIKE ? OR c.name LIKE ? OR EXISTS (SELECT 1 FROM product_categories pc JOIN categories c2 ON c2.id = pc.category_id WHERE pc.product_id = p.id AND c2.name LIKE ?))'
    );
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }
  if (category) {
    clauses.push(
      'EXISTS (SELECT 1 FROM product_categories pc JOIN categories c2 ON c2.id = pc.category_id WHERE pc.product_id = p.id AND c2.slug = ?)'
    );
    params.push(category);
  }
  if (parentGroup) {
    clauses.push(
      'EXISTS (SELECT 1 FROM product_categories pc JOIN categories c2 ON c2.id = pc.category_id WHERE pc.product_id = p.id AND c2.parent_group = ?)'
    );
    params.push(parentGroup);
  }
  if (brand) {
    clauses.push('b.slug = ?');
    params.push(brand);
  }
  if (minPrice > 0) {
    clauses.push('COALESCE(p.sale_price_centavos, p.price_centavos) >= ?');
    params.push(minPrice * 100);
  }
  if (maxPrice > 0) {
    clauses.push('COALESCE(p.sale_price_centavos, p.price_centavos) <= ?');
    params.push(maxPrice * 100);
  }
  if (featured) clauses.push('p.is_featured = 1');
  if (bestseller) clauses.push('p.is_bestseller = 1');
  if (newArrival) clauses.push('p.is_new_arrival = 1');
  if (onSale) clauses.push('p.sale_price_centavos IS NOT NULL AND p.sale_price_centavos < p.price_centavos');
  if (inStock) clauses.push("COALESCE(i.stock_qty, 0) > 0 AND p.status = 'Active'");

  let orderBy = 'p.is_featured DESC, p.id DESC';
  if (sort === 'price_asc') orderBy = 'COALESCE(p.sale_price_centavos, p.price_centavos) ASC';
  else if (sort === 'price_desc') orderBy = 'COALESCE(p.sale_price_centavos, p.price_centavos) DESC';
  else if (sort === 'newest') orderBy = 'p.created_at DESC, p.id DESC';
  else if (sort === 'bestseller') orderBy = 'p.is_bestseller DESC, p.review_count DESC';
  else if (sort === 'rating') orderBy = 'p.rating_avg DESC, p.review_count DESC';

  const sql = `
    SELECT p.*, b.name as brand_name, c.name as category_name, c.slug as category_slug, c.parent_group,
           i.stock_qty, i.reserved_qty, i.low_stock_threshold, i.warehouse_location
    FROM products p
    JOIN brands b ON b.id = p.brand_id
    JOIN categories c ON c.id = p.category_id
    LEFT JOIN inventory i ON i.product_id = p.id
    WHERE ${clauses.join(' AND ')}
    ORDER BY ${orderBy}
  `;
  const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
  res.json(hydrateProducts(rows));
});

storeRouter.get('/products/:slug', (req, res) => {
  const slug = sanitizeText(req.params.slug, 140);
  const row = db
    .prepare(
      `SELECT p.*, b.name as brand_name, c.name as category_name, c.slug as category_slug, c.parent_group,
              i.stock_qty, i.reserved_qty, i.low_stock_threshold, i.warehouse_location
       FROM products p
       JOIN brands b ON b.id = p.brand_id
       JOIN categories c ON c.id = p.category_id
       LEFT JOIN inventory i ON i.product_id = p.id
       WHERE p.slug = ? AND p.status != 'Inactive'`
    )
    .get(slug) as Record<string, unknown> | undefined;

  if (!row) {
    return res.status(404).json({ error: 'Product not found.' });
  }
  const [product] = hydrateProducts([row]);
  const reviews = db
    .prepare('SELECT * FROM product_reviews WHERE product_id = ? ORDER BY created_at DESC, id DESC')
    .all(product.id);

  const relatedRows = db
    .prepare(
      `SELECT p.*, b.name as brand_name, c.name as category_name, c.slug as category_slug, c.parent_group,
              i.stock_qty, i.reserved_qty, i.low_stock_threshold, i.warehouse_location
       FROM products p
       JOIN brands b ON b.id = p.brand_id
       JOIN categories c ON c.id = p.category_id
       LEFT JOIN inventory i ON i.product_id = p.id
       WHERE p.id != ? AND p.status != 'Inactive' AND (
         p.category_id = ?
         OR c.parent_group = ?
         OR EXISTS (
           SELECT 1 FROM product_categories pc1
           JOIN product_categories pc2 ON pc2.category_id = pc1.category_id
           WHERE pc1.product_id = ? AND pc2.product_id = p.id
         )
       )
       ORDER BY p.is_featured DESC LIMIT 4`
    )
    .all(product.id, product.category_id, product.parent_group, product.id) as Record<string, unknown>[];

  res.json({ product, reviews, related: hydrateProducts(relatedRows) });
});

storeRouter.post('/products/:id/reviews', (req: AuthedRequest, res) => {
  const authUser = optionalAuth(req);
  const productId = Number(req.params.id);
  const rating = Math.min(5, Math.max(1, Number(req.body?.rating) || 5));
  const title = sanitizeText(req.body?.title, 120);
  const comment = sanitizeText(req.body?.comment, 1000);
  const authorName = sanitizeText(req.body?.authorName, 80) || authUser?.fullName || 'Verified Shopper';

  if (!comment || comment.length < 5) {
    return res.status(400).json({ error: 'Review comment must be at least 5 characters.' });
  }

  const verifiedOrder = authUser
    ? db
        .prepare(
          `SELECT o.id FROM orders o
           JOIN order_items oi ON oi.order_id = o.id
           WHERE o.user_id = ? AND oi.product_id = ? AND o.payment_status = 'Paid' LIMIT 1`
        )
        .get(authUser.id, productId)
    : null;

  db.transaction(() => {
    db.prepare(
      `INSERT INTO product_reviews (product_id, user_id, author_name, rating, title, comment, is_verified_purchase)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      productId,
      authUser?.id ?? null,
      authorName,
      rating,
      title,
      comment,
      verifiedOrder ? 1 : 0
    );

    const stats = db
      .prepare('SELECT AVG(rating) as avg_r, COUNT(*) as cnt FROM product_reviews WHERE product_id = ?')
      .get(productId) as { avg_r: number; cnt: number };

    db.prepare('UPDATE products SET rating_avg = ?, review_count = ? WHERE id = ?').run(
      Math.round((stats.avg_r || 0) * 10) / 10,
      stats.cnt,
      productId
    );
  })();

  emitLiveSync(['products'], { source: 'store', productId });
  res.status(201).json({ message: 'Review published.' });
});

storeRouter.post('/coupons/validate', (req, res) => {
  const code = sanitizeText(req.body?.code, 40).toUpperCase();
  const subtotalCentavos = Number(req.body?.subtotalCentavos) || 0;
  if (!code) return res.status(400).json({ error: 'Enter a coupon code.' });

  const coupon = db
    .prepare('SELECT * FROM coupons WHERE code = ? AND is_active = 1')
    .get(code) as
    | {
        id: number;
        code: string;
        discount_type: 'percentage' | 'fixed';
        discount_value: number;
        min_order_centavos: number;
        max_uses: number;
        used_count: number;
        expires_at: string;
      }
    | undefined;

  if (!coupon) {
    return res.status(404).json({ error: 'Coupon code not found or inactive.' });
  }
  if (new Date(coupon.expires_at).getTime() < Date.now()) {
    return res.status(400).json({ error: 'This coupon has expired.' });
  }
  if (coupon.used_count >= coupon.max_uses) {
    return res.status(400).json({ error: 'This coupon has reached its redemption limit.' });
  }
  if (subtotalCentavos < coupon.min_order_centavos) {
    return res.status(400).json({
      error: `Minimum order of ₱${(coupon.min_order_centavos / 100).toLocaleString('en-PH')} required for this code.`,
    });
  }

  const discountCentavos =
    coupon.discount_type === 'percentage'
      ? Math.round((subtotalCentavos * coupon.discount_value) / 100)
      : Math.min(subtotalCentavos, coupon.discount_value);

  res.json({
    code: coupon.code,
    discountType: coupon.discount_type,
    discountValue: coupon.discount_value,
    discountCentavos,
  });
});

// Reverse Geocoding Proxy (Google Geocoding REST API -> Nominatim fallback -> PH coordinate fallback)
storeRouter.post('/maps/reverse-geocode', async (req, res) => {
  const coords = parseOptionalCoord(req.body?.lat, req.body?.lng);
  if (!coords) {
    return res.status(400).json({ error: 'Valid latitude and longitude coordinates are required.' });
  }
  const apiKey = getMapsRestApiKey();

  let formattedAddress = '';
  let streetAddress = '';
  let city = '';
  let province = '';
  let postalCode = '';
  let landmark = '';

  if (apiKey) {
    try {
      const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${coords.lat},${coords.lng}&extra_computations=ADDRESS_DESCRIPTORS&language=en&region=ph&key=${encodeURIComponent(apiKey)}`;
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      const data = (await response.json()) as {
        status?: string;
        error_message?: string;
        results?: GoogleGeocodeEntry[];
        address_descriptor?: GoogleAddressDescriptor;
      };

      if (
        response.status === 429 ||
        data.status === 'OVER_QUERY_LIMIT' ||
        data.status === 'OVER_DAILY_LIMIT'
      ) {
        return res.status(429).json({
          error: data.error_message || 'Google Maps Geocoding quota exceeded.',
          quotaExceeded: true,
        });
      }

      if (data.status === 'OK' && data.results && data.results.length > 0) {
        const parsed = parseGoogleGeocodeResults(data.results, data.address_descriptor);
        formattedAddress = parsed.formattedAddress;
        streetAddress = parsed.streetAddress;
        city = parsed.city;
        province = parsed.province;
        postalCode = parsed.postalCode;
        landmark = parsed.landmark;
      }
    } catch {
      // Fall through to Nominatim / local PH coordinate lookup
    }
  }

  if (!streetAddress || !city || !province || !postalCode || !landmark) {
    try {
      const nom = await reverseGeocodeViaNominatim(coords.lat, coords.lng);
      if (nom) {
        formattedAddress = formattedAddress || nom.formattedAddress;
        streetAddress = streetAddress || nom.streetAddress;
        city = city || nom.city;
        province = province || nom.province;
        postalCode = postalCode || nom.postalCode;
        landmark = landmark || nom.landmark;
      }
    } catch {
      // Fall through to local PH coordinate lookup
    }
  }

  const approx = inferApproximateAddressFromCoords(coords.lat, coords.lng);
  const finalCity = city || approx.city;
  const finalProvince = normalizePhProvince(finalCity, province) || approx.province;
  const finalPostalCode =
    postalCode || inferPhilippinePostalCode(finalCity, finalProvince) || approx.postalCode;
  const finalStreetAddress = streetAddress || approx.streetAddress;
  const finalFormatted =
    formattedAddress ||
    [finalStreetAddress, finalCity, finalProvince, finalPostalCode].filter(Boolean).join(', ');
  const finalLandmark =
    landmark ||
    detectAddressLandmark({
      shippingAddress: finalStreetAddress,
      city: finalCity,
      province: finalProvince,
      postalCode: finalPostalCode,
      lat: coords.lat,
      lng: coords.lng,
    });

  return res.json({
    lat: coords.lat,
    lng: coords.lng,
    formattedAddress: finalFormatted,
    streetAddress: finalStreetAddress,
    city: finalCity,
    province: finalProvince,
    postalCode: finalPostalCode,
    landmark: finalLandmark,
  });
});

async function geocodeViaNominatim(address: string, cityHint = '', provinceHint = '') {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(address)}&addressdetails=1&limit=1&countrycodes=ph&accept-language=en`;
  const resp = await fetch(url, {
    headers: {
      'User-Agent': 'DavaoTechBargainStore/1.0 (https://circuit-enthusiast.local)',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(5000),
  });
  if (!resp.ok) return null;
  const rows = (await resp.json()) as {
    lat?: string;
    lon?: string;
    name?: string;
    display_name?: string;
    address?: Record<string, string | undefined>;
  }[];
  const hit = rows?.[0];
  if (!hit?.lat || !hit?.lon) return null;
  const lat = Number(hit.lat);
  const lng = Number(hit.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const addr = hit.address || {};
  const city = addr.city || addr.town || addr.municipality || cityHint || '';
  const province = normalizePhProvince(city, addr.province || addr.state || provinceHint || '');
  const poi = addr.amenity || addr.shop || addr.mall || addr.building || hit.name || '';
  const area = addr.neighbourhood || addr.quarter || addr.suburb || addr.village || '';
  const streetAddress =
    [addr.house_number, addr.road, area].filter(Boolean).join(', ') || address;
  const landmark =
    (poi && poi.toLowerCase() !== city.toLowerCase() ? `Near ${poi}` : '') ||
    (area ? `Near ${area}${city ? `, ${city}` : ''}` : '') ||
    detectAddressLandmark({
      shippingAddress: streetAddress || address,
      city,
      province,
      postalCode: addr.postcode || '',
      lat,
      lng,
    });
  return {
    formattedAddress: hit.display_name || address,
    streetAddress,
    city,
    province,
    postalCode: addr.postcode || '',
    lat,
    lng,
    landmark,
    isApproximate: false,
  };
}

storeRouter.post('/maps/geocode', async (req, res) => {
  const address = sanitizeText(req.body?.address, 300);
  const cityHint = sanitizeText(req.body?.city, 80);
  const provinceHint = sanitizeText(req.body?.province, 80);
  const postalHint = sanitizeText(req.body?.postalCode, 20);
  if (!address) {
    return res.status(400).json({ error: 'Delivery address query is required.' });
  }
  const apiKey = getMapsRestApiKey();

  try {
    if (apiKey) {
      const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&extra_computations=ADDRESS_DESCRIPTORS&language=en&region=ph&key=${encodeURIComponent(apiKey)}`;
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      const data = (await response.json()) as {
        status?: string;
        error_message?: string;
        results?: GoogleGeocodeEntry[];
        address_descriptor?: GoogleAddressDescriptor;
      };

      if (
        response.status === 429 ||
        data.status === 'OVER_QUERY_LIMIT' ||
        data.status === 'OVER_DAILY_LIMIT'
      ) {
        // Fall through to Nominatim / local hub fallback rather than failing pin
      } else if (data.status === 'OK' && data.results && data.results.length > 0) {
        const parsed = parseGeocodeResult(data.results[0], data.address_descriptor);
        return res.json(parsed);
      }
    }

    const nom = await geocodeViaNominatim(address, cityHint, provinceHint).catch(() => null);
    if (nom) {
      return res.json(nom);
    }

    // Fallback to known Philippine city/province/landmark hub coordinates
    const fallback = resolveFallbackLocationPoint({
      shippingAddress: address,
      city: cityHint || address,
      province: provinceHint || address,
      postalCode: postalHint,
    });
    return res.json({
      formattedAddress: `${fallback.label}, Philippines`,
      streetAddress: address,
      city: cityHint || fallback.label,
      province: provinceHint || '',
      postalCode: postalHint || '',
      lat: fallback.lat,
      lng: fallback.lng,
      landmark: fallback.landmark,
      isApproximate: fallback.isEstimated,
    });
  } catch {
    const fallback = resolveFallbackLocationPoint({
      shippingAddress: address,
      city: cityHint || address,
      province: provinceHint || address,
      postalCode: postalHint,
    });
    return res.json({
      formattedAddress: `${fallback.label}, Philippines`,
      streetAddress: address,
      city: cityHint || fallback.label,
      province: provinceHint || '',
      postalCode: postalHint || '',
      lat: fallback.lat,
      lng: fallback.lng,
      landmark: fallback.landmark,
      isApproximate: true,
    });
  }
});

// Lightweight server cache for driving routes (avoids repeated external OSRM requests on live polls)
const routeCache = new Map<
  string,
  {
    expiresAt: number;
    payload: {
      distanceMeters: number;
      durationMillis: number;
      pathPoints: { lat: number; lng: number }[];
      provider: 'osrm' | 'interpolated';
    };
  }
>();

function buildSmoothRoadFallbackRoute(
  originLat: number,
  originLng: number,
  destLat: number,
  destLng: number
) {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(destLat - originLat);
  const dLng = toRad(destLng - originLng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(originLat)) * Math.cos(toRad(destLat)) * Math.sin(dLng / 2) ** 2;
  const straightKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const roadMeters = Math.max(80, Math.round(straightKm * 1.22 * 1000));
  const durationMillis = Math.max(120_000, Math.round((roadMeters / 1000 / 26) * 3_600_000));

  const steps = Math.min(28, Math.max(10, Math.round(straightKm * 3)));
  const dx = destLng - originLng;
  const dy = destLat - originLat;
  const curveOffset = Math.min(0.008, Math.hypot(dx, dy) * 0.12);
  const pathPoints: { lat: number; lng: number }[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const bell = Math.sin(Math.PI * t);
    pathPoints.push({
      lat: Number((originLat + dy * t + (dx >= 0 ? 1 : -1) * curveOffset * bell).toFixed(6)),
      lng: Number((originLng + dx * t - (dy >= 0 ? 1 : -1) * curveOffset * bell).toFixed(6)),
    });
  }

  return {
    distanceMeters: roadMeters,
    durationMillis,
    pathPoints,
    provider: 'interpolated' as const,
  };
}

storeRouter.post('/maps/route', async (req, res) => {
  const origin = parseOptionalCoord(req.body?.originLat, req.body?.originLng);
  const dest = parseOptionalCoord(req.body?.destLat, req.body?.destLng);
  if (!origin || !dest) {
    return res.status(400).json({ error: 'Valid origin and destination coordinates are required.' });
  }

  const cacheKey = `${origin.lat.toFixed(4)},${origin.lng.toFixed(4)}->${dest.lat.toFixed(4)},${dest.lng.toFixed(4)}`;
  const cached = routeCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json(cached.payload);
  }

  try {
    const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${origin.lng},${origin.lat};${dest.lng},${dest.lat}?overview=full&geometries=geojson`;
    const resp = await fetch(osrmUrl, {
      headers: {
        'User-Agent': 'DavaoTechBargainStore/1.0 (https://circuit-enthusiast.local)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(4000),
    });
    if (resp.ok) {
      const data = (await resp.json()) as {
        code?: string;
        routes?: {
          distance?: number;
          duration?: number;
          geometry?: { coordinates?: [number, number][] };
        }[];
      };
      const primary = data.routes?.[0];
      const rawCoords = primary?.geometry?.coordinates || [];
      if (data.code === 'Ok' && primary && rawCoords.length >= 2) {
        const pathPoints = rawCoords.map(([lng, lat]) => ({ lat, lng }));
        const payload = {
          distanceMeters: Math.max(50, Math.round(Number(primary.distance || 0))),
          durationMillis: Math.max(60_000, Math.round(Number(primary.duration || 0) * 1000)),
          pathPoints,
          provider: 'osrm' as const,
        };
        routeCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60_000, payload });
        return res.json(payload);
      }
    }
  } catch {
    // Fall back to curved street route estimate below
  }

  const fallbackPayload = buildSmoothRoadFallbackRoute(origin.lat, origin.lng, dest.lat, dest.lng);
  routeCache.set(cacheKey, { expiresAt: Date.now() + 60_000, payload: fallbackPayload });
  return res.json(fallbackPayload);
});

storeRouter.post('/shipping/quote', (req, res) => {
  const fulfillmentMethod = req.body?.fulfillmentMethod === 'pickup' ? 'pickup' : 'delivery';
  const subtotalCentavos = Math.max(0, Math.round(Number(req.body?.subtotalCentavos) || 0));
  const shippingAddress = sanitizeText(req.body?.shippingAddress, 240);
  const city = sanitizeText(req.body?.city, 80);
  const province = sanitizeText(req.body?.province, 80);
  const postalCode = sanitizeText(req.body?.postalCode, 20);
  const customerCoords = parseOptionalCoord(req.body?.customerLat, req.body?.customerLng);

  const settingsRows = db.prepare('SELECT setting_key, setting_value FROM store_settings').all() as {
    setting_key: string;
    setting_value: string;
  }[];
  const settingsMap: Record<string, string> = {};
  for (const s of settingsRows) settingsMap[s.setting_key] = s.setting_value;

  const quote = calculateShippingQuote({
    fulfillmentMethod,
    subtotalCentavos,
    shippingAddress,
    city,
    province,
    postalCode,
    customerLat: customerCoords?.lat ?? null,
    customerLng: customerCoords?.lng ?? null,
    config: {
      mode: settingsMap.shipping_mode || 'free',
      baseFeeCentavos: Number(settingsMap.shipping_base_fee_centavos ?? '0'),
      flatFeeCentavos: Number(settingsMap.shipping_flat_fee_centavos ?? '0'),
      freeThresholdCentavos: Number(settingsMap.free_shipping_threshold_centavos ?? '0'),
    },
  });
  res.json(quote);
});

// Checkout -> creates order (Pick Up or Delivery) + PayMongo Checkout Session
storeRouter.post('/checkout', async (req: AuthedRequest, res) => {
  const authUser = optionalAuth(req);
  const fulfillmentMethod = req.body?.fulfillmentMethod === 'pickup' ? 'pickup' : 'delivery';
  const customerName = sanitizeText(req.body?.customerName, 120);
  const customerEmail = sanitizeText(req.body?.customerEmail, 160).toLowerCase();
  const customerPhone = sanitizeText(req.body?.customerPhone, 40);
  const shippingAddress =
    fulfillmentMethod === 'pickup'
      ? 'STORE PICK UP — DAVAO TECH BARGAIN'
      : sanitizeText(req.body?.shippingAddress, 240);
  const city =
    fulfillmentMethod === 'pickup' ? 'Davao City' : sanitizeText(req.body?.city, 80);
  const province =
    fulfillmentMethod === 'pickup' ? 'Davao del Sur' : sanitizeText(req.body?.province, 80);
  const postalCode =
    fulfillmentMethod === 'pickup' ? '8000' : sanitizeText(req.body?.postalCode, 20);
  const orderNotes = sanitizeText(req.body?.orderNotes, 500);
  const couponCode = sanitizeText(req.body?.couponCode, 40).toUpperCase();
  const paymentMethod = (req.body?.paymentMethod || 'GCash') as PaymentMethod;
  const paymentReference = sanitizeText(req.body?.paymentReference, 120);
  const customerCoords =
    fulfillmentMethod === 'delivery'
      ? parseOptionalCoord(req.body?.customerLat, req.body?.customerLng)
      : null;
  const itemsInput = Array.isArray(req.body?.items) ? req.body.items : [];

  const validMethods: PaymentMethod[] = [
    'GCash',
    'BPI',
    'Cash on Delivery',
    'Cash Payment',
    'Maya',
    'Credit Card',
    'Debit Card',
    'QR Ph',
  ];
  if (!validMethods.includes(paymentMethod)) {
    return res.status(400).json({ error: 'Unsupported payment method.' });
  }
  if (paymentMethod === 'Cash on Delivery' && fulfillmentMethod === 'pickup') {
    return res.status(400).json({
      error: 'Cash on Delivery is only for Door-to-Door Delivery. Please choose Cash Payment for Store Pick Up.',
    });
  }
  if (!customerName || !customerEmail.includes('@') || !customerPhone) {
    return res.status(400).json({ error: 'Full name, valid email/Gmail, and contact number are required.' });
  }
  if (fulfillmentMethod === 'delivery' && (!shippingAddress || !city || !province || !postalCode)) {
    return res.status(400).json({ error: 'Please complete all delivery address fields (street, city, province, postal code).' });
  }
  if (itemsInput.length === 0) {
    return res.status(400).json({ error: 'Your cart is empty.' });
  }

  const settingsRows = db.prepare('SELECT setting_key, setting_value FROM store_settings').all() as {
    setting_key: string;
    setting_value: string;
  }[];
  const settingsMap: Record<string, string> = {};
  for (const s of settingsRows) settingsMap[s.setting_key] = s.setting_value;

  if (paymentMethod === 'GCash' && settingsMap.gcash_enabled === '0') {
    return res.status(400).json({ error: 'GCash payment method is currently disabled.' });
  }
  if (paymentMethod === 'BPI' && settingsMap.bpi_enabled === '0') {
    return res.status(400).json({ error: 'BPI payment method is currently disabled.' });
  }
  if (paymentMethod === 'Cash on Delivery' && settingsMap.cod_enabled === '0') {
    return res.status(400).json({ error: 'Cash on Delivery is currently disabled.' });
  }
  if (paymentMethod === 'Cash Payment' && settingsMap.cash_payment_enabled === '0') {
    return res.status(400).json({ error: 'Cash Payment is currently disabled.' });
  }

  const usePayMongoForGcash =
    paymentMethod === 'GCash' && settingsMap.gcash_mode === 'paymongo' && isPayMongoConfigured();
  const isPayMongoMethod =
    ['Maya', 'Credit Card', 'Debit Card', 'QR Ph'].includes(paymentMethod) || usePayMongoForGcash;
  const isCashMethod = paymentMethod === 'Cash on Delivery' || paymentMethod === 'Cash Payment';

  const shippingConfig = {
    mode: settingsMap.shipping_mode || 'free',
    baseFeeCentavos: Number(settingsMap.shipping_base_fee_centavos ?? '0'),
    flatFeeCentavos: Number(settingsMap.shipping_flat_fee_centavos ?? '0'),
    freeThresholdCentavos: Number(settingsMap.free_shipping_threshold_centavos ?? '0'),
  };

  let preparedOrder: {
    orderId: number;
    orderNumber: string;
    totalCentavos: number;
    lineItems: { name: string; amountCentavos: number; quantity: number }[];
  };

  try {
    preparedOrder = db.transaction(() => {
      let subtotalCentavos = 0;
      const lineItems: {
        productId: number;
        variantId: number | null;
        name: string;
        sku: string;
        unitPriceCentavos: number;
        quantity: number;
        lineTotalCentavos: number;
      }[] = [];

      for (const rawItem of itemsInput) {
        const pid = Number(rawItem?.productId);
        const skuHint = sanitizeText(rawItem?.sku, 64).toUpperCase();
        const vid = rawItem?.variantId ? Number(rawItem.variantId) : null;
        const qty = Math.max(1, Math.floor(Number(rawItem?.quantity) || 1));

        let prod = (
          Number.isInteger(pid) && pid > 0
            ? db
                .prepare(
                  `SELECT p.id, p.name, p.sku, p.price_centavos, p.sale_price_centavos, p.status, i.stock_qty
                   FROM products p JOIN inventory i ON i.product_id = p.id WHERE p.id = ?`
                )
                .get(pid)
            : undefined
        ) as
          | {
              id: number;
              name: string;
              sku: string;
              price_centavos: number;
              sale_price_centavos: number | null;
              status: string;
              stock_qty: number;
            }
          | undefined;

        if (!prod && skuHint) {
          prod = db
            .prepare(
              `SELECT p.id, p.name, p.sku, p.price_centavos, p.sale_price_centavos, p.status, i.stock_qty
               FROM products p JOIN inventory i ON i.product_id = p.id WHERE UPPER(p.sku) = UPPER(?) LIMIT 1`
            )
            .get(skuHint) as typeof prod;
        }

        if (!prod || prod.status !== 'Active') {
          throw new Error(`Product ID ${pid} is unavailable.`);
        }
        if (prod.stock_qty < qty) {
          throw new Error(`Insufficient stock for ${prod.name}. Only ${prod.stock_qty} available.`);
        }

        let unitPrice = prod.sale_price_centavos ?? prod.price_centavos;
        let fullSku = prod.sku;
        let fullName = prod.name;

        if (vid) {
          const variant = db
            .prepare('SELECT id, variant_name, sku_suffix, price_delta_centavos FROM product_variants WHERE id = ? AND product_id = ?')
            .get(vid, pid) as
            | { id: number; variant_name: string; sku_suffix: string; price_delta_centavos: number }
            | undefined;
          if (variant) {
            unitPrice += variant.price_delta_centavos;
            fullSku = `${prod.sku}-${variant.sku_suffix}`;
            fullName = `${prod.name} (${variant.variant_name})`;
          }
        }

        const lineTotal = unitPrice * qty;
        subtotalCentavos += lineTotal;
        lineItems.push({
          productId: prod.id,
          variantId: vid,
          name: fullName,
          sku: fullSku,
          unitPriceCentavos: unitPrice,
          quantity: qty,
          lineTotalCentavos: lineTotal,
        });
      }

      let discountCentavos = 0;
      let appliedCoupon: string | null = null;
      if (couponCode) {
        const coupon = db
          .prepare('SELECT * FROM coupons WHERE code = ? AND is_active = 1')
          .get(couponCode) as
          | {
              id: number;
              code: string;
              discount_type: 'percentage' | 'fixed';
              discount_value: number;
              min_order_centavos: number;
              max_uses: number;
              used_count: number;
              expires_at: string;
            }
          | undefined;

        if (
          coupon &&
          new Date(coupon.expires_at).getTime() >= Date.now() &&
          coupon.used_count < coupon.max_uses &&
          subtotalCentavos >= coupon.min_order_centavos
        ) {
          discountCentavos =
            coupon.discount_type === 'percentage'
              ? Math.round((subtotalCentavos * coupon.discount_value) / 100)
              : Math.min(subtotalCentavos, coupon.discount_value);
          appliedCoupon = coupon.code;
          db.prepare('UPDATE coupons SET used_count = used_count + 1 WHERE id = ?').run(coupon.id);
        }
      }

      const afterDiscount = Math.max(0, subtotalCentavos - discountCentavos);
      const shippingQuote = calculateShippingQuote({
        fulfillmentMethod,
        subtotalCentavos: afterDiscount,
        shippingAddress,
        city,
        province,
        postalCode,
        customerLat: customerCoords?.lat ?? null,
        customerLng: customerCoords?.lng ?? null,
        config: shippingConfig,
      });
      const shippingFeeCentavos = shippingQuote.shippingFeeCentavos;
      // VAT-inclusive pricing model standard in PH retail; display VAT breakdown or 0 add-on
      const totalCentavos = afterDiscount + shippingFeeCentavos;

      const orderNumber = `DTB-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const isSim = isPayMongoMethod && !isPayMongoConfigured() ? 1 : 0;
      const initialOrderStatus = isCashMethod ? 'Processing' : 'Pending Payment';

      const orderInfo = db
        .prepare(
          `INSERT INTO orders (
             order_number, user_id, customer_name, customer_email, customer_phone,
             shipping_address, city, province, postal_code, order_notes,
             subtotal_centavos, discount_centavos, shipping_fee_centavos, tax_centavos, total_centavos,
             coupon_code, payment_status, order_status, is_simulated
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'Pending', ?, ?)`
        )
        .run(
          orderNumber,
          authUser?.id ?? null,
          customerName,
          customerEmail,
          customerPhone,
          shippingAddress,
          city,
          province,
          postalCode,
          orderNotes,
          subtotalCentavos,
          discountCentavos,
          shippingFeeCentavos,
          totalCentavos,
          appliedCoupon,
          initialOrderStatus,
          isSim
        );

      const orderId = Number(orderInfo.lastInsertRowid);
      const insItem = db.prepare(
        `INSERT INTO order_items (order_id, product_id, variant_id, product_name, sku, unit_price_centavos, quantity, line_total_centavos)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const li of lineItems) {
        insItem.run(orderId, li.productId, li.variantId, li.name, li.sku, li.unitPriceCentavos, li.quantity, li.lineTotalCentavos);
      }

      {
        const now = new Date().toISOString();
        for (const li of lineItems) {
          const inv = db
            .prepare('SELECT stock_qty, low_stock_threshold FROM inventory WHERE product_id = ?')
            .get(li.productId) as { stock_qty: number; low_stock_threshold: number };
          const nextStock = Math.max(0, inv.stock_qty - li.quantity);
          db.prepare('UPDATE inventory SET stock_qty = ?, updated_at = ? WHERE product_id = ?').run(
            nextStock,
            now,
            li.productId
          );
          if (nextStock === 0) {
            db.prepare("UPDATE products SET status = 'Out of Stock', updated_at = ? WHERE id = ?").run(
              now,
              li.productId
            );
          }
          db.prepare(
            `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, reference_order_id)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).run(
            li.productId,
            inv.stock_qty,
            nextStock,
            -li.quantity,
            `Order Placed (${paymentMethod} - ${orderNumber})`,
            orderId
          );
        }
      }

      db.prepare(
        `INSERT INTO shipping (
           order_id, carrier, shipping_method, estimated_delivery, customer_lat, customer_lng
         ) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        orderId,
        fulfillmentMethod === 'pickup' ? 'Store Counter' : shippingQuote.courierName,
        fulfillmentMethod === 'pickup'
          ? 'Store Pick Up'
          : shippingConfig.mode === 'free'
          ? 'Door-to-Door Delivery'
          : `Door-to-Door (${shippingQuote.zoneLabel})`,
        fulfillmentMethod === 'pickup'
          ? shippingQuote.etaText
          : shippingConfig.mode === 'free'
          ? shippingQuote.etaText
          : `${shippingQuote.etaText} (~${shippingQuote.distanceKm} km from Davao Hub)`,
        customerCoords?.lat ?? null,
        customerCoords?.lng ?? null
      );

      if (authUser?.id) {
        db.prepare(
          `INSERT INTO notifications (user_id, target_audience, title, message, type, link_url)
           VALUES (?, 'customer', 'Order Created', ?, 'info', ?)`
        ).run(
          authUser.id,
          isCashMethod
            ? `Order ${orderNumber} confirmed via ${paymentMethod}.`
            : `Order ${orderNumber} created. Payment via ${paymentMethod}.`,
          `/track/${orderNumber}`
        );
      }

      db.prepare(
        `INSERT INTO notifications (target_audience, title, message, type, link_url)
         VALUES ('admin', 'New Order Placed', ?, 'info', '/admin?tab=orders')`
      ).run(
        `Order ${orderNumber} by ${customerName} (${paymentMethod} · ₱${(totalCentavos / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })}).`
      );

      const paymongoItems = lineItems.map((l) => ({
        name: l.name,
        amountCentavos: l.unitPriceCentavos,
        quantity: l.quantity,
      }));
      if (shippingFeeCentavos > 0) {
        paymongoItems.push({
          name: `Shipping (${shippingQuote.zoneLabel} · ~${shippingQuote.distanceKm} km)`,
          amountCentavos: shippingFeeCentavos,
          quantity: 1,
        });
      }

      return {
        orderId,
        orderNumber,
        totalCentavos,
        lineItems: paymongoItems,
      };
    })();
  } catch (err: unknown) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Checkout validation failed.' });
  }

  if (!isPayMongoMethod) {
    const txnRef = `TXN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const providerLabel = isCashMethod ? paymentMethod : 'Store Direct QR';
    const metaPayload = isCashMethod
      ? { mode: 'cash', fulfillmentMethod }
      : {
          mode: 'direct_qr',
          paymentReference: paymentReference || '',
          accountName:
            paymentMethod === 'GCash'
              ? settingsMap.gcash_account_name || ''
              : settingsMap.bpi_account_name || '',
          accountNumber:
            paymentMethod === 'GCash'
              ? settingsMap.gcash_account_number || ''
              : settingsMap.bpi_account_number || '',
        };

    db.prepare(
      `INSERT INTO payments (
         order_id, transaction_ref, provider, checkout_session_id,
         payment_method, amount_centavos, currency, status, is_simulated, raw_metadata_json
       ) VALUES (?, ?, ?, NULL, ?, ?, 'PHP', 'Pending', 0, ?)`
    ).run(
      preparedOrder.orderId,
      txnRef,
      providerLabel,
      paymentMethod,
      preparedOrder.totalCentavos,
      JSON.stringify(metaPayload)
    );
    checkpointDatabase();

    void sendPushNotification({
      audience: ['admin', 'staff'],
      title: 'New Order Placed',
      body: `Order ${preparedOrder.orderNumber} (${paymentMethod}) by ${customerName} — ₱${(preparedOrder.totalCentavos / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })}.`,
      url: '/admin?tab=orders',
      tag: `dtb-new-order-${preparedOrder.orderNumber}`,
    });

    emitLiveSync(['orders', 'payments', 'inventory', 'products'], { source: 'store' });

    return res.status(201).json({
      orderNumber: preparedOrder.orderNumber,
      transactionRef: txnRef,
      checkoutSessionId: '',
      checkoutUrl: `/order-confirmation/${encodeURIComponent(preparedOrder.orderNumber)}`,
      isSimulated: false,
      directPayment: true,
      paymentMethod,
    });
  }

  try {
    const appBaseUrl =
      process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
    const session = await createPayMongoCheckoutSession({
      orderNumber: preparedOrder.orderNumber,
      customerName,
      customerEmail,
      customerPhone,
      paymentMethod,
      lineItems: preparedOrder.lineItems,
      totalCentavos: preparedOrder.totalCentavos,
      appBaseUrl,
    });

    const txnRef = `TXN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    db.prepare(
      `INSERT INTO payments (
         order_id, transaction_ref, provider, checkout_session_id,
         payment_method, amount_centavos, currency, status, is_simulated
       ) VALUES (?, ?, 'PayMongo', ?, ?, ?, 'PHP', 'Pending', ?)`
    ).run(
      preparedOrder.orderId,
      txnRef,
      session.checkoutSessionId,
      paymentMethod,
      preparedOrder.totalCentavos,
      session.isSimulated ? 1 : 0
    );
    checkpointDatabase();

    void sendPushNotification({
      audience: ['admin', 'staff'],
      title: 'New Order Placed',
      body: `Order ${preparedOrder.orderNumber} by ${customerName} (₱${(preparedOrder.totalCentavos / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })}).`,
      url: '/admin?tab=orders',
      tag: `dtb-new-order-${preparedOrder.orderNumber}`,
    });

    emitLiveSync(['orders', 'payments', 'inventory', 'products'], { source: 'store' });

    res.status(201).json({
      orderNumber: preparedOrder.orderNumber,
      transactionRef: txnRef,
      checkoutSessionId: session.checkoutSessionId,
      checkoutUrl: session.checkoutUrl,
      isSimulated: session.isSimulated,
    });
  } catch (err: unknown) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Unable to initialize PayMongo checkout session.',
      orderNumber: preparedOrder.orderNumber,
    });
  }
});

// PayMongo Official Webhook Endpoint (receives verified HMAC-signed JSON events)
storeRouter.post('/payments/paymongo/webhook', (req, res) => {
  const rawBody =
    (req as unknown as { rawBody?: string }).rawBody || JSON.stringify(req.body);
  const sigHeader = req.header('paymongo-signature');
  const webhookSecret = process.env.PAYMONGO_WEBHOOK_SECRET?.trim() || getSandboxWebhookSecret();

  const signatureValid = verifyPayMongoWebhookSignature(rawBody, sigHeader, webhookSecret);
  if (!signatureValid) {
    return res.status(401).json({ error: 'Invalid PayMongo webhook signature.' });
  }

  const eventData = req.body?.data;
  const eventId = String(eventData?.id || '');
  const eventType = String(eventData?.attributes?.type || '');
  const resource = eventData?.attributes?.data;
  const sessionId = String(resource?.id || '');
  const orderNumber = String(resource?.attributes?.reference_number || '');
  const reportedAmount =
    typeof resource?.attributes?.amount === 'number'
      ? resource.attributes.amount
      : resource?.attributes?.payment_intent?.attributes?.amount;
  const paymentIntentId = resource?.attributes?.payment_intent?.id;

  if (!eventId || !eventType) {
    return res.status(400).json({ error: 'Malformed webhook payload.' });
  }

  // Persist raw webhook event idempotently
  db.prepare(
    `INSERT OR IGNORE INTO payment_webhook_events (event_id, event_type, signature_valid, payload_json, processed)
     VALUES (?, ?, 1, ?, 0)`
  ).run(eventId, eventType, rawBody);

  let outcome: 'paid' | 'failed' | 'cancelled' | null = null;
  if (eventType === 'checkout_session.payment.paid' || eventType === 'payment.paid') {
    outcome = 'paid';
  } else if (eventType === 'payment.failed') {
    outcome = 'failed';
  } else if (eventType === 'checkout_session.cancelled' || eventType === 'checkout_session.expired') {
    outcome = 'cancelled';
  }

  if (!outcome) {
    db.prepare('UPDATE payment_webhook_events SET processed = 1, processed_at = datetime(\'now\') WHERE event_id = ?').run(
      eventId
    );
    return res.json({ received: true, ignored: true });
  }

  try {
    const result = applyVerifiedPaymentOutcome({
      checkoutSessionId: sessionId || undefined,
      orderNumber: orderNumber || undefined,
      outcome,
      reportedAmountCentavos: typeof reportedAmount === 'number' ? reportedAmount : undefined,
      paymentIntentId,
      eventId,
      rawMetadata: eventData,
    });
    emitLiveSync(['payments', 'orders', 'inventory', 'products'], { source: 'store' });
    res.json(result);
  } catch (err: unknown) {
    res.status(422).json({ error: err instanceof Error ? err.message : 'Webhook processing failed.' });
  }
});

// Sandbox Checkout Session Details (only for cs_sim_* sessions when live PayMongo key is not active)
storeRouter.get('/payments/sandbox/:sessionId', (req, res) => {
  const sessionId = sanitizeText(req.params.sessionId, 120);
  const row = db
    .prepare(
      `SELECT p.checkout_session_id, p.transaction_ref, p.payment_method, p.amount_centavos, p.status, p.is_simulated,
              o.order_number, o.customer_name, o.customer_email,
              o.subtotal_centavos, o.discount_centavos, o.shipping_fee_centavos,
              s.shipping_method
       FROM payments p
       JOIN orders o ON o.id = p.order_id
       LEFT JOIN shipping s ON s.order_id = o.id
       WHERE p.checkout_session_id = ?`
    )
    .get(sessionId);

  if (!row) return res.status(404).json({ error: 'Checkout session not found.' });
  res.json(row);
});

// Sandbox Checkout Action -> emits an authentic signed webhook payload through verification
storeRouter.post('/payments/sandbox/:sessionId/complete', (req, res) => {
  const sessionId = sanitizeText(req.params.sessionId, 120);
  const outcome = req.body?.outcome as 'paid' | 'failed' | 'cancelled';
  if (!['paid', 'failed', 'cancelled'].includes(outcome)) {
    return res.status(400).json({ error: 'Invalid payment simulation outcome.' });
  }

  const row = db
    .prepare(
      `SELECT p.checkout_session_id, p.amount_centavos, p.is_simulated, o.order_number
       FROM payments p JOIN orders o ON o.id = p.order_id
       WHERE p.checkout_session_id = ?`
    )
    .get(sessionId) as
    | { checkout_session_id: string; amount_centavos: number; is_simulated: number; order_number: string }
    | undefined;

  if (!row || !row.checkout_session_id.startsWith('cs_sim_')) {
    return res.status(403).json({ error: 'Sandbox action permitted only on simulated sessions.' });
  }

  const { rawBody, signature } = buildSignedSandboxWebhookPayload({
    checkoutSessionId: row.checkout_session_id,
    orderNumber: row.order_number,
    amountCentavos: row.amount_centavos,
    outcome,
  });

  // Verify signature using the exact same webhook verification function
  const sigValid = verifyPayMongoWebhookSignature(rawBody, signature, getSandboxWebhookSecret());
  if (!sigValid) {
    return res.status(500).json({ error: 'Sandbox signature verification failed.' });
  }

  const parsed = JSON.parse(rawBody);
  const eventId = parsed.data.id;
  const eventType = parsed.data.attributes.type;

  db.prepare(
    `INSERT OR IGNORE INTO payment_webhook_events (event_id, event_type, signature_valid, payload_json, processed)
     VALUES (?, ?, 1, ?, 0)`
  ).run(eventId, eventType, rawBody);

  try {
    const result = applyVerifiedPaymentOutcome({
      checkoutSessionId: row.checkout_session_id,
      orderNumber: row.order_number,
      outcome,
      reportedAmountCentavos: row.amount_centavos,
      paymentIntentId: parsed.data.attributes.data.attributes.payment_intent.id,
      eventId,
      rawMetadata: parsed.data,
    });
    emitLiveSync(['payments', 'orders', 'inventory', 'products'], { source: 'store' });
    res.json({ ...result, orderNumber: row.order_number });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to process sandbox payment.' });
  }
});

// Trusted backend status check when customer returns from PayMongo hosted page
storeRouter.post('/payments/verify-order/:orderNumber', async (req, res) => {
  const orderNumber = sanitizeText(req.params.orderNumber, 60);
  const softMode = req.query.soft === '1';
  const payment = db
    .prepare(
      `SELECT p.*, o.order_number, o.total_centavos
       FROM payments p JOIN orders o ON o.id = p.order_id
       WHERE o.order_number = ? ORDER BY p.id DESC LIMIT 1`
    )
    .get(orderNumber) as
    | { id: number; checkout_session_id: string | null; status: string; total_centavos: number }
    | undefined;

  if (!payment) {
    if (softMode) {
      return res.json({ found: false, payment_status: null, order_status: null });
    }
    return res.status(404).json({ error: 'Order payment not found.' });
  }
  if (!payment.checkout_session_id) {
    const currentOrder = db
      .prepare('SELECT payment_status, order_status FROM orders WHERE order_number = ?')
      .get(orderNumber);
    return res.json(currentOrder || { status: payment.status });
  }

  try {
    const check = await verifyCheckoutSessionWithProvider(payment.checkout_session_id);
    if (check.providerStatus === 'paid' && payment.status !== 'Paid') {
      applyVerifiedPaymentOutcome({
        checkoutSessionId: payment.checkout_session_id,
        orderNumber,
        outcome: 'paid',
        reportedAmountCentavos: check.amountCentavos,
        paymentIntentId: check.paymentIntentId,
      });
    } else if (check.providerStatus === 'failed' && payment.status === 'Pending') {
      applyVerifiedPaymentOutcome({
        checkoutSessionId: payment.checkout_session_id,
        orderNumber,
        outcome: 'failed',
      });
    }
    const updated = db
      .prepare('SELECT payment_status, order_status FROM orders WHERE order_number = ?')
      .get(orderNumber);
    emitLiveSync(['payments', 'orders', 'inventory', 'products'], { source: 'store' });
    res.json(updated);
  } catch (err: unknown) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Verification error.' });
  }
});

function hydrateTrackingRecord(order: Record<string, unknown>) {
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(Number(order.id));
  const payment = db
    .prepare(
      'SELECT transaction_ref, provider, payment_method, amount_centavos, status, is_simulated, raw_metadata_json, verified_at, created_at FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1'
    )
    .get(Number(order.id));

  const fallbackCustomerLocation = resolveFallbackLocationPoint({
    shippingAddress: String(order.shipping_address || ''),
    city: String(order.city || ''),
    province: String(order.province || ''),
    postalCode: String(order.postal_code || ''),
  });

  const landmarkLabel = detectAddressLandmark({
    shippingAddress: String(order.shipping_address || ''),
    city: String(order.city || ''),
    province: String(order.province || ''),
    postalCode: String(order.postal_code || ''),
    lat: order.customer_lat !== null && order.customer_lat !== undefined ? Number(order.customer_lat) : null,
    lng: order.customer_lng !== null && order.customer_lng !== undefined ? Number(order.customer_lng) : null,
  });

  return {
    found: true,
    order: {
      ...order,
      landmark_label: landmarkLabel,
    },
    items,
    payment,
    storeOrigin: STORE_ORIGIN,
    fallbackCustomerLocation,
  };
}

// Order Tracking (public by exact order number or authenticated customer)
storeRouter.get('/orders/track/:orderNumber', (req: AuthedRequest, res) => {
  const orderNumber = sanitizeText(req.params.orderNumber, 60).toUpperCase();
  const softMode = req.query.soft === '1';
  const order = db
    .prepare(
      `SELECT o.*, s.carrier, s.tracking_number, s.shipping_method, s.estimated_delivery, s.shipped_at, s.delivered_at,
              s.customer_lat, s.customer_lng, s.rider_lat, s.rider_lng, s.rider_heading,
              s.rider_name, s.rider_phone, s.rider_status, s.rider_updated_at
       FROM orders o
       LEFT JOIN shipping s ON s.order_id = o.id
       WHERE UPPER(o.order_number) = ?`
    )
    .get(orderNumber) as Record<string, unknown> | undefined;

  if (!order) {
    if (softMode) {
      return res.json({ found: false, order: null, items: [], payment: null });
    }
    return res.status(404).json({ error: 'Order not found. Check your order reference number.' });
  }

  res.json(hydrateTrackingRecord(order));
});

// Auto Order Tracking (loads authenticated customer orders and/or recent browser order refs automatically)
storeRouter.post('/orders/track-auto', (req: AuthedRequest, res) => {
  const authUser = optionalAuth(req);
  const rawRecent = Array.isArray(req.body?.recentOrderNumbers) ? req.body.recentOrderNumbers : [];
  const recentOrderNumbers = Array.from(
    new Set(
      rawRecent
        .map((v: unknown) => sanitizeText(String(v || ''), 60).toUpperCase())
        .filter((v: string) => /^[A-Z0-9-]{4,40}$/.test(v))
    )
  ).slice(0, 12) as string[];

  const baseSelect = `
    SELECT o.*, s.carrier, s.tracking_number, s.shipping_method, s.estimated_delivery, s.shipped_at, s.delivered_at,
           s.customer_lat, s.customer_lng, s.rider_lat, s.rider_lng, s.rider_heading,
           s.rider_name, s.rider_phone, s.rider_status, s.rider_updated_at
    FROM orders o
    LEFT JOIN shipping s ON s.order_id = o.id
  `;

  let orderRows: Record<string, unknown>[] = [];

  if (authUser && recentOrderNumbers.length > 0) {
    const placeholders = recentOrderNumbers.map(() => '?').join(',');
    orderRows = db
      .prepare(
        `${baseSelect}
         WHERE o.user_id = ? OR UPPER(o.order_number) IN (${placeholders})
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT 25`
      )
      .all(authUser.id, ...recentOrderNumbers) as Record<string, unknown>[];
  } else if (authUser) {
    orderRows = db
      .prepare(
        `${baseSelect}
         WHERE o.user_id = ?
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT 25`
      )
      .all(authUser.id) as Record<string, unknown>[];
  } else if (recentOrderNumbers.length > 0) {
    const placeholders = recentOrderNumbers.map(() => '?').join(',');
    orderRows = db
      .prepare(
        `${baseSelect}
         WHERE UPPER(o.order_number) IN (${placeholders})
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT 12`
      )
      .all(...recentOrderNumbers) as Record<string, unknown>[];
  }

  // Prefer the newest active delivery/transit order, or fall back to newest order overall
  const activePriorityOrder =
    orderRows.find((o) => {
      const st = String(o.order_status || '');
      return st !== 'Delivered' && st !== 'Cancelled' && st !== 'Refunded';
    }) || orderRows[0];

  res.json({
    orders: orderRows.map((o) => ({
      id: o.id,
      order_number: o.order_number,
      order_status: o.order_status,
      payment_status: o.payment_status,
      shipping_method: o.shipping_method || 'Door-to-Door Delivery',
      total_centavos: o.total_centavos,
      created_at: o.created_at,
      rider_status: o.rider_status || null,
    })),
    activeTracking: activePriorityOrder ? hydrateTrackingRecord(activePriorityOrder) : null,
    storeOrigin: STORE_ORIGIN,
  });
});

// Customer Support / Product / Order Inquiry
storeRouter.post('/inquiries', (req: AuthedRequest, res) => {
  const authUser = optionalAuth(req);
  const name = sanitizeText(req.body?.name, 120) || authUser?.fullName || '';
  const email = sanitizeText(req.body?.email, 160).toLowerCase() || authUser?.email || '';
  const inquiryType = sanitizeText(req.body?.inquiryType, 40) || 'General';
  const referenceCode = sanitizeText(req.body?.referenceCode, 80);
  const subject = sanitizeText(req.body?.subject, 160);
  const message = sanitizeText(req.body?.message, 2000);

  if (!name || !email.includes('@') || !subject || !message) {
    return res.status(400).json({ error: 'Name, valid email, subject, and message are required.' });
  }

  db.transaction(() => {
    db.prepare(
      `INSERT INTO support_inquiries (user_id, name, email, inquiry_type, reference_code, subject, message)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(authUser?.id ?? null, name, email, inquiryType, referenceCode, subject, message);

    db.prepare(
      `INSERT INTO notifications (target_audience, title, message, type, link_url)
       VALUES ('admin', 'New Customer Inquiry', ?, 'info', '/admin?tab=settings')`
    ).run(`${inquiryType} inquiry from ${name}: ${subject}`);
  })();

  void sendPushNotification({
    audience: ['admin', 'staff'],
    title: 'New Customer Inquiry',
    body: `${inquiryType} inquiry from ${name}: ${subject}`,
    url: '/admin?tab=settings',
    tag: 'dtb-inquiry',
  });

  emitLiveSync(['inquiries'], { source: 'store' });
  res.status(201).json({ message: 'Inquiry submitted. Our support team will reply via email.' });
});

// Authenticated Customer Account Endpoints
storeRouter.get('/customer/orders', requireAuth, (req: AuthedRequest, res) => {
  const orders = db
    .prepare(
      `SELECT o.*, s.carrier, s.tracking_number,
              p.payment_method, p.transaction_ref, p.checkout_session_id
       FROM orders o
       LEFT JOIN shipping s ON s.order_id = o.id
       LEFT JOIN payments p ON p.order_id = o.id
       WHERE o.user_id = ?
       ORDER BY o.created_at DESC`
    )
    .all(req.authUser!.id);
  res.json(orders);
});

storeRouter.get('/customer/payments', requireAuth, (req: AuthedRequest, res) => {
  const payments = db
    .prepare(
      `SELECT p.*, o.order_number
       FROM payments p
       JOIN orders o ON o.id = p.order_id
       WHERE o.user_id = ?
       ORDER BY p.created_at DESC`
    )
    .all(req.authUser!.id);
  res.json(payments);
});

storeRouter.get('/customer/addresses', requireAuth, (req: AuthedRequest, res) => {
  const rows = db
    .prepare('SELECT * FROM addresses WHERE user_id = ? ORDER BY is_default DESC, id DESC')
    .all(req.authUser!.id);
  res.json(rows);
});

storeRouter.post('/customer/addresses', requireAuth, (req: AuthedRequest, res) => {
  const label = sanitizeText(req.body?.label, 40) || 'Home';
  const recipientName = sanitizeText(req.body?.recipientName, 120);
  const phone = sanitizeText(req.body?.phone, 40);
  const streetAddress = sanitizeText(req.body?.streetAddress, 240);
  const city = sanitizeText(req.body?.city, 80);
  const province = sanitizeText(req.body?.province, 80);
  const postalCode = sanitizeText(req.body?.postalCode, 20);
  const isDefault = req.body?.isDefault ? 1 : 0;

  if (!recipientName || !phone || !streetAddress || !city || !province || !postalCode) {
    return res.status(400).json({ error: 'All address fields are required.' });
  }

  db.transaction(() => {
    if (isDefault) {
      db.prepare('UPDATE addresses SET is_default = 0 WHERE user_id = ?').run(req.authUser!.id);
    }
    db.prepare(
      `INSERT INTO addresses (user_id, label, recipient_name, phone, street_address, city, province, postal_code, is_default)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(req.authUser!.id, label, recipientName, phone, streetAddress, city, province, postalCode, isDefault);
  })();

  res.status(201).json({ message: 'Shipping address saved.' });
});

storeRouter.delete('/customer/addresses/:id', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM addresses WHERE id = ? AND user_id = ?').run(
    Number(req.params.id),
    req.authUser!.id
  );
  res.json({ message: 'Address removed.' });
});

storeRouter.get('/customer/wishlist', requireAuth, (req: AuthedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT p.*, b.name as brand_name, c.name as category_name, c.slug as category_slug, c.parent_group,
              i.stock_qty, i.reserved_qty, i.low_stock_threshold, i.warehouse_location
       FROM wishlists w
       JOIN wishlist_items wi ON wi.wishlist_id = w.id
       JOIN products p ON p.id = wi.product_id
       JOIN brands b ON b.id = p.brand_id
       JOIN categories c ON c.id = p.category_id
       LEFT JOIN inventory i ON i.product_id = p.id
       WHERE w.user_id = ?`
    )
    .all(req.authUser!.id) as Record<string, unknown>[];
  res.json(hydrateProducts(rows));
});

storeRouter.post('/customer/wishlist/:productId', requireAuth, (req: AuthedRequest, res) => {
  const productId = Number(req.params.productId);
  db.prepare('INSERT OR IGNORE INTO wishlists (user_id) VALUES (?)').run(req.authUser!.id);
  const wl = db.prepare('SELECT id FROM wishlists WHERE user_id = ?').get(req.authUser!.id) as { id: number };
  const existing = db
    .prepare('SELECT id FROM wishlist_items WHERE wishlist_id = ? AND product_id = ?')
    .get(wl.id, productId);

  if (existing) {
    db.prepare('DELETE FROM wishlist_items WHERE wishlist_id = ? AND product_id = ?').run(wl.id, productId);
    return res.json({ saved: false });
  } else {
    db.prepare('INSERT INTO wishlist_items (wishlist_id, product_id) VALUES (?, ?)').run(wl.id, productId);
    return res.json({ saved: true });
  }
});

// Custom PC Builds CRUD
storeRouter.get('/customer/pc-builds', requireAuth, (req: AuthedRequest, res) => {
  const builds = db
    .prepare('SELECT * FROM pc_builds WHERE user_id = ? ORDER BY updated_at DESC')
    .all(req.authUser!.id) as { id: number; build_name: string; total_price_centavos: number; estimated_wattage: number; notes: string; updated_at: string }[];

  const hydrated = builds.map((b) => {
    const items = db
      .prepare(
        `SELECT pbi.slot_name, pbi.product_id, p.name as product_name, p.sku, COALESCE(p.sale_price_centavos, p.price_centavos) as price_centavos
         FROM pc_build_items pbi JOIN products p ON p.id = pbi.product_id
         WHERE pbi.pc_build_id = ?`
      )
      .all(b.id);
    return { ...b, items };
  });
  res.json(hydrated);
});

storeRouter.post('/customer/pc-builds', requireAuth, (req: AuthedRequest, res) => {
  const buildName = sanitizeText(req.body?.buildName, 120) || 'Custom PC Configuration';
  const notes = sanitizeText(req.body?.notes, 400);
  const estimatedWattage = Math.max(0, Number(req.body?.estimatedWattage) || 0);
  const slots = req.body?.slots as Record<string, number> | undefined;

  if (!slots || Object.keys(slots).length === 0) {
    return res.status(400).json({ error: 'Select at least one component before saving.' });
  }

  const buildId = db.transaction(() => {
    let totalCentavos = 0;
    const validEntries: [string, number][] = [];
    for (const [slotName, pid] of Object.entries(slots)) {
      if (!pid) continue;
      const p = db
        .prepare('SELECT id, COALESCE(sale_price_centavos, price_centavos) as effective_price FROM products WHERE id = ?')
        .get(Number(pid)) as { id: number; effective_price: number } | undefined;
      if (p) {
        totalCentavos += p.effective_price;
        validEntries.push([sanitizeText(slotName, 40), p.id]);
      }
    }

    const info = db
      .prepare(
        `INSERT INTO pc_builds (user_id, build_name, total_price_centavos, estimated_wattage, notes)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(req.authUser!.id, buildName, totalCentavos, estimatedWattage, notes);
    const bid = Number(info.lastInsertRowid);
    const insItem = db.prepare('INSERT INTO pc_build_items (pc_build_id, slot_name, product_id) VALUES (?, ?, ?)');
    for (const [s, pid] of validEntries) {
      insItem.run(bid, s, pid);
    }
    return bid;
  })();

  res.status(201).json({ id: buildId, message: 'PC build saved to your account.' });
});

storeRouter.delete('/customer/pc-builds/:id', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM pc_builds WHERE id = ? AND user_id = ?').run(
    Number(req.params.id),
    req.authUser!.id
  );
  res.json({ message: 'Saved build deleted.' });
});

// Notifications (customer or admin scoped by authenticated role)
storeRouter.get('/notifications', requireAuth, (req: AuthedRequest, res) => {
  const audience = req.query.audience === 'admin' && req.authUser!.role !== 'Customer' ? 'admin' : 'customer';
  const rows =
    audience === 'admin'
      ? db
          .prepare("SELECT * FROM notifications WHERE target_audience = 'admin' ORDER BY created_at DESC, id DESC LIMIT 40")
          .all()
      : db
          .prepare("SELECT * FROM notifications WHERE target_audience = 'customer' AND user_id = ? ORDER BY created_at DESC, id DESC LIMIT 40")
          .all(req.authUser!.id);
  res.json(rows);
});

storeRouter.post('/notifications/read-all', requireAuth, (req: AuthedRequest, res) => {
  const audience = req.body?.audience === 'admin' && req.authUser!.role !== 'Customer' ? 'admin' : 'customer';
  if (audience === 'admin') {
    db.prepare("UPDATE notifications SET is_read = 1 WHERE target_audience = 'admin'").run();
  } else {
    db.prepare("UPDATE notifications SET is_read = 1 WHERE target_audience = 'customer' AND user_id = ?").run(
      req.authUser!.id
    );
  }
  res.json({ ok: true });
});

storeRouter.post('/notifications/delete', requireAuth, (req: AuthedRequest, res) => {
  const requestedAdmin = req.body?.audience === 'admin';
  if (requestedAdmin && req.authUser!.role === 'Customer') {
    return res.status(403).json({ error: 'Not authorized to delete admin notifications.' });
  }
  const audience = requestedAdmin && req.authUser!.role !== 'Customer' ? 'admin' : 'customer';
  const deleteAll = req.body?.deleteAll === true;
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids = Array.from(
    new Set(
      rawIds
        .map((v: unknown) => Number(v))
        .filter((n: number) => Number.isInteger(n) && n > 0)
    )
  ) as number[];

  let deleted = 0;
  if (deleteAll) {
    const info =
      audience === 'admin'
        ? db.prepare("DELETE FROM notifications WHERE target_audience = 'admin'").run()
        : db
            .prepare("DELETE FROM notifications WHERE target_audience = 'customer' AND user_id = ?")
            .run(req.authUser!.id);
    deleted = info.changes;
  } else if (ids.length > 0) {
    const placeholders = ids.map(() => '?').join(',');
    const info =
      audience === 'admin'
        ? db
            .prepare(`DELETE FROM notifications WHERE target_audience = 'admin' AND id IN (${placeholders})`)
            .run(...ids)
        : db
            .prepare(
              `DELETE FROM notifications WHERE target_audience = 'customer' AND user_id = ? AND id IN (${placeholders})`
            )
            .run(req.authUser!.id, ...ids);
    deleted = info.changes;
  }

  res.json({ ok: true, deleted });
});

storeRouter.delete('/notifications/:id', requireAuth, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid notification ID.' });
  }
  const requestedAdmin = req.query.audience === 'admin';
  if (requestedAdmin && req.authUser!.role === 'Customer') {
    return res.status(403).json({ error: 'Not authorized to delete admin notifications.' });
  }
  const audience = requestedAdmin && req.authUser!.role !== 'Customer' ? 'admin' : 'customer';
  const info =
    audience === 'admin'
      ? db.prepare("DELETE FROM notifications WHERE id = ? AND target_audience = 'admin'").run(id)
      : db
          .prepare("DELETE FROM notifications WHERE id = ? AND target_audience = 'customer' AND user_id = ?")
          .run(id, req.authUser!.id);

  if (info.changes === 0) {
    return res.status(404).json({ error: 'Notification not found.' });
  }
  res.json({ ok: true, deleted: info.changes });
});

// Web Push Notification Endpoints
storeRouter.get('/push/vapid-public-key', (_req, res) => {
  try {
    res.json({ publicKey: getVapidPublicKey() });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load VAPID key.' });
  }
});

storeRouter.post('/push/subscribe', (req: AuthedRequest, res) => {
  const endpoint = typeof req.body?.subscription?.endpoint === 'string' ? req.body.subscription.endpoint.trim() : '';
  const p256dh = typeof req.body?.subscription?.keys?.p256dh === 'string' ? req.body.subscription.keys.p256dh.trim() : '';
  const auth = typeof req.body?.subscription?.keys?.auth === 'string' ? req.body.subscription.keys.auth.trim() : '';

  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'https:') {
      return res.status(400).json({ error: 'Invalid push subscription endpoint protocol.' });
    }
  } catch {
    return res.status(400).json({ error: 'Invalid push subscription endpoint URL.' });
  }

  if (!p256dh || !auth) {
    return res.status(400).json({ error: 'Push subscription keys are required.' });
  }

  const authUser = optionalAuth(req);
  const requestedAudience = req.body?.audience;
  let resolvedAudience: PushAudience = 'customer';

  if (requestedAudience === 'admin' && authUser && (authUser.role === 'Super Admin' || authUser.role === 'Admin')) {
    resolvedAudience = 'admin';
  } else if (
    requestedAudience === 'staff' &&
    authUser &&
    ['Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff', 'Super Admin', 'Admin'].includes(authUser.role)
  ) {
    resolvedAudience = 'staff';
  }

  const orderNumber = sanitizeText(req.body?.orderNumber, 40).toUpperCase();
  upsertPushSubscription({
    endpoint,
    p256dh,
    auth,
    audience: resolvedAudience,
    userId: authUser?.id ?? null,
    orderNumber,
    userAgent: req.get('user-agent') || '',
  });

  res.status(201).json({ ok: true, audience: resolvedAudience });
});

storeRouter.post('/push/unsubscribe', (req, res) => {
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
  if (!endpoint) {
    return res.status(400).json({ error: 'Subscription endpoint is required.' });
  }
  removePushSubscription(endpoint);
  res.json({ ok: true });
});

storeRouter.post('/push/test', async (req: AuthedRequest, res) => {
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
  if (!endpoint) {
    return res.status(400).json({ error: 'Push endpoint is required.' });
  }
  const authUser = optionalAuth(req);
  const requestedAudience = req.body?.audience;
  let resolvedAudience: PushAudience = 'customer';
  if (requestedAudience === 'admin' && authUser && (authUser.role === 'Super Admin' || authUser.role === 'Admin')) {
    resolvedAudience = 'admin';
  } else if (
    requestedAudience === 'staff' &&
    authUser &&
    ['Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff', 'Super Admin', 'Admin'].includes(authUser.role)
  ) {
    resolvedAudience = 'staff';
  }

  const outcome = await sendPushTestToEndpoint(endpoint, resolvedAudience);
  if (outcome.sent === 0) {
    return res.status(400).json({ error: 'Could not deliver test push to this subscription.' });
  }
  res.json({ ok: true, ...outcome });
});

