import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Banknote,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  Landmark,
  LocateFixed,
  MapPin,
  Minus,
  Package,
  Pencil,
  Plus,
  QrCode,
  Search,
  ShieldAlert,
  Smartphone,
  Store,
  Trash2,
  Truck,
  XCircle,
} from 'lucide-react';
import { useApp, useLiveSync } from '../../context/AppContext.tsx';
import {
  useFirebase,
  type CloudOrderRecord,
  type CloudOrderTrackingRecord,
} from '../../context/FirebaseContext.tsx';
import { apiFetch, downloadOrderInvoicePDF, formatPHP, isQuotaExceededError } from '../../lib/api.ts';
import {
  recordLocalCheckoutStockDeductions,
  restoreLocalCheckoutStockDeductions,
} from '../../lib/storeVault.ts';
import { broadcastLiveSync } from '../../lib/liveBroadcast.ts';
import { ProductImage } from '../BrandMark.tsx';
import { PushNotificationControl } from '../PWAControls.tsx';
import {
  CheckoutLocationPickerMap,
  dispatchGmpQuotaExceeded,
  GrabStyleTrackingMap,
  StoreHubLocationMap,
} from '../maps/DeliveryTrackingMap.tsx';
import {
  calculateShippingQuote,
  detectAddressLandmark,
  inferApproximateAddressFromCoords,
  POPULAR_CITY_SUGGESTIONS,
  POPULAR_PROVINCE_SUGGESTIONS,
  resolveFallbackLocationPoint,
  STORE_ORIGIN,
} from '../../shared/shipping.ts';
import type { OrderStatus, PaymentMethod } from '../../shared/types.ts';

interface SavedAddress {
  id: number;
  label: string;
  recipient_name: string;
  phone: string;
  street_address: string;
  city: string;
  province: string;
  postal_code: string;
  is_default: number;
}

type CheckoutStep = 1 | 2 | 3 | 4;

const TRACKED_ORDERS_STORAGE_KEY = 'dtb_tracked_order_numbers';
const TRACKED_ORDERS_CACHE_KEY = 'dtb_tracked_orders_cache';

interface TrackedOrderSummary {
  id: number;
  order_number: string;
  order_status: string;
  payment_status: string;
  shipping_method: string;
  total_centavos: number;
  created_at: string;
  rider_status: string | null;
}

interface TrackingRecordPayload {
  order: Record<string, unknown>;
  items: Record<string, unknown>[];
  payment: Record<string, unknown> | null;
  storeOrigin?: { name: string; lat: number; lng: number; addressLabel?: string; mapsUrl?: string };
  fallbackCustomerLocation?: { lat: number; lng: number; label: string; isEstimated: boolean };
}

function getTrackedOrderNumbers(): string[] {
  try {
    const raw = window.localStorage.getItem(TRACKED_ORDERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((v) => String(v || '').trim().toUpperCase())
      .filter((v) => /^[A-Z0-9-]{4,40}$/.test(v))
      .slice(0, 12);
  } catch {
    return [];
  }
}

function rememberTrackedOrderNumber(orderNumber: string) {
  const clean = String(orderNumber || '').trim().toUpperCase();
  if (!/^[A-Z0-9-]{4,40}$/.test(clean)) return;
  try {
    const next = [clean, ...getTrackedOrderNumbers().filter((n) => n !== clean)].slice(0, 12);
    window.localStorage.setItem(TRACKED_ORDERS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

function getTrackedOrdersCache(): TrackingRecordPayload[] {
  try {
    const raw = window.localStorage.getItem(TRACKED_ORDERS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry) => entry && typeof entry === 'object' && entry.order && entry.order.order_number)
      .slice(0, 12);
  } catch {
    return [];
  }
}

function saveTrackedOrderSnapshot(payload: TrackingRecordPayload) {
  const clean = String(payload?.order?.order_number || '').trim().toUpperCase();
  if (!/^[A-Z0-9-]{4,40}$/.test(clean)) return;
  rememberTrackedOrderNumber(clean);
  try {
    const existing = getTrackedOrdersCache().filter(
      (entry) => String(entry?.order?.order_number || '').trim().toUpperCase() !== clean
    );
    const next = [
      {
        ...payload,
        storeOrigin: payload.storeOrigin || STORE_ORIGIN,
      },
      ...existing,
    ].slice(0, 12);
    window.localStorage.setItem(TRACKED_ORDERS_CACHE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

function getCachedTrackedOrder(orderNumber: string): TrackingRecordPayload | null {
  const clean = String(orderNumber || '').trim().toUpperCase();
  if (!clean) return null;
  return (
    getTrackedOrdersCache().find(
      (entry) => String(entry?.order?.order_number || '').trim().toUpperCase() === clean
    ) || null
  );
}

function toTrackedOrderSummary(payload: TrackingRecordPayload): TrackedOrderSummary {
  const ord = payload.order || {};
  return {
    id: Number(ord.id || 0),
    order_number: String(ord.order_number || ''),
    order_status: String(ord.order_status || 'Processing'),
    payment_status: String(ord.payment_status || 'Pending'),
    shipping_method: String(ord.shipping_method || 'Door-to-Door Delivery'),
    total_centavos: Number(ord.total_centavos || 0),
    created_at: String(ord.created_at || new Date().toISOString()),
    rider_status: ord.rider_status ? String(ord.rider_status) : null,
  };
}

function cloudTrackingToPayload(
  rec: CloudOrderTrackingRecord,
  cached?: TrackingRecordPayload | null
): TrackingRecordPayload {
  let parsedItems: Record<string, unknown>[] = [];
  try {
    const raw = JSON.parse(rec.itemsJson || '[]');
    if (Array.isArray(raw)) {
      parsedItems = raw as Record<string, unknown>[];
    }
  } catch {
    parsedItems = [];
  }
  if (parsedItems.length === 0 && cached?.items?.length) {
    parsedItems = cached.items;
  }

  const cachedOrder = cached?.order || {};
  const landmarkLabel =
    rec.landmarkLabel ||
    String(cachedOrder.landmark_label || '') ||
    detectAddressLandmark({
      shippingAddress: String(cachedOrder.shipping_address || ''),
      city: String(cachedOrder.city || rec.cityProvinceLabel || ''),
      province: String(cachedOrder.province || ''),
      lat: rec.hasCustomerCoords ? rec.customerLat : null,
      lng: rec.hasCustomerCoords ? rec.customerLng : null,
    });

  return {
    order: {
      ...cachedOrder,
      id: Number(cachedOrder.id || 0),
      order_number: rec.orderNumber,
      customer_name: String(cachedOrder.customer_name || rec.customerFirstName || 'Customer'),
      customer_email: String(cachedOrder.customer_email || ''),
      customer_phone: String(cachedOrder.customer_phone || ''),
      shipping_address: String(cachedOrder.shipping_address || rec.landmarkLabel || rec.cityProvinceLabel || ''),
      city: String(cachedOrder.city || rec.cityProvinceLabel || ''),
      province: String(cachedOrder.province || ''),
      postal_code: String(cachedOrder.postal_code || ''),
      landmark_label: landmarkLabel,
      shipping_method: rec.shippingMethod || String(cachedOrder.shipping_method || 'Door-to-Door Delivery'),
      order_status: rec.orderStatus || String(cachedOrder.order_status || 'Processing'),
      payment_status: rec.paymentStatus || String(cachedOrder.payment_status || 'Pending'),
      carrier: rec.carrier || String(cachedOrder.carrier || ''),
      tracking_number: rec.trackingNumber || String(cachedOrder.tracking_number || ''),
      estimated_delivery: rec.estimatedDelivery || String(cachedOrder.estimated_delivery || ''),
      subtotal_centavos: rec.subtotalCentavos || Number(cachedOrder.subtotal_centavos || 0),
      discount_centavos: rec.discountCentavos || Number(cachedOrder.discount_centavos || 0),
      shipping_fee_centavos: rec.shippingFeeCentavos ?? Number(cachedOrder.shipping_fee_centavos || 0),
      total_centavos: rec.totalCentavos || Number(cachedOrder.total_centavos || 0),
      customer_lat: rec.hasCustomerCoords ? rec.customerLat : cachedOrder.customer_lat ?? null,
      customer_lng: rec.hasCustomerCoords ? rec.customerLng : cachedOrder.customer_lng ?? null,
      rider_lat: rec.hasRiderCoords ? rec.riderLat : cachedOrder.rider_lat ?? null,
      rider_lng: rec.hasRiderCoords ? rec.riderLng : cachedOrder.rider_lng ?? null,
      rider_heading: rec.riderHeading ?? cachedOrder.rider_heading ?? 0,
      rider_name: rec.riderName || cachedOrder.rider_name || '',
      rider_phone: rec.riderPhone || cachedOrder.rider_phone || '',
      rider_status: rec.riderStatus || cachedOrder.rider_status || '',
      rider_updated_at: rec.riderUpdatedAt || cachedOrder.rider_updated_at || null,
      created_at: rec.createdAtIso || String(cachedOrder.created_at || new Date().toISOString()),
    },
    items: parsedItems,
    payment: cached?.payment || {
      payment_method: rec.paymentMethod || 'Direct',
      status: rec.paymentStatus || 'Pending',
    },
    storeOrigin: cached?.storeOrigin || STORE_ORIGIN,
    fallbackCustomerLocation:
      cached?.fallbackCustomerLocation ||
      resolveFallbackLocationPoint({
        shippingAddress: String(cachedOrder.shipping_address || rec.landmarkLabel || ''),
        city: String(cachedOrder.city || rec.cityProvinceLabel || ''),
        province: String(cachedOrder.province || ''),
        postalCode: String(cachedOrder.postal_code || ''),
      }),
  };
}

function cloudOrderToSummary(rec: CloudOrderTrackingRecord | CloudOrderRecord): TrackedOrderSummary {
  return {
    id: 0,
    order_number: rec.orderNumber,
    order_status: rec.orderStatus || 'Processing',
    payment_status: rec.paymentStatus || 'Pending',
    shipping_method: rec.shippingMethod || 'Door-to-Door Delivery',
    total_centavos: rec.totalCentavos || 0,
    created_at: rec.createdAtIso || new Date().toISOString(),
    rider_status: rec.riderStatus || null,
  };
}

export function CheckoutPage() {
  const { cart, updateCartQty, removeFromCart, clearCart, user, settings, navigate, notify } = useApp();
  const { firebaseUser, loginWithGoogle, syncOrderToCloud, syncPaymentToCloud, deductCatalogStockOnCheckout } = useFirebase();
  const [addresses, setAddresses] = useState<SavedAddress[]>([]);
  const [googleSyncBusy, setGoogleSyncBusy] = useState(false);

  const [currentStep, setCurrentStep] = useState<CheckoutStep>(1);
  const [fulfillmentMethod, setFulfillmentMethod] = useState<'pickup' | 'delivery' | null>(null);
  const [customerName, setCustomerName] = useState(user?.fullName || '');
  const [customerEmail, setCustomerEmail] = useState(user?.email || '');
  const [customerPhone, setCustomerPhone] = useState(user?.phone || '');
  const [shippingAddress, setShippingAddress] = useState('');
  const [city, setCity] = useState('');
  const [province, setProvince] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | null>(null);
  const [paymentReference, setPaymentReference] = useState('');
  const [customerLat, setCustomerLat] = useState<number | null>(null);
  const [customerLng, setCustomerLng] = useState<number | null>(null);
  const [locatingGps, setLocatingGps] = useState(false);
  const [gpsMatchedLabel, setGpsMatchedLabel] = useState('');
  const [detectedLandmark, setDetectedLandmark] = useState('');
  const [autoGeocoding, setAutoGeocoding] = useState(false);
  const skipNextAutoGeocodeRef = useRef<string | null>(null);
  const lastAutoGeocodeQueryRef = useRef('');
  const [stepError, setStepError] = useState('');
  const [attemptedNext, setAttemptedNext] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (user) {
      setCustomerName((v) => v || user.fullName);
      setCustomerEmail((v) => v || user.email);
      setCustomerPhone((v) => v || user.phone);
      if (user.role === 'Customer') {
        apiFetch<SavedAddress[]>('/api/customer/addresses')
          .then((list) => {
            setAddresses(list);
            const def = list.find((a) => a.is_default) || list[0];
            if (def) {
              setCustomerName(def.recipient_name);
              setCustomerPhone(def.phone);
              setShippingAddress(def.street_address);
              setCity(def.city);
              setProvince(def.province);
              setPostalCode(def.postal_code);
              setDetectedLandmark(
                detectAddressLandmark({
                  shippingAddress: def.street_address,
                  city: def.city,
                  province: def.province,
                  postalCode: def.postal_code,
                })
              );
            }
          })
          .catch(() => {});
      }
    }
  }, [user]);

  const subtotalCentavos = cart.reduce((s, i) => s + i.unit_price_centavos * i.quantity, 0);
  const shippingMode: 'free' | 'distance' | 'flat' =
    settings.shipping_mode === 'flat'
      ? 'flat'
      : settings.shipping_mode === 'distance'
      ? 'distance'
      : 'free';
  const threshold =
    shippingMode === 'free' ? 0 : Number(settings.free_shipping_threshold_centavos ?? '0');
  const qualifiesFreeDelivery = threshold > 0 && subtotalCentavos >= threshold;
  const deliveryQuote = calculateShippingQuote({
    fulfillmentMethod: 'delivery',
    subtotalCentavos,
    shippingAddress,
    city,
    province,
    postalCode,
    customerLat,
    customerLng,
    config: {
      mode: shippingMode,
      baseFeeCentavos: Number(settings.shipping_base_fee_centavos ?? '0'),
      flatFeeCentavos: Number(settings.shipping_flat_fee_centavos ?? '0'),
      freeThresholdCentavos: threshold,
    },
  });
  const shippingQuote =
    fulfillmentMethod === 'pickup'
      ? calculateShippingQuote({
          fulfillmentMethod: 'pickup',
          subtotalCentavos,
        })
      : deliveryQuote;
  const shippingFeeCentavos = cart.length === 0 ? 0 : shippingQuote.shippingFeeCentavos;
  const totalCentavos = subtotalCentavos + shippingFeeCentavos;

  const methods: { id: PaymentMethod; label: string; detail: string; kind: 'online' | 'cash' }[] = [
    ...(settings.gcash_enabled !== '0'
      ? [
          {
            id: 'GCash' as PaymentMethod,
            label: 'GCash',
            detail:
              settings.gcash_mode === 'paymongo' && settings.paymongo_configured === '1'
                ? 'Instant e-wallet confirmation via PayMongo'
                : 'Scan Store / Admin GCash QR or send to GCash number',
            kind: 'online' as const,
          },
        ]
      : []),
    ...(settings.bpi_enabled !== '0'
      ? [
          {
            id: 'BPI' as PaymentMethod,
            label: 'BPI',
            detail: 'Transfer via BPI Online / BPI QR Code',
            kind: 'online' as const,
          },
        ]
      : []),
    ...(settings.cod_enabled !== '0' && fulfillmentMethod === 'delivery'
      ? [
          {
            id: 'Cash on Delivery' as PaymentMethod,
            label: 'Cash on Delivery',
            detail: 'Pay cash directly to the rider upon delivery',
            kind: 'cash' as const,
          },
        ]
      : []),
    ...(settings.cash_payment_enabled !== '0'
      ? [
          {
            id: 'Cash Payment' as PaymentMethod,
            label: 'Cash Payment',
            detail:
              fulfillmentMethod === 'pickup'
                ? 'Pay cash at Davao Store Pick-Up counter'
                : 'Pay cash upon order handover',
            kind: 'cash' as const,
          },
        ]
      : []),
  ];

  useEffect(() => {
    if (paymentMethod && !methods.some((m) => m.id === paymentMethod)) {
      setPaymentMethod(null);
    }
  }, [
    fulfillmentMethod,
    paymentMethod,
    settings.gcash_enabled,
    settings.bpi_enabled,
    settings.cod_enabled,
    settings.cash_payment_enabled,
  ]);

  const usePayMongoGcash =
    paymentMethod === 'GCash' &&
    settings.gcash_mode === 'paymongo' &&
    settings.paymongo_configured === '1';

  const reverseGeocodeCoords = async (lat: number, lng: number, announce = true) => {
    const fallback = inferApproximateAddressFromCoords(lat, lng);
    try {
      const geo = await apiFetch<{
        formattedAddress: string;
        streetAddress: string;
        city: string;
        province: string;
        postalCode: string;
        landmark?: string;
      }>('/api/maps/reverse-geocode', {
        method: 'POST',
        body: JSON.stringify({ lat, lng }),
      });
      const resolvedStreet = geo.streetAddress?.trim() || fallback.streetAddress;
      const resolvedCity = geo.city?.trim() || fallback.city;
      const resolvedProvince = geo.province?.trim() || fallback.province;
      const resolvedPostal = geo.postalCode?.trim() || fallback.postalCode;
      const resolvedLandmark =
        geo.landmark?.trim() ||
        detectAddressLandmark({
          shippingAddress: resolvedStreet,
          city: resolvedCity,
          province: resolvedProvince,
          postalCode: resolvedPostal,
          lat,
          lng,
        });

      const querySig = `${resolvedStreet.trim()}|${resolvedCity.trim()}|${resolvedProvince.trim()}|${resolvedPostal.trim()}`;
      skipNextAutoGeocodeRef.current = querySig;
      lastAutoGeocodeQueryRef.current = querySig;

      setShippingAddress(resolvedStreet);
      setCity(resolvedCity);
      setProvince(resolvedProvince);
      setPostalCode(resolvedPostal);
      setGpsMatchedLabel(
        geo.formattedAddress || [resolvedCity, resolvedProvince].filter(Boolean).join(', ')
      );
      setDetectedLandmark(resolvedLandmark);
      setStepError('');
      if (announce) {
        notify(
          'Current location filled! Please enter or verify your Full Name, Contact Number, and Gmail.',
          'success'
        );
      }
    } catch (err: unknown) {
      if (isQuotaExceededError(err)) {
        dispatchGmpQuotaExceeded();
      }
      const nextStreet = shippingAddress.trim() || fallback.streetAddress;
      const nextCity = city.trim() || fallback.city;
      const nextProv = province.trim() || fallback.province;
      const nextPostal = postalCode.trim() || fallback.postalCode;
      skipNextAutoGeocodeRef.current = `${nextStreet}|${nextCity}|${nextProv}|${nextPostal}`;
      setShippingAddress((prev) => prev.trim() || fallback.streetAddress);
      setCity((prev) => prev.trim() || fallback.city);
      setProvince((prev) => prev.trim() || fallback.province);
      setPostalCode((prev) => prev.trim() || fallback.postalCode);
      setGpsMatchedLabel(fallback.formattedAddress);
      setDetectedLandmark(
        detectAddressLandmark({
          shippingAddress: nextStreet,
          city: nextCity,
          province: nextProv,
          postalCode: nextPostal,
          lat,
          lng,
        })
      );
      setStepError('');
      if (announce) {
        notify(
          'Current location filled! Please enter or verify your Full Name, Contact Number, and Gmail.',
          'success'
        );
      }
    }
  };

  // Automatically geocode typed/selected address, auto-pin delivery map, and detect landmark
  useEffect(() => {
    if (fulfillmentMethod !== 'delivery' || currentStep !== 2) return;
    const street = shippingAddress.trim();
    const cityStr = city.trim();
    const provStr = province.trim();
    const postalStr = postalCode.trim();
    const combinedQuery = [street, cityStr, provStr, postalStr].filter(Boolean).join(', ');
    if (street.length < 4 && cityStr.length < 3) return;

    const sig = `${street}|${cityStr}|${provStr}|${postalStr}`;
    if (skipNextAutoGeocodeRef.current === sig) {
      skipNextAutoGeocodeRef.current = null;
      return;
    }
    if (lastAutoGeocodeQueryRef.current === sig && customerLat !== null && customerLng !== null) {
      return;
    }

    // Immediate local landmark preview while waiting for server geocode
    const instantLandmark = detectAddressLandmark({
      shippingAddress: street,
      city: cityStr,
      province: provStr,
      postalCode: postalStr,
    });
    if (instantLandmark) {
      setDetectedLandmark(instantLandmark);
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setAutoGeocoding(true);
      try {
        const res = await apiFetch<{
          formattedAddress?: string;
          lat?: number;
          lng?: number;
          landmark?: string;
          city?: string;
          province?: string;
          postalCode?: string;
        }>('/api/maps/geocode', {
          method: 'POST',
          body: JSON.stringify({
            address: combinedQuery,
            city: cityStr,
            province: provStr,
            postalCode: postalStr,
          }),
        });
        if (cancelled) return;
        lastAutoGeocodeQueryRef.current = sig;
        const rLat = Number(res.lat);
        const rLng = Number(res.lng);
        if (Number.isFinite(rLat) && Number.isFinite(rLng)) {
          setCustomerLat(rLat);
          setCustomerLng(rLng);
        }
        if (res.formattedAddress) {
          setGpsMatchedLabel(res.formattedAddress);
        }
        const resolvedLandmark =
          res.landmark?.trim() ||
          detectAddressLandmark({
            shippingAddress: street,
            city: cityStr || res.city || '',
            province: provStr || res.province || '',
            postalCode: postalStr || res.postalCode || '',
            lat: Number.isFinite(rLat) ? rLat : null,
            lng: Number.isFinite(rLng) ? rLng : null,
          });
        if (resolvedLandmark) {
          setDetectedLandmark(resolvedLandmark);
        }
      } catch {
        if (cancelled) return;
        const fb = resolveFallbackLocationPoint({
          shippingAddress: street,
          city: cityStr,
          province: provStr,
          postalCode: postalStr,
        });
        setCustomerLat(fb.lat);
        setCustomerLng(fb.lng);
        setGpsMatchedLabel(fb.label);
        if (fb.landmark) {
          setDetectedLandmark(fb.landmark);
        }
      } finally {
        if (!cancelled) setAutoGeocoding(false);
      }
    }, 650);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [fulfillmentMethod, currentStep, shippingAddress, city, province, postalCode]);

  const handlePickMapLocation = async (
    coords: { lat: number; lng: number },
    shouldReverseGeocode = true
  ) => {
    setCustomerLat(coords.lat);
    setCustomerLng(coords.lng);
    if (shouldReverseGeocode) {
      await reverseGeocodeCoords(coords.lat, coords.lng, false);
    }
  };

  const handleUseCurrentLocation = () => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      notify('Geolocation is not supported in this browser.', 'error');
      return;
    }
    setLocatingGps(true);

    const onSuccess = async (position: GeolocationPosition) => {
      const lat = Number(position.coords.latitude.toFixed(6));
      const lng = Number(position.coords.longitude.toFixed(6));
      setCustomerLat(lat);
      setCustomerLng(lng);
      await reverseGeocodeCoords(lat, lng, true);
      setLocatingGps(false);
    };

    const onFinalError = (geoError: GeolocationPositionError) => {
      setLocatingGps(false);
      if (geoError.code === geoError.PERMISSION_DENIED) {
        notify(
          'Location permission denied. Allow GPS access or tap on the map to pin your drop-off.',
          'error'
        );
      } else {
        notify(
          'Unable to get current GPS fix. You can tap on the map below to pin your location.',
          'error'
        );
      }
    };

    navigator.geolocation.getCurrentPosition(
      onSuccess,
      (geoError) => {
        if (geoError.code === geoError.PERMISSION_DENIED) {
          onFinalError(geoError);
          return;
        }
        // Retry with network/Wi-Fi accuracy for desktop browsers without hardware GPS
        navigator.geolocation.getCurrentPosition(onSuccess, onFinalError, {
          enableHighAccuracy: false,
          timeout: 10000,
          maximumAge: 60000,
        });
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 }
    );
  };

  // Step validation checks
  const step1Valid = fulfillmentMethod === 'pickup' || fulfillmentMethod === 'delivery';

  const nameValid = customerName.trim().length >= 2;
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail.trim());
  const phoneValid = customerPhone.replace(/\D/g, '').length >= 7;
  const addressValid = fulfillmentMethod !== 'delivery' || shippingAddress.trim().length >= 5;
  const cityValid = fulfillmentMethod !== 'delivery' || city.trim().length >= 2;
  const provinceValid = fulfillmentMethod !== 'delivery' || province.trim().length >= 2;
  const postalValid = fulfillmentMethod !== 'delivery' || postalCode.trim().length >= 3;

  const getStep2Issues = (): string[] => {
    const issues: string[] = [];
    if (!nameValid) issues.push('Full Name');
    if (!emailValid) issues.push('Valid Email / Gmail Address');
    if (!phoneValid) issues.push('Valid Contact Number');
    if (fulfillmentMethod === 'delivery') {
      if (!postalValid) issues.push('Postal Code');
      if (!addressValid) issues.push('Complete Delivery Address');
      if (!cityValid) issues.push('City / Municipality');
      if (!provinceValid) issues.push('Province');
    }
    return issues;
  };

  const step2Issues = getStep2Issues();
  const step2Valid = step1Valid && step2Issues.length === 0;
  const step3Valid = Boolean(paymentMethod && methods.some((m) => m.id === paymentMethod));

  const goToStep = (target: CheckoutStep) => {
    setAttemptedNext(false);
    setStepError('');
    setCurrentStep(target);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleNextStep = () => {
    if (currentStep === 1) {
      if (!step1Valid) {
        setAttemptedNext(true);
        const msg = 'Please select Store Pick Up or Door-to-Door Delivery before continuing.';
        setStepError(msg);
        notify(msg, 'error');
        return;
      }
      goToStep(2);
      return;
    }

    if (currentStep === 2) {
      if (!step2Valid) {
        setAttemptedNext(true);
        const msg = `Please complete required details before continuing: ${step2Issues.join(', ')}.`;
        setStepError(msg);
        notify('Please finish all required delivery and contact fields first.', 'error');
        return;
      }
      goToStep(3);
      return;
    }

    if (currentStep === 3) {
      if (!step3Valid) {
        setAttemptedNext(true);
        const msg = 'Please select a payment method before reviewing your Order Summary.';
        setStepError(msg);
        notify(msg, 'error');
        return;
      }
      goToStep(4);
    }
  };

  const handleConfirmOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (currentStep < 4) {
      handleNextStep();
      return;
    }
    if (cart.length === 0 || !fulfillmentMethod || !paymentMethod || !step2Valid) {
      const msg = 'Please complete all checkout steps before confirming your order.';
      setStepError(msg);
      notify(msg, 'error');
      return;
    }
    setSubmitting(true);
    try {
      const cartSnapshot = cart.map((i) => ({ ...i }));
      const res = await apiFetch<{
        orderNumber: string;
        checkoutSessionId: string;
        checkoutUrl: string;
        isSimulated: boolean;
      }>('/api/checkout', {
        method: 'POST',
        body: JSON.stringify({
          fulfillmentMethod,
          customerName: customerName.trim(),
          customerEmail: customerEmail.trim(),
          customerPhone: customerPhone.trim(),
          shippingAddress: fulfillmentMethod === 'delivery' ? shippingAddress.trim() : '',
          city: fulfillmentMethod === 'delivery' ? city.trim() : '',
          province: fulfillmentMethod === 'delivery' ? province.trim() : '',
          postalCode: fulfillmentMethod === 'delivery' ? postalCode.trim() : '',
          customerLat: fulfillmentMethod === 'delivery' ? customerLat : null,
          customerLng: fulfillmentMethod === 'delivery' ? customerLng : null,
          orderNotes: orderNotes.trim(),
          paymentMethod,
          paymentReference:
            (paymentMethod === 'GCash' && !usePayMongoGcash) || paymentMethod === 'BPI'
              ? paymentReference.trim()
              : '',
          items: cartSnapshot.map((i) => ({
            productId: i.product_id,
            sku: i.sku,
            variantId: i.variant_id,
            quantity: i.quantity,
          })),
        }),
      });

      const resolvedShippingMethod =
        fulfillmentMethod === 'pickup' ? 'Store Pick Up' : 'Door-to-Door Delivery';
      const resolvedLandmark =
        fulfillmentMethod === 'delivery'
          ? detectedLandmark ||
            detectAddressLandmark({
              shippingAddress: shippingAddress.trim(),
              city: city.trim(),
              province: province.trim(),
              postalCode: postalCode.trim(),
              lat: customerLat,
              lng: customerLng,
            })
          : 'DAVAO TECH BARGAIN Store Hub';

      const snapshotPayload: TrackingRecordPayload = {
        order: {
          id: Date.now(),
          order_number: res.orderNumber,
          customer_name: customerName.trim(),
          customer_email: customerEmail.trim(),
          customer_phone: customerPhone.trim(),
          shipping_address: fulfillmentMethod === 'delivery' ? shippingAddress.trim() : STORE_ORIGIN.addressLabel,
          city: fulfillmentMethod === 'delivery' ? city.trim() : 'Davao City',
          province: fulfillmentMethod === 'delivery' ? province.trim() : 'Davao del Sur',
          postal_code: fulfillmentMethod === 'delivery' ? postalCode.trim() : '8000',
          landmark_label: resolvedLandmark,
          order_notes: orderNotes.trim(),
          shipping_method: resolvedShippingMethod,
          order_status:
            paymentMethod === 'Cash on Delivery' || paymentMethod === 'Cash Payment'
              ? 'Processing'
              : 'Pending Payment',
          payment_status: 'Pending',
          subtotal_centavos: subtotalCentavos,
          discount_centavos: 0,
          shipping_fee_centavos: shippingFeeCentavos,
          total_centavos: totalCentavos,
          customer_lat: fulfillmentMethod === 'delivery' ? customerLat : STORE_ORIGIN.lat,
          customer_lng: fulfillmentMethod === 'delivery' ? customerLng : STORE_ORIGIN.lng,
          created_at: new Date().toISOString(),
          is_simulated: res.isSimulated ? 1 : 0,
        },
        items: cart.map((item, idx) => ({
          id: idx + 1,
          product_id: item.product_id,
          product_name: item.product_name,
          sku: item.sku,
          quantity: item.quantity,
          unit_price_centavos: item.unit_price_centavos,
          line_total_centavos: item.unit_price_centavos * item.quantity,
        })),
        payment: {
          payment_method: paymentMethod,
          provider: usePayMongoGcash ? 'PayMongo' : 'Store Direct QR',
        },
        storeOrigin: STORE_ORIGIN,
      };
      saveTrackedOrderSnapshot(snapshotPayload);

      let cloudDeductedSkus: string[] = [];
      if (firebaseUser?.emailVerified) {
        const [, , stockRes] = await Promise.all([
          syncOrderToCloud({
            ...snapshotPayload.order,
            payment_method: paymentMethod,
            items: snapshotPayload.items,
          }).catch(() => false),
          syncPaymentToCloud({
            order_number: res.orderNumber,
            payment_method: paymentMethod,
            provider: usePayMongoGcash ? 'PayMongo' : 'Store Direct QR',
            checkout_session_id: res.checkoutSessionId,
            amount_centavos: totalCentavos,
            status: 'Pending',
            is_simulated: res.isSimulated ? 1 : 0,
            customer_name: customerName.trim(),
            customer_email: customerEmail.trim(),
            raw_metadata_json: JSON.stringify(
              paymentReference.trim() ? { paymentReference: paymentReference.trim() } : {}
            ),
          }).catch(() => false),
          deductCatalogStockOnCheckout(
            cartSnapshot.map((i) => ({
              productId: i.product_id,
              sku: i.sku,
              quantity: i.quantity,
            }))
          ).catch(() => ({ deductedSkus: [] as string[] })),
        ]);
        cloudDeductedSkus = stockRes.deductedSkus;
      }

      const localFallbackItems = cartSnapshot
        .filter((i) => !cloudDeductedSkus.includes(String(i.sku || '').toUpperCase()))
        .map((i) => ({
          productId: i.product_id,
          sku: i.sku,
          quantity: i.quantity,
          currentStock: i.stock_qty,
        }));
      if (localFallbackItems.length > 0) {
        recordLocalCheckoutStockDeductions(res.orderNumber, localFallbackItems);
      }
      window.dispatchEvent(new CustomEvent('dtb:stock-updated'));
      broadcastLiveSync(['inventory', 'products', 'orders', 'payments'], 'store');

      clearCart();
      if (res.checkoutUrl.startsWith('http')) {
        window.location.href = res.checkoutUrl;
      } else {
        navigate(res.checkoutUrl);
      }
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Checkout failed.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  if (cart.length === 0) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-20 text-center space-y-4">
        <h1 className="font-display text-2xl font-bold text-white">Your Cart is Empty</h1>
        <p className="text-sm text-slate-400">Add hardware components before proceeding to checkout.</p>
        <button
          onClick={() => navigate('/shop')}
          className="px-5 py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold"
        >
          Browse Catalog
        </button>
      </div>
    );
  }

  const wizardSteps: { num: CheckoutStep; title: string }[] = [
    { num: 1, title: 'Fulfillment' },
    {
      num: 2,
      title: fulfillmentMethod === 'pickup' ? 'Pick-Up Details' : 'Delivery & Contact',
    },
    { num: 3, title: 'Payment' },
    { num: 4, title: 'Order Summary' },
  ];

  const totalItemCount = cart.reduce((sum, i) => sum + i.quantity, 0);

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <div className="mb-6">
        <h1 className="font-display text-3xl font-bold text-white mb-1.5">Secure Checkout</h1>
        <p className="text-sm text-slate-400">
          Complete each step in order to review your Order Summary and confirm your order.
        </p>
      </div>

      {/* Stepper Header */}
      <nav aria-label="Checkout progress" className="mb-8">
        <ol className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-2.5">
          {wizardSteps.map((st) => {
            const isActive = currentStep === st.num;
            const isCompleted = currentStep > st.num;
            const canClickBack = isCompleted;
            return (
              <li key={st.num}>
                <button
                  type="button"
                  disabled={!canClickBack}
                  onClick={() => {
                    if (canClickBack) goToStep(st.num);
                  }}
                  className={`w-full px-3 py-2.5 rounded-lg border text-left transition-colors flex items-center gap-2 ${
                    isActive
                      ? 'border-[#0088FF] bg-[#0088FF]/12 text-white'
                      : isCompleted
                      ? 'border-emerald-500/40 bg-[#12161E] text-emerald-300 hover:border-emerald-400'
                      : 'border-white/10 bg-[#12161E]/60 text-slate-500 cursor-not-allowed'
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-md text-[10px] font-mono font-semibold flex items-center justify-center shrink-0 ${
                      isActive
                        ? 'bg-[#0088FF] text-white'
                        : isCompleted
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-[#0B0E14] text-slate-500'
                    }`}
                  >
                    {isCompleted ? <Check className="w-2.5 h-2.5" /> : st.num}
                  </span>
                  <span className="text-xs font-semibold leading-tight">{st.title}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      <form onSubmit={handleConfirmOrder} noValidate className="space-y-6">
        {stepError && (
          <div
            role="alert"
            className="p-4 rounded-xl border border-red-500/40 bg-red-500/10 text-sm text-red-200 flex items-start gap-2.5"
          >
            <ShieldAlert className="w-3 h-3 text-red-400 shrink-0 mt-0.5" />
            <span>{stepError}</span>
          </div>
        )}

        {/* STEP 1: Choose Fulfillment Option */}
        {currentStep === 1 && (
          <section className="bg-[#12161E] border border-white/10 rounded-xl p-4 sm:p-8 space-y-6">
            <div>
              <h2 className="font-display text-xl font-semibold text-white">
                1. Choose Fulfillment Option
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                Select whether you want to pick up your order at our Davao store or have it delivered to your address.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <button
                type="button"
                onClick={() => {
                  setFulfillmentMethod('pickup');
                  setStepError('');
                  setAttemptedNext(false);
                }}
                className={`p-5 rounded-xl border text-left transition-colors ${
                  fulfillmentMethod === 'pickup'
                    ? 'border-[#0088FF] bg-[#0088FF]/12'
                    : attemptedNext && !fulfillmentMethod
                    ? 'border-red-500/50 bg-[#0B0E14] hover:border-red-400'
                    : 'border-white/12 bg-[#0B0E14] hover:border-white/25'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-sm font-semibold text-white">
                    <Store className="w-3 h-3 text-[#0088FF]" />
                    Store Pick Up
                  </span>
                  <span className="text-xs font-mono text-emerald-400">Free (₱0.00)</span>
                </div>
                <p className="text-xs text-slate-400 mt-2 leading-relaxed">
                  Claim in person at{' '}
                  {/^https?:\/\//i.test(settings.store_address || '')
                    ? 'CIRCUIT ENTHUSIAST COMPUTER STORE LOCATION'
                    : settings.store_address || 'Davao City Store Counter'}{' '}
                  once ready.
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setFulfillmentMethod('delivery');
                  setStepError('');
                  setAttemptedNext(false);
                }}
                className={`p-5 rounded-xl border text-left transition-colors ${
                  fulfillmentMethod === 'delivery'
                    ? 'border-[#0088FF] bg-[#0088FF]/12'
                    : attemptedNext && !fulfillmentMethod
                    ? 'border-red-500/50 bg-[#0B0E14] hover:border-red-400'
                    : 'border-white/12 bg-[#0B0E14] hover:border-white/25'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-sm font-semibold text-white">
                    <Truck className="w-3 h-3 text-[#0088FF]" />
                    Door-to-Door Delivery
                  </span>
                  <span className="text-xs font-mono tabular-nums text-slate-300">
                    {shippingMode === 'free' ? (
                      <span className="text-emerald-400">Free (₱0.00)</span>
                    ) : qualifiesFreeDelivery && deliveryQuote.originalFeeCentavos > 0 ? (
                      <>
                        <span className="line-through text-slate-500 mr-1.5">
                          {formatPHP(deliveryQuote.originalFeeCentavos)}
                        </span>
                        <span className="text-emerald-400">₱0.00 (Free)</span>
                      </>
                    ) : (
                      <span className="text-white">
                        {deliveryQuote.isEstimated
                          ? `From ${formatPHP(deliveryQuote.originalFeeCentavos)}`
                          : formatPHP(deliveryQuote.shippingFeeCentavos)}
                      </span>
                    )}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-2 leading-relaxed">
                  {shippingMode === 'free'
                    ? 'No shipping fee — direct product total at checkout.'
                    : shippingMode === 'distance'
                    ? deliveryQuote.isEstimated
                      ? `Auto-computed by distance from ${STORE_ORIGIN.city}${threshold > 0 ? ` · Free at ${formatPHP(threshold)}+` : ''}.`
                      : `${deliveryQuote.zoneLabel} (~${deliveryQuote.distanceKm} km · ${deliveryQuote.etaText})${threshold > 0 ? ` · Free at ${formatPHP(threshold)}+` : ''}.`
                    : `Courier shipping fee: ${formatPHP(deliveryQuote.originalFeeCentavos)}${threshold > 0 ? ` · Free at ${formatPHP(threshold)}+` : ''}.`}
                </p>
              </button>
            </div>

            <div className="pt-4 border-t border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-xs text-slate-400">
                {fulfillmentMethod
                  ? `Selected: ${
                      fulfillmentMethod === 'pickup' ? 'Store Pick Up' : 'Door-to-Door Delivery'
                    } · ${totalItemCount} ${totalItemCount === 1 ? 'item' : 'items'} (${formatPHP(subtotalCentavos)})`
                  : 'Select Store Pick Up or Door-to-Door Delivery to unlock Next.'}
              </p>
              <button
                type="button"
                aria-disabled={!step1Valid}
                onClick={handleNextStep}
                className={`w-full sm:w-auto px-5 sm:px-6 py-2.5 rounded-lg text-sm font-semibold inline-flex items-center justify-center gap-2 text-center transition-colors ${
                  step1Valid
                    ? 'bg-[#0088FF] text-white hover:bg-[#0073DB]'
                    : 'bg-white/10 text-slate-400 hover:bg-white/15 cursor-not-allowed'
                }`}
              >
                <span>Next: {fulfillmentMethod === 'pickup' ? 'Pick-Up Details' : 'Delivery & Contact Details'}</span>
                <ArrowRight className="w-2.5 h-2.5 shrink-0" />
              </button>
            </div>
          </section>
        )}

        {/* STEP 2: Complete Delivery & Contact Details */}
        {currentStep === 2 && (
          <section className="space-y-5">
            {fulfillmentMethod === 'delivery' && addresses.length > 0 && (
              <div className="bg-[#12161E] border border-white/10 rounded-xl p-5 space-y-3">
                <p className="text-xs font-semibold text-slate-300">Saved Shipping Addresses</p>
                <div className="flex flex-wrap gap-2">
                  {addresses.map((addr) => (
                    <button
                      key={addr.id}
                      type="button"
                      onClick={() => {
                        setCustomerName(addr.recipient_name);
                        setCustomerPhone(addr.phone);
                        setShippingAddress(addr.street_address);
                        setCity(addr.city);
                        setProvince(addr.province);
                        setPostalCode(addr.postal_code);
                        lastAutoGeocodeQueryRef.current = '';
                        skipNextAutoGeocodeRef.current = null;
                        setGpsMatchedLabel('');
                        setDetectedLandmark(
                          detectAddressLandmark({
                            shippingAddress: addr.street_address,
                            city: addr.city,
                            province: addr.province,
                            postalCode: addr.postal_code,
                          })
                        );
                        setStepError('');
                      }}
                      className="px-3 py-1.5 rounded-lg bg-[#0B0E14] border border-white/15 text-xs text-slate-200 hover:border-[#0088FF]"
                    >
                      {addr.label} — {addr.city}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="bg-[#12161E] border border-white/10 rounded-xl p-5 sm:p-8 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div>
                  <h2 className="font-display text-xl font-semibold text-white">
                    {fulfillmentMethod === 'pickup'
                      ? '2. Customer Pick-Up Contact Details'
                      : '2. Complete Delivery & Contact Details'}
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Fill in all required fields (*) before proceeding to Payment Method.
                  </p>
                </div>
                {fulfillmentMethod === 'delivery' && (
                  <button
                    type="button"
                    onClick={handleUseCurrentLocation}
                    disabled={locatingGps}
                    className="px-3.5 py-2 rounded-lg bg-[#00B14F] text-white text-xs font-semibold hover:bg-[#009A44] disabled:opacity-60 inline-flex items-center justify-center gap-1.5 shrink-0 self-start sm:self-auto"
                  >
                    <LocateFixed className={`w-3 h-3 ${locatingGps ? 'animate-spin' : ''}`} />
                    {locatingGps ? 'Locating GPS...' : 'Use Current Location'}
                  </button>
                )}
              </div>

              {fulfillmentMethod === 'pickup' && (
                <div className="p-3.5 rounded-lg bg-[#0B0E14] border border-[#0088FF]/30 flex items-start gap-2.5 text-xs text-slate-300">
                  <MapPin className="w-2.5 h-2.5 text-[#0088FF] shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-white">DAVAO TECH BARGAIN Pick-Up Counter</p>
                    <p className="text-slate-400 mt-0.5">
                      {/^https?:\/\//i.test(settings.store_address || '')
                        ? 'CIRCUIT ENTHUSIAST COMPUTER STORE LOCATION'
                        : settings.store_address || 'Davao City, Philippines'}{' '}
                      · Bring your Order Number upon claim.
                    </p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    value={customerName}
                    onChange={(e) => {
                      setCustomerName(e.target.value);
                      if (stepError) setStepError('');
                    }}
                    placeholder="Juan Dela Cruz"
                    className={`w-full bg-[#0B0E14] border rounded-lg px-3.5 py-2.5 text-sm text-white ${
                      attemptedNext && !nameValid ? 'border-red-500/70' : 'border-white/15'
                    }`}
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Email / Gmail Address *</label>
                  <input
                    type="email"
                    required
                    value={customerEmail}
                    onChange={(e) => {
                      setCustomerEmail(e.target.value);
                      if (stepError) setStepError('');
                    }}
                    placeholder="juan@gmail.com"
                    className={`w-full bg-[#0B0E14] border rounded-lg px-3.5 py-2.5 text-sm text-white ${
                      attemptedNext && !emailValid ? 'border-red-500/70' : 'border-white/15'
                    }`}
                  />
                </div>
                <div className={fulfillmentMethod === 'pickup' ? 'sm:col-span-2' : ''}>
                  <label className="block text-xs text-slate-400 mb-1">Contact Number *</label>
                  <input
                    type="text"
                    required
                    value={customerPhone}
                    onChange={(e) => {
                      setCustomerPhone(e.target.value);
                      if (stepError) setStepError('');
                    }}
                    placeholder="+63 9XX XXX XXXX"
                    className={`w-full bg-[#0B0E14] border rounded-lg px-3.5 py-2.5 text-sm text-white ${
                      attemptedNext && !phoneValid ? 'border-red-500/70' : 'border-white/15'
                    }`}
                  />
                </div>
                {fulfillmentMethod === 'delivery' && (
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Postal Code *</label>
                    <input
                      type="text"
                      required
                      value={postalCode}
                      onChange={(e) => {
                        setPostalCode(e.target.value);
                        if (stepError) setStepError('');
                      }}
                      placeholder="e.g. 8000"
                      className={`w-full bg-[#0B0E14] border rounded-lg px-3.5 py-2.5 text-sm text-white ${
                        attemptedNext && !postalValid ? 'border-red-500/70' : 'border-white/15'
                      }`}
                    />
                  </div>
                )}
              </div>

              {fulfillmentMethod === 'delivery' && (
                <>
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">
                      Complete Delivery Address (House/Unit No., Street, Barangay) *
                    </label>
                    <input
                      type="text"
                      required
                      value={shippingAddress}
                      onChange={(e) => {
                        setShippingAddress(e.target.value);
                        if (stepError) setStepError('');
                      }}
                      placeholder="House/Unit No., Street, Subdivision, Barangay"
                      className={`w-full bg-[#0B0E14] border rounded-lg px-3.5 py-2.5 text-sm text-white ${
                        attemptedNext && !addressValid ? 'border-red-500/70' : 'border-white/15'
                      }`}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">City / Municipality *</label>
                      <input
                        type="text"
                        required
                        list="ph-cities-list"
                        value={city}
                        onChange={(e) => {
                          setCity(e.target.value);
                          if (stepError) setStepError('');
                        }}
                        placeholder="e.g. Davao City, Tagum, Cebu, Manila"
                        className={`w-full bg-[#0B0E14] border rounded-lg px-3.5 py-2.5 text-sm text-white ${
                          attemptedNext && !cityValid ? 'border-red-500/70' : 'border-white/15'
                        }`}
                      />
                      <datalist id="ph-cities-list">
                        {POPULAR_CITY_SUGGESTIONS.map((c) => (
                          <option key={c} value={c} />
                        ))}
                      </datalist>
                    </div>
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">Province *</label>
                      <input
                        type="text"
                        required
                        list="ph-provinces-list"
                        value={province}
                        onChange={(e) => {
                          setProvince(e.target.value);
                          if (stepError) setStepError('');
                        }}
                        placeholder="e.g. Davao del Sur, Cebu, Metro Manila"
                        className={`w-full bg-[#0B0E14] border rounded-lg px-3.5 py-2.5 text-sm text-white ${
                          attemptedNext && !provinceValid ? 'border-red-500/70' : 'border-white/15'
                        }`}
                      />
                      <datalist id="ph-provinces-list">
                        {POPULAR_PROVINCE_SUGGESTIONS.map((p) => (
                          <option key={p} value={p} />
                        ))}
                      </datalist>
                    </div>
                  </div>

                  <CheckoutLocationPickerMap
                    lat={customerLat}
                    lng={customerLng}
                    onPickLocation={handlePickMapLocation}
                    matchedLabel={gpsMatchedLabel}
                    landmarkLabel={detectedLandmark}
                    autoGeocoding={autoGeocoding}
                  />

                  {(detectedLandmark || autoGeocoding) && (
                    <div className="p-3.5 rounded-lg bg-[#0B1612] border border-[#00B14F]/35 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <Landmark className="w-3 h-3 text-[#00B14F] shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <p className="font-semibold text-[#4ADE80]">
                            {autoGeocoding
                              ? 'Pinning Address & Detecting Nearest Landmark...'
                              : `Auto-Detected Landmark: ${detectedLandmark}`}
                          </p>
                          <p className="text-slate-300 text-[11px] truncate">
                            {gpsMatchedLabel ||
                              [shippingAddress, city, province, postalCode].filter(Boolean).join(', ')}
                          </p>
                        </div>
                      </div>
                      {customerLat !== null && customerLng !== null && (
                        <span className="font-mono text-[11px] text-slate-300 shrink-0">
                          {customerLat.toFixed(5)}, {customerLng.toFixed(5)}
                        </span>
                      )}
                    </div>
                  )}

                  {shippingMode === 'distance' && (
                    <div className="p-3.5 rounded-lg bg-[#0B0E14] border border-[#0088FF]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                      <div className="space-y-1">
                        <p className="font-semibold text-white inline-flex items-center gap-1.5">
                          <Truck className="w-3 h-3 text-[#0088FF]" />
                          {deliveryQuote.isEstimated
                            ? 'Auto Distance Shipping Calculator'
                            : `${deliveryQuote.zoneLabel} · ~${deliveryQuote.distanceKm} km from Davao Hub`}
                        </p>
                        <p className="text-slate-400">
                          {deliveryQuote.isEstimated
                            ? 'Enter your City, Province, or Postal Code above to auto-calculate courier fee.'
                            : `${deliveryQuote.courierName} · Est. ${deliveryQuote.etaText} (${deliveryQuote.matchedLocationLabel})`}
                        </p>
                      </div>
                      <div className="text-left sm:text-right shrink-0">
                        <span className="text-[11px] text-slate-400 block">Computed Shipping</span>
                        {qualifiesFreeDelivery && deliveryQuote.originalFeeCentavos > 0 ? (
                          <span className="font-mono font-semibold text-emerald-400">
                            <span className="line-through text-slate-500 mr-1.5">
                              {formatPHP(deliveryQuote.originalFeeCentavos)}
                            </span>
                            ₱0.00 (Free)
                          </span>
                        ) : (
                          <span className="font-mono text-sm font-bold text-[#0088FF]">
                            {deliveryQuote.isEstimated
                              ? `From ${formatPHP(deliveryQuote.originalFeeCentavos)}`
                              : formatPHP(deliveryQuote.shippingFeeCentavos)}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}

              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  {fulfillmentMethod === 'pickup'
                    ? 'Preferred Pick-Up Date / Notes (Optional)'
                    : 'Delivery Landmark / Order Notes (Optional)'}
                </label>
                <textarea
                  rows={2}
                  value={orderNotes}
                  onChange={(e) => setOrderNotes(e.target.value)}
                  placeholder={
                    fulfillmentMethod === 'pickup'
                      ? 'e.g. Will pick up today around 3:00 PM...'
                      : 'Delivery landmark, gate instructions, or BIOS update request...'
                  }
                  className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2 text-sm text-white"
                />
              </div>

              <div className="pt-4 border-t border-white/10 flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => goToStep(1)}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-lg border border-white/15 text-sm font-medium text-slate-200 hover:bg-white/5 inline-flex items-center justify-center gap-2 text-center"
                >
                  <ArrowLeft className="w-2.5 h-2.5 shrink-0" />
                  <span>Back to Fulfillment</span>
                </button>
                <button
                  type="button"
                  aria-disabled={!step2Valid}
                  onClick={handleNextStep}
                  className={`w-full sm:w-auto px-5 sm:px-6 py-2.5 rounded-lg text-sm font-semibold inline-flex items-center justify-center gap-2 text-center transition-colors ${
                    step2Valid
                      ? 'bg-[#0088FF] text-white hover:bg-[#0073DB]'
                      : 'bg-white/10 text-slate-400 hover:bg-white/15 cursor-not-allowed'
                  }`}
                >
                  <span>Next: Choose Payment Method</span>
                  <ArrowRight className="w-2.5 h-2.5 shrink-0" />
                </button>
              </div>
            </div>
          </section>
        )}

        {/* STEP 3: Choose Payment Method */}
        {currentStep === 3 && (
          <section className="bg-[#12161E] border border-white/10 rounded-xl p-4 sm:p-8 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-xl font-semibold text-white">
                  3. Choose Payment Method
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Select a payment method to proceed to your final Order Summary.
                </p>
              </div>
              <span className="text-xs text-slate-400">
                GCash · BPI · Cash on Delivery · Cash Payment
              </span>
            </div>

            {methods.length === 0 ? (
              <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-sm text-red-200">
                No payment methods are currently enabled. Please contact store support.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {methods.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setPaymentMethod(m.id);
                      setStepError('');
                      setAttemptedNext(false);
                    }}
                    className={`p-4 rounded-lg border text-left transition-colors ${
                      paymentMethod === m.id
                        ? 'border-[#0088FF] bg-[#0088FF]/10'
                        : attemptedNext && !paymentMethod
                        ? 'border-red-500/50 bg-[#0B0E14] hover:border-red-400'
                        : 'border-white/12 bg-[#0B0E14] hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      {m.id === 'GCash' && <Smartphone className="w-3 h-3 text-[#0088FF]" />}
                      {m.id === 'BPI' && <Landmark className="w-3 h-3 text-rose-400" />}
                      {m.id === 'Cash on Delivery' && <Truck className="w-3 h-3 text-emerald-400" />}
                      {m.id === 'Cash Payment' && <Banknote className="w-3 h-3 text-amber-400" />}
                      <p className="text-sm font-semibold text-white">{m.label}</p>
                    </div>
                    <p className="text-xs text-slate-400 mt-1.5">{m.detail}</p>
                  </button>
                ))}
              </div>
            )}

            {/* Direct Admin GCash QR Code & Account Panel */}
            {paymentMethod === 'GCash' && !usePayMongoGcash && (
              <div className="p-4 rounded-xl bg-[#0B0E14] border border-[#0088FF]/35 flex flex-col sm:flex-row gap-4 items-start">
                <div className="w-40 h-40 rounded-xl bg-white p-2 border border-white/20 shrink-0 flex items-center justify-center overflow-hidden mx-auto sm:mx-0">
                  {settings.gcash_qr_url ? (
                    <ProductImage
                      src={settings.gcash_qr_url}
                      alt="Store GCash QR Code"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="text-center text-slate-500 px-2">
                      <QrCode className="w-5 h-5 mx-auto mb-1 text-slate-400" />
                      <span className="text-[11px] block">GCash QR Ready via Store</span>
                    </div>
                  )}
                </div>
                <div className="flex-1 w-full space-y-2.5 text-xs">
                  <div>
                    <p className="text-sm font-semibold text-white">Pay via Admin GCash Account</p>
                    <p className="text-slate-400 mt-0.5">
                      {settings.gcash_instructions ||
                        'Scan the GCash QR code or send the exact total to our GCash number, then enter your Reference No. below.'}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-lg bg-[#12161E] border border-white/10">
                    <div>
                      <span className="text-slate-400 block">GCash Account Name</span>
                      <span className="text-white font-semibold">
                        {settings.gcash_account_name || settings.store_name || 'DAVAO TECH BARGAIN'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">GCash Number</span>
                      <span className="text-emerald-400 font-mono font-semibold">
                        {settings.gcash_account_number || settings.store_phone || 'Confirm with Store'}
                      </span>
                    </div>
                  </div>
                  <div>
                    <label className="block text-slate-300 mb-1">
                      GCash Reference No. (Optional — enter after sending)
                    </label>
                    <input
                      type="text"
                      value={paymentReference}
                      onChange={(e) => setPaymentReference(e.target.value)}
                      placeholder="e.g. 1234 567 890123"
                      className="w-full bg-[#12161E] border border-white/15 rounded-lg px-3 py-2 text-xs text-white font-mono"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Direct Store BPI QR Code & Bank Account Panel */}
            {paymentMethod === 'BPI' && (
              <div className="p-4 rounded-xl bg-[#0B0E14] border border-rose-500/35 flex flex-col sm:flex-row gap-4 items-start">
                <div className="w-40 h-40 rounded-xl bg-white p-2 border border-white/20 shrink-0 flex items-center justify-center overflow-hidden mx-auto sm:mx-0">
                  {settings.bpi_qr_url ? (
                    <ProductImage
                      src={settings.bpi_qr_url}
                      alt="Store BPI QR Code"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="text-center text-slate-500 px-2">
                      <QrCode className="w-5 h-5 mx-auto mb-1 text-slate-400" />
                      <span className="text-[11px] block">BPI QR Ready via Store</span>
                    </div>
                  )}
                </div>
                <div className="flex-1 w-full space-y-2.5 text-xs">
                  <div>
                    <p className="text-sm font-semibold text-white">Pay via Store BPI Account</p>
                    <p className="text-slate-400 mt-0.5">
                      {settings.bpi_instructions ||
                        'Scan the BPI QR code or transfer the exact total to our BPI account, then enter your Reference No. below.'}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-lg bg-[#12161E] border border-white/10">
                    <div>
                      <span className="text-slate-400 block">BPI Account Name</span>
                      <span className="text-white font-semibold">
                        {settings.bpi_account_name || settings.store_name || 'DAVAO TECH BARGAIN'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">BPI Account Number</span>
                      <span className="text-rose-300 font-mono font-semibold">
                        {settings.bpi_account_number || 'Confirm with Store'}
                      </span>
                    </div>
                  </div>
                  <div>
                    <label className="block text-slate-300 mb-1">
                      BPI Reference / Confirmation No. (Optional)
                    </label>
                    <input
                      type="text"
                      value={paymentReference}
                      onChange={(e) => setPaymentReference(e.target.value)}
                      placeholder="e.g. BPI reference number"
                      className="w-full bg-[#12161E] border border-white/15 rounded-lg px-3 py-2 text-xs text-white font-mono"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Cash on Delivery Info */}
            {paymentMethod === 'Cash on Delivery' && (
              <div className="p-4 rounded-xl bg-[#0B0E14] border border-emerald-500/35 flex items-start gap-3 text-xs">
                <Truck className="w-3 h-3 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-white">Cash on Delivery (COD)</p>
                  <p className="text-slate-400 mt-0.5">
                    Please prepare <strong className="text-white">{formatPHP(totalCentavos)}</strong> in cash to pay the courier upon delivery.
                  </p>
                </div>
              </div>
            )}

            {/* Cash Payment Info */}
            {paymentMethod === 'Cash Payment' && (
              <div className="p-4 rounded-xl bg-[#0B0E14] border border-amber-500/35 flex items-start gap-3 text-xs">
                <Banknote className="w-3 h-3 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-white">Cash Payment</p>
                  <p className="text-slate-400 mt-0.5">
                    Please prepare <strong className="text-white">{formatPHP(totalCentavos)}</strong> in cash to pay at{' '}
                    {fulfillmentMethod === 'pickup'
                      ? /^https?:\/\//i.test(settings.store_address || '')
                        ? 'CIRCUIT ENTHUSIAST COMPUTER STORE LOCATION'
                        : settings.store_address || 'our Davao Store Pick-Up Counter'
                      : 'order handover'}
                    .
                  </p>
                </div>
              </div>
            )}

            <div className="pt-4 border-t border-white/10 flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => goToStep(2)}
                className="w-full sm:w-auto px-4 py-2.5 rounded-lg border border-white/15 text-sm font-medium text-slate-200 hover:bg-white/5 inline-flex items-center justify-center gap-2 text-center"
              >
                <ArrowLeft className="w-2.5 h-2.5 shrink-0" />
                <span>Back to Details</span>
              </button>
              <button
                type="button"
                aria-disabled={!step3Valid}
                onClick={handleNextStep}
                className={`w-full sm:w-auto px-5 sm:px-6 py-2.5 rounded-lg text-sm font-semibold inline-flex items-center justify-center gap-2 text-center transition-colors ${
                  step3Valid
                    ? 'bg-[#0088FF] text-white hover:bg-[#0073DB]'
                    : 'bg-white/10 text-slate-400 hover:bg-white/15 cursor-not-allowed'
                }`}
              >
                <span>Next: Review Order Summary</span>
                <ArrowRight className="w-2.5 h-2.5 shrink-0" />
              </button>
            </div>
          </section>
        )}

        {/* STEP 4: Final Order Summary & Confirm */}
        {currentStep === 4 && (
          <section className="bg-[#12161E] border border-white/10 rounded-xl p-4 sm:p-8 space-y-6">
            <div className="flex items-center justify-between gap-2 pb-4 border-b border-white/10">
              <div>
                <h2 className="font-display text-xl font-semibold text-white">
                  4. Order Summary & Confirmation
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Review your fulfillment option, contact details, payment method, and items before confirming.
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                {totalItemCount} {totalItemCount === 1 ? 'item' : 'items'}
              </span>
            </div>

            {/* Review Details Strip */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-4 rounded-xl bg-[#0B0E14] border border-white/10 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-300">Fulfillment Option</span>
                  <button
                    type="button"
                    onClick={() => goToStep(1)}
                    className="text-xs text-[#0088FF] hover:underline inline-flex items-center gap-1"
                  >
                    <Pencil className="w-3 h-3" />
                    Edit
                  </button>
                </div>
                <p className="text-sm font-semibold text-white inline-flex items-center gap-1.5">
                  {fulfillmentMethod === 'pickup' ? (
                    <Store className="w-2.5 h-2.5 text-[#0088FF]" />
                  ) : (
                    <Truck className="w-2.5 h-2.5 text-[#0088FF]" />
                  )}
                  {fulfillmentMethod === 'pickup' ? 'Store Pick Up' : 'Door-to-Door Delivery'}
                </p>
                <p className="text-xs text-slate-400">
                  {fulfillmentMethod === 'pickup'
                    ? /^https?:\/\//i.test(settings.store_address || '')
                      ? 'CIRCUIT ENTHUSIAST COMPUTER STORE LOCATION'
                      : settings.store_address || 'Davao City Store Counter'
                    : shippingMode === 'distance' && !deliveryQuote.isEstimated
                    ? `${deliveryQuote.zoneLabel} (~${deliveryQuote.distanceKm} km)`
                    : 'Delivered to your address'}
                </p>
              </div>

              <div className="p-4 rounded-xl bg-[#0B0E14] border border-white/10 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-300">Delivery & Contact</span>
                  <button
                    type="button"
                    onClick={() => goToStep(2)}
                    className="text-xs text-[#0088FF] hover:underline inline-flex items-center gap-1"
                  >
                    <Pencil className="w-3 h-3" />
                    Edit
                  </button>
                </div>
                <p className="text-sm font-semibold text-white truncate">{customerName}</p>
                <p className="text-xs text-slate-400 truncate">
                  {customerPhone} · {customerEmail}
                </p>
                {fulfillmentMethod === 'delivery' && (
                  <>
                    <p className="text-xs text-slate-300 leading-relaxed">
                      {shippingAddress}, {city}, {province} {postalCode}
                    </p>
                    {detectedLandmark && (
                      <p className="text-[11px] text-[#4ADE80] inline-flex items-center gap-1">
                        <Landmark className="w-3 h-3 shrink-0" />
                        {detectedLandmark}
                      </p>
                    )}
                  </>
                )}
                {orderNotes.trim() && (
                  <p className="text-[11px] text-slate-400 italic">Note: {orderNotes.trim()}</p>
                )}
              </div>

              <div className="p-4 rounded-xl bg-[#0B0E14] border border-white/10 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-300">Payment Method</span>
                  <button
                    type="button"
                    onClick={() => goToStep(3)}
                    className="text-xs text-[#0088FF] hover:underline inline-flex items-center gap-1"
                  >
                    <Pencil className="w-3 h-3" />
                    Edit
                  </button>
                </div>
                <p className="text-sm font-semibold text-white">{paymentMethod}</p>
                {paymentReference.trim() && (
                  <p className="text-xs font-mono text-emerald-400">
                    Ref #: {paymentReference.trim()}
                  </p>
                )}
                <p className="text-xs text-slate-400">
                  {usePayMongoGcash
                    ? 'Redirect to PayMongo checkout after confirming.'
                    : paymentMethod === 'GCash' || paymentMethod === 'BPI'
                    ? 'Direct store account transfer / QR confirmation.'
                    : 'Cash settlement upon order receipt.'}
                </p>
              </div>
            </div>

            {/* Cart Items List */}
            <div className="space-y-3">
              {cart.map((item) => (
                <div
                  key={`${item.product_id}-${item.variant_id ?? 'base'}`}
                  className="p-3.5 rounded-lg bg-[#0B0E14] border border-white/8 space-y-2.5 text-sm"
                >
                  <div className="flex justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-white font-medium truncate">{item.product_name}</p>
                      <p className="text-xs text-slate-400 font-mono">
                        {item.sku} · {formatPHP(item.unit_price_centavos)} each
                      </p>
                    </div>
                    <span className="font-mono tabular-nums font-semibold text-white shrink-0">
                      {formatPHP(item.unit_price_centavos * item.quantity)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-white/8">
                    <div className="flex items-center gap-2">
                      <div className="inline-flex items-center border border-white/15 rounded-md bg-[#12161E]">
                        <button
                          type="button"
                          onClick={() =>
                            updateCartQty(item.product_id, item.variant_id, item.quantity - 1)
                          }
                          aria-label={`Decrease quantity for ${item.product_name}`}
                          className="p-1.5 text-slate-300 hover:text-white"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="px-2.5 min-w-[2rem] text-center text-xs font-mono tabular-nums text-white">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            updateCartQty(item.product_id, item.variant_id, item.quantity + 1)
                          }
                          disabled={item.quantity >= item.stock_qty}
                          aria-label={`Increase quantity for ${item.product_name}`}
                          className="p-1.5 text-slate-300 hover:text-white disabled:opacity-35 disabled:cursor-not-allowed"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        {item.stock_qty > 0 ? `Stock left: ${item.stock_qty}` : 'Out of stock'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeFromCart(item.product_id, item.variant_id)}
                      aria-label={`Remove ${item.product_name}`}
                      className="text-xs text-slate-400 hover:text-red-400 inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3 h-3" />
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Totals Breakdown */}
            <div className="space-y-2 text-sm border-t border-white/10 pt-4">
              {fulfillmentMethod === 'delivery' && shippingMode !== 'free' && threshold > 0 && (
                <div className="space-y-1.5 pb-2 border-b border-white/8">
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
              <div className="flex justify-between text-slate-300">
                <span>Subtotal</span>
                <span className="font-mono tabular-nums text-white">{formatPHP(subtotalCentavos)}</span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Fulfillment</span>
                <span className="text-white font-medium text-right">
                  {fulfillmentMethod === 'pickup'
                    ? 'Store Pick Up'
                    : shippingMode === 'distance' && !deliveryQuote.isEstimated
                    ? `${deliveryQuote.zoneLabel} (~${deliveryQuote.distanceKm} km)`
                    : 'Door-to-Door Delivery'}
                </span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Shipping Fee</span>
                <span className="font-mono tabular-nums text-white text-right">
                  {fulfillmentMethod === 'pickup' ? (
                    '₱0.00 (Store Pick Up)'
                  ) : shippingMode === 'free' ? (
                    <span className="text-emerald-400">₱0.00 (No Shipping Fee)</span>
                  ) : qualifiesFreeDelivery && shippingQuote.originalFeeCentavos > 0 ? (
                    <>
                      <span className="line-through text-slate-500 mr-1.5">
                        {formatPHP(shippingQuote.originalFeeCentavos)}
                      </span>
                      <span className="text-emerald-400">₱0.00 (Free)</span>
                    </>
                  ) : shippingQuote.isEstimated ? (
                    `From ${formatPHP(shippingQuote.originalFeeCentavos)} (Auto)`
                  ) : (
                    formatPHP(shippingFeeCentavos)
                  )}
                </span>
              </div>
              {fulfillmentMethod === 'delivery' && shippingMode === 'distance' && !deliveryQuote.isEstimated && (
                <p className="text-[11px] text-slate-400 text-right">
                  {deliveryQuote.courierName} · Est. {deliveryQuote.etaText}
                </p>
              )}
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-base font-bold text-white pt-3 border-t border-white/10">
                <span>Total Amount</span>
                <span className="font-mono tabular-nums text-[#0088FF] text-xl sm:text-2xl">
                  {formatPHP(totalCentavos)}
                </span>
              </div>
            </div>

            <div className="rounded-lg border border-white/10 bg-[#0B0E14] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              {firebaseUser?.emailVerified ? (
                <span className="text-emerald-300">
                  Cloud Sync active ({firebaseUser.email}) — order & live map sync across devices.
                </span>
              ) : (
                <>
                  <span className="text-slate-300">
                    Optional: Connect Google to save this order & live tracking to your Cloud Account.
                  </span>
                  <button
                    type="button"
                    disabled={googleSyncBusy}
                    onClick={async () => {
                      setGoogleSyncBusy(true);
                      try {
                        const u = await loginWithGoogle();
                        if (!customerEmail.trim() && u.email) setCustomerEmail(u.email);
                        if (!customerName.trim() && u.displayName) setCustomerName(u.displayName);
                        notify('Google Cloud Sync connected for this order.', 'success');
                      } catch (err: unknown) {
                        notify(
                          err instanceof Error ? err.message : 'Google sign-in cancelled.',
                          'info'
                        );
                      } finally {
                        setGoogleSyncBusy(false);
                      }
                    }}
                    className="px-3 py-1 rounded-md border border-[#0088FF]/50 text-[#0088FF] hover:bg-[#0088FF]/10 font-medium whitespace-nowrap disabled:opacity-50"
                  >
                    {googleSyncBusy ? 'Connecting...' : 'Connect Google Sync'}
                  </button>
                </>
              )}
            </div>

            <div className="pt-4 border-t border-white/10 flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => goToStep(3)}
                className="w-full sm:w-auto px-4 py-3 rounded-lg border border-white/15 text-sm font-medium text-slate-200 hover:bg-white/5 inline-flex items-center justify-center gap-2 text-center"
              >
                <ArrowLeft className="w-2.5 h-2.5 shrink-0" />
                <span>Back to Payment</span>
              </button>
              <button
                type="submit"
                disabled={submitting || methods.length === 0 || !step2Valid || !step3Valid}
                className="w-full sm:w-auto px-5 sm:px-8 py-3 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB] disabled:opacity-50 inline-flex items-center justify-center gap-2 text-center"
              >
                <CreditCard className="w-3 h-3 shrink-0" />
                <span>
                  {submitting
                    ? 'Processing Order...'
                    : usePayMongoGcash
                    ? 'Proceed to PayMongo (GCash)'
                    : paymentMethod === 'Cash on Delivery' || paymentMethod === 'Cash Payment'
                    ? `Confirm & Place Order (${paymentMethod})`
                    : `Confirm Order (${paymentMethod})`}
                </span>
              </button>
            </div>
          </section>
        )}
      </form>
    </div>
  );
}

export function PayMongoSandboxPage({ sessionId }: { sessionId: string }) {
  const { navigate, notify } = useApp();
  const [session, setSession] = useState<{
    checkout_session_id: string;
    transaction_ref: string;
    payment_method: string;
    amount_centavos: number;
    status: string;
    order_number: string;
    customer_name: string;
    customer_email: string;
    subtotal_centavos: number;
    discount_centavos: number;
    shipping_fee_centavos: number;
    shipping_method?: string;
  } | null>(null);
  const [processing, setProcessing] = useState(false);

  useEffect(() => {
    apiFetch<typeof session>(`/api/payments/sandbox/${encodeURIComponent(sessionId)}`)
      .then(setSession)
      .catch(() => setSession(null));
  }, [sessionId]);

  const triggerOutcome = async (outcome: 'paid' | 'failed' | 'cancelled') => {
    setProcessing(true);
    try {
      const res = await apiFetch<{ orderNumber: string }>(
        `/api/payments/sandbox/${encodeURIComponent(sessionId)}/complete`,
        {
          method: 'POST',
          body: JSON.stringify({ outcome }),
        }
      );
      if (outcome === 'failed' || outcome === 'cancelled') {
        restoreLocalCheckoutStockDeductions(res.orderNumber);
        window.dispatchEvent(new CustomEvent('dtb:stock-updated'));
      }
      broadcastLiveSync(['inventory', 'products', 'orders', 'payments'], 'store');
      navigate(`/order-confirmation/${encodeURIComponent(res.orderNumber)}`);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Simulation failed.', 'error');
    } finally {
      setProcessing(false);
    }
  };

  if (!session) {
    return (
      <div className="max-w-lg mx-auto px-4 py-20 text-center text-slate-300">
        Loading PayMongo Sandbox Checkout Session...
      </div>
    );
  }

  return (
    <div className="max-w-lg mx-auto px-4 py-14">
      <div className="bg-[#12161E] border border-[#0088FF]/40 rounded-xl p-8 space-y-6">
        <div className="space-y-1">
          <p className="text-xs font-mono text-[#0088FF]">
            PayMongo Sandbox Checkout Simulator · Simulated Test Transaction
          </p>
          <h1 className="font-display text-2xl font-bold text-white">
            Authorize {session.payment_method} Payment
          </h1>
        </div>

        <div className="bg-[#0B0E14] border border-white/10 rounded-lg p-4 space-y-2 text-sm">
          <div className="flex justify-between">
            <span className="text-slate-400">Merchant</span>
            <span className="text-white font-medium">DAVAO TECH BARGAIN</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">Order Reference</span>
            <span className="font-mono text-white">{session.order_number}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">Fulfillment</span>
            <span className="text-white">{session.shipping_method || 'Door-to-Door Delivery'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">Session ID</span>
            <span className="font-mono text-xs text-slate-300">{session.checkout_session_id}</span>
          </div>
          <div className="flex justify-between pt-2 border-t border-white/10">
            <span className="text-slate-400">Subtotal</span>
            <span className="font-mono tabular-nums text-white">{formatPHP(session.subtotal_centavos)}</span>
          </div>
          {session.discount_centavos > 0 && (
            <div className="flex justify-between text-emerald-400">
              <span>Discount</span>
              <span className="font-mono tabular-nums">-{formatPHP(session.discount_centavos)}</span>
            </div>
          )}
          <div className="flex justify-between">
            <span className="text-slate-400">Shipping Fee</span>
            <span className="font-mono tabular-nums text-white">
              {session.shipping_method === 'Store Pick Up'
                ? '₱0.00 (Store Pick Up)'
                : session.shipping_fee_centavos === 0
                ? '₱0.00 (Free Shipping)'
                : formatPHP(session.shipping_fee_centavos)}
            </span>
          </div>
          <div className="flex justify-between pt-2 border-t border-white/10">
            <span className="text-slate-300 font-medium">Amount Due</span>
            <span className="font-mono text-lg font-bold tabular-nums text-[#0088FF]">
              {formatPHP(session.amount_centavos)}
            </span>
          </div>
        </div>

        <p className="text-xs text-slate-400 leading-relaxed">
          Development mode notice: LIVE PayMongo secret keys are not configured in environment variables yet. Completing payment below emits a cryptographically signed webhook event to verify inventory deduction and order confirmation.
        </p>

        <div className="space-y-2.5">
          <button
            onClick={() => triggerOutcome('paid')}
            disabled={processing}
            className="w-full py-3 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB] disabled:opacity-50"
          >
            Complete Payment ({session.payment_method})
          </button>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
            <button
              onClick={() => triggerOutcome('failed')}
              disabled={processing}
              className="py-2.5 rounded-lg border border-red-500/40 text-red-300 text-xs font-medium hover:bg-red-500/10"
            >
              Simulate Failed Payment
            </button>
            <button
              onClick={() => triggerOutcome('cancelled')}
              disabled={processing}
              className="py-2.5 rounded-lg border border-white/15 text-slate-300 text-xs font-medium hover:bg-white/5"
            >
              Cancel Payment
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function OrderConfirmationPage({ orderNumber }: { orderNumber: string }) {
  const { navigate, settings, notify } = useApp();
  const { firebaseUser, loginWithGoogle, syncOrderToCloud, fetchCloudOrderTrackingOnce } =
    useFirebase();
  const [data, setData] = useState<{
    order: Record<string, unknown>;
    items: Record<string, unknown>[];
    payment: Record<string, unknown> | null;
  } | null>(null);
  const [verifying, setVerifying] = useState(true);

  useEffect(() => {
    rememberTrackedOrderNumber(orderNumber);
    setVerifying(true);
    let cancelled = false;

    const loadOrder = async () => {
      try {
        await apiFetch(`/api/payments/verify-order/${encodeURIComponent(orderNumber)}?soft=1`, {
          method: 'POST',
        }).catch(() => {});

        const res = await apiFetch<TrackingRecordPayload & { found?: boolean }>(
          `/api/orders/track/${encodeURIComponent(orderNumber)}?soft=1`
        );
        if (!cancelled && res && res.found !== false && res.order) {
          saveTrackedOrderSnapshot(res);
          setData(res);
          return;
        }
      } catch {
        // Fall through to Firestore / local cache
      }

      const cached = getCachedTrackedOrder(orderNumber);
      const cloudRec = await fetchCloudOrderTrackingOnce(orderNumber).catch(() => null);
      if (cancelled) return;

      if (cloudRec) {
        const merged = cloudTrackingToPayload(cloudRec, cached);
        saveTrackedOrderSnapshot(merged);
        setData(merged);
      } else if (cached) {
        setData(cached);
      } else {
        setData(null);
      }
    };

    void loadOrder().finally(() => {
      if (!cancelled) setVerifying(false);
    });

    return () => {
      cancelled = true;
    };
  }, [orderNumber, fetchCloudOrderTrackingOnce]);

  if (verifying) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-20 text-center text-slate-300">
        Loading order & payment status...
      </div>
    );
  }

  if (!data) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 text-center space-y-4">
        <h1 className="font-display text-2xl font-bold text-white">Order Reference Recorded</h1>
        <p className="text-sm text-slate-400">
          Reference <strong className="font-mono text-white">{orderNumber}</strong> is queued. Open Live Order Tracking to check delivery updates.
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <button
            onClick={() => navigate(`/track/${encodeURIComponent(orderNumber)}`)}
            className="px-5 py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold"
          >
            Open Live Order Tracking
          </button>
          <button
            onClick={() => navigate('/shop')}
            className="px-5 py-2.5 rounded-lg border border-white/15 text-slate-200 text-sm"
          >
            Back to Shop
          </button>
        </div>
      </div>
    );
  }

  const order = data.order;
  const paymentMethod = String(data.payment?.payment_method || '');
  const isCashOrder = paymentMethod === 'Cash on Delivery' || paymentMethod === 'Cash Payment';
  const isDirectQr = data.payment?.provider === 'Store Direct QR';
  const isPaid = order.payment_status === 'Paid';
  let meta: { paymentReference?: string } = {};
  try {
    meta = JSON.parse(String(data.payment?.raw_metadata_json || '{}'));
  } catch {
    meta = {};
  }

  return (
    <div className="max-w-3xl mx-auto px-4 py-12 space-y-6">
      <div className="bg-[#12161E] border border-white/12 rounded-xl p-8 space-y-6">
        <div className="flex items-start gap-4">
          {isPaid || isCashOrder ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          ) : order.payment_status === 'Pending' ? (
            <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          ) : (
            <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
          )}
          <div>
            <p className="text-xs font-mono text-slate-400">
              Order {String(order.order_number)}
              {Number(order.is_simulated) === 1 ? ' · Simulated Test Transaction' : ''}
            </p>
            <h1 className="font-display text-2xl font-bold text-white mt-1">
              {isPaid
                ? 'Payment Verified & Order Confirmed'
                : isCashOrder
                ? `Order Confirmed (${paymentMethod})`
                : isDirectQr
                ? `Order Placed — ${paymentMethod} Verification Pending`
                : order.payment_status === 'Pending'
                ? 'Awaiting Payment Verification'
                : `Payment ${String(order.payment_status)}`}
            </h1>
            <p className="text-sm text-slate-300 mt-1">
              Fulfillment: <strong className="text-white">{String(order.shipping_method || 'Door-to-Door Delivery')}</strong> ·{' '}
              Method: <strong className="text-white">{paymentMethod || 'Online'}</strong> ·{' '}
              Payment: <strong className="text-white">{String(order.payment_status)}</strong> ·{' '}
              Order Status: <strong className="text-white">{String(order.order_status)}</strong>
            </p>
            {meta.paymentReference && (
              <p className="text-xs font-mono text-emerald-400 mt-1">
                Submitted Reference #: {meta.paymentReference}
              </p>
            )}
          </div>
        </div>

        {!isPaid && isDirectQr && (paymentMethod === 'GCash' || paymentMethod === 'BPI') && (
          <div className="p-4 rounded-xl bg-[#0B0E14] border border-[#0088FF]/30 flex flex-col sm:flex-row gap-4 items-center">
            {(paymentMethod === 'GCash' ? settings.gcash_qr_url : settings.bpi_qr_url) && (
              <div className="w-32 h-32 rounded-lg bg-white p-1.5 shrink-0 flex items-center justify-center overflow-hidden">
                <ProductImage
                  src={paymentMethod === 'GCash' ? settings.gcash_qr_url : settings.bpi_qr_url}
                  alt={`${paymentMethod} QR Code`}
                  className="w-full h-full object-contain"
                />
              </div>
            )}
            <div className="text-xs space-y-1">
              <p className="text-sm font-semibold text-white">
                {paymentMethod} Store Payment Details
              </p>
              <p className="text-slate-300">
                Account Name:{' '}
                <strong className="text-white">
                  {paymentMethod === 'GCash'
                    ? settings.gcash_account_name || settings.store_name || 'DAVAO TECH BARGAIN'
                    : settings.bpi_account_name || settings.store_name || 'DAVAO TECH BARGAIN'}
                </strong>
              </p>
              <p className="text-slate-300 font-mono">
                {paymentMethod === 'GCash' ? 'GCash Number: ' : 'BPI Account #: '}
                <strong className="text-emerald-400">
                  {paymentMethod === 'GCash'
                    ? settings.gcash_account_number || settings.store_phone || 'Confirm with Store'
                    : settings.bpi_account_number || 'Confirm with Store'}
                </strong>
              </p>
              <p className="text-slate-400">
                Our staff/admin will verify your {paymentMethod} payment shortly.
              </p>
            </div>
          </div>
        )}

        <div className="border-t border-white/10 pt-5 space-y-3">
          {data.items.map((item) => (
            <div key={String(item.id)} className="flex justify-between text-sm">
              <span className="text-slate-200">
                {String(item.product_name)} × {String(item.quantity)}
              </span>
              <span className="font-mono tabular-nums text-white">
                {formatPHP(Number(item.line_total_centavos))}
              </span>
            </div>
          ))}
          <div className="space-y-2 pt-3 border-t border-white/10 text-sm">
            <div className="flex justify-between text-slate-300">
              <span>Subtotal</span>
              <span className="font-mono tabular-nums text-white">
                {formatPHP(Number(order.subtotal_centavos))}
              </span>
            </div>
            {Number(order.discount_centavos) > 0 && (
              <div className="flex justify-between text-emerald-400">
                <span>Discount{order.coupon_code ? ` (${String(order.coupon_code)})` : ''}</span>
                <span className="font-mono tabular-nums">
                  -{formatPHP(Number(order.discount_centavos))}
                </span>
              </div>
            )}
            <div className="flex justify-between text-slate-300">
              <span>Shipping Fee</span>
              <span className="font-mono tabular-nums text-white">
                {String(order.shipping_method) === 'Store Pick Up'
                  ? '₱0.00 (Store Pick Up)'
                  : Number(order.shipping_fee_centavos) === 0
                  ? '₱0.00 (Free Shipping)'
                  : formatPHP(Number(order.shipping_fee_centavos))}
              </span>
            </div>
            <div className="flex justify-between text-base font-bold text-white pt-3 border-t border-white/10">
              <span>Total</span>
              <span className="font-mono tabular-nums text-[#0088FF]">
                {formatPHP(Number(order.total_centavos))}
              </span>
            </div>
          </div>
        </div>

        <PushNotificationControl
          audience="customer"
          orderNumber={String(order.order_number)}
          variant="banner"
        />

        {!firebaseUser?.emailVerified && (
          <div className="p-3.5 rounded-xl bg-[#0B0E14] border border-[#0088FF]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <p className="text-slate-300">
              Connect Google to sync this order to Cloud DB so you can track it live from any phone or device.
            </p>
            <button
              type="button"
              onClick={async () => {
                try {
                  const u = await loginWithGoogle();
                  if (u.emailVerified) {
                    await syncOrderToCloud(
                      {
                        ...order,
                        payment_method: paymentMethod,
                        items: data.items,
                      },
                      u
                    );
                    notify('Order synced to Cloud DB for live tracking!', 'success');
                  }
                } catch (err: unknown) {
                  notify(
                    err instanceof Error ? err.message : 'Google sync cancelled.',
                    'info'
                  );
                }
              }}
              className="px-3.5 py-2 rounded-lg bg-[#0088FF]/15 border border-[#0088FF]/45 text-[#60A5FA] hover:bg-[#0088FF]/25 font-semibold shrink-0"
            >
              Sync Order to Google Cloud
            </button>
          </div>
        )}

        <div className="flex flex-col sm:flex-row flex-wrap gap-3 pt-2">
          <button
            onClick={() => navigate(`/track/${encodeURIComponent(String(order.order_number))}`)}
            className="w-full sm:w-auto px-5 py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB]"
          >
            Track Order Timeline
          </button>
          <button
            onClick={() =>
              downloadOrderInvoicePDF(
                Object.assign({}, order, { items: data.items }) as unknown as Parameters<
                  typeof downloadOrderInvoicePDF
                >[0]
              )
            }
            className="w-full sm:w-auto px-4 py-2.5 rounded-lg border border-white/15 text-sm font-medium text-slate-200 hover:bg-white/5 inline-flex items-center justify-center gap-2"
          >
            <Download className="w-2.5 h-2.5" />
            Download Invoice PDF
          </button>
        </div>
      </div>
    </div>
  );
}

const TIMELINE_STEPS: OrderStatus[] = [
  'Pending Payment',
  'Paid',
  'Processing',
  'Preparing Order',
  'Ready for Pickup',
  'Shipped',
  'Out for Delivery',
  'Delivered',
];

export function OrderTrackingPage({ initialOrderNumber }: { initialOrderNumber?: string }) {
  const { navigate, user } = useApp();
  const {
    subscribeCloudOrderTracking,
    fetchCloudOrderTrackingOnce,
  } = useFirebase();
  const [lookupInput, setLookupInput] = useState(initialOrderNumber || '');
  const [myOrders, setMyOrders] = useState<TrackedOrderSummary[]>([]);
  const [record, setRecord] = useState<TrackingRecordPayload | null>(null);
  const [loadingAuto, setLoadingAuto] = useState(true);
  const [showManualLookup, setShowManualLookup] = useState(false);
  const [error, setError] = useState('');

  const fetchOrder = useCallback(
    async (num: string) => {
      const clean = num.trim().toUpperCase();
      if (!clean) return;
      setError('');
      const cached = getCachedTrackedOrder(clean);
      try {
        const res = await apiFetch<TrackingRecordPayload & { found?: boolean }>(
          `/api/orders/track/${encodeURIComponent(clean)}?soft=1`
        );
        if (res && res.found !== false && res.order) {
          saveTrackedOrderSnapshot(res);
          setRecord(res);
          setLookupInput(clean);
          return;
        }
      } catch {
        // Fall through to Firestore / cache
      }

      const cloudRec = await fetchCloudOrderTrackingOnce(clean).catch(() => null);
      if (cloudRec) {
        const merged = cloudTrackingToPayload(cloudRec, cached);
        saveTrackedOrderSnapshot(merged);
        setRecord(merged);
        setLookupInput(clean);
        setError('');
        return;
      }

      if (cached) {
        setRecord(cached);
        setLookupInput(clean);
        setError('');
        return;
      }

      setRecord(null);
      setError('Order not found. Check your order reference number.');
    },
    [fetchCloudOrderTrackingOnce]
  );

  const loadAutoTracking = useCallback(
    async (silent = false) => {
      if (!silent) setLoadingAuto(true);
      const cachedList = getTrackedOrdersCache();
      try {
        const auto = await apiFetch<{
          orders: TrackedOrderSummary[];
          activeTracking: TrackingRecordPayload | null;
        }>('/api/orders/track-auto', {
          method: 'POST',
          body: JSON.stringify({ recentOrderNumbers: getTrackedOrderNumbers() }),
        });

        const serverOrders = Array.isArray(auto.orders) ? auto.orders : [];
        if (auto.activeTracking) {
          saveTrackedOrderSnapshot(auto.activeTracking);
        }

        const mergedOrders = [...serverOrders];
        for (const cachedEntry of cachedList) {
          const num = String(cachedEntry.order?.order_number || '').trim().toUpperCase();
          if (num && !mergedOrders.some((o) => o.order_number.toUpperCase() === num)) {
            mergedOrders.push(toTrackedOrderSummary(cachedEntry));
          }
        }

        // Also refresh any locally cached order numbers from Firestore orderTracking
        const cloudChecks = await Promise.all(
          mergedOrders.slice(0, 6).map((o) =>
            fetchCloudOrderTrackingOnce(o.order_number).catch(() => null)
          )
        );
        for (const cr of cloudChecks) {
          if (!cr) continue;
          const idx = mergedOrders.findIndex(
            (o) => o.order_number.toUpperCase() === cr.orderNumber.toUpperCase()
          );
          const summary = cloudOrderToSummary(cr);
          if (idx >= 0) mergedOrders[idx] = summary;
          else mergedOrders.push(summary);
        }

        setMyOrders(mergedOrders);
        if (!initialOrderNumber) {
          const resolvedTracking =
            auto.activeTracking ||
            (cloudChecks.find(Boolean)
              ? cloudTrackingToPayload(cloudChecks.find(Boolean)!, cachedList[0])
              : null) ||
            cachedList[0] ||
            null;
          if (resolvedTracking) {
            setRecord(resolvedTracking);
            setLookupInput(String(resolvedTracking.order?.order_number || ''));
            setError('');
          } else {
            setRecord(null);
          }
        }
      } catch {
        if (cachedList.length > 0) {
          setMyOrders(cachedList.map(toTrackedOrderSummary));
          if (!initialOrderNumber) {
            setRecord(cachedList[0]);
            setLookupInput(String(cachedList[0].order?.order_number || ''));
            setError('');
          }
        }
      } finally {
        if (!silent) setLoadingAuto(false);
      }
    },
    [initialOrderNumber, fetchCloudOrderTrackingOnce]
  );

  useEffect(() => {
    if (initialOrderNumber) {
      setLookupInput(initialOrderNumber);
      void Promise.all([fetchOrder(initialOrderNumber), loadAutoTracking(true)]).finally(() =>
        setLoadingAuto(false)
      );
    } else {
      void loadAutoTracking(false);
    }
  }, [initialOrderNumber, user?.id, fetchOrder, loadAutoTracking]);

  // Real-time Firestore live telemetry listener (Grab-style live movement across devices!)
  const trackedOrderNumber = String(record?.order?.order_number || initialOrderNumber || '')
    .trim()
    .toUpperCase();

  useEffect(() => {
    if (!trackedOrderNumber || trackedOrderNumber.length < 4) return;
    const unsubscribe = subscribeCloudOrderTracking(trackedOrderNumber, (cloudTrack) => {
      if (!cloudTrack) return;
      setRecord((prev) => {
        const cached = getCachedTrackedOrder(trackedOrderNumber);
        const merged = cloudTrackingToPayload(cloudTrack, prev || cached);
        saveTrackedOrderSnapshot(merged);
        return merged;
      });
      setMyOrders((prev) => {
        const summary = cloudOrderToSummary(cloudTrack);
        const idx = prev.findIndex(
          (o) => o.order_number.toUpperCase() === cloudTrack.orderNumber.toUpperCase()
        );
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = summary;
          return next;
        }
        return [summary, ...prev];
      });
      setError('');
    });
    return () => unsubscribe();
  }, [trackedOrderNumber, subscribeCloudOrderTracking]);

  useLiveSync(['orders', 'payments'], () => {
    if (trackedOrderNumber) {
      void fetchOrder(trackedOrderNumber);
    } else {
      void loadAutoTracking(true);
    }
  });

  // Fallback polling while order is actively out for delivery
  useEffect(() => {
    const activeNum = String(record?.order?.order_number || '').trim();
    const status = String(record?.order?.order_status || '');
    if (
      !activeNum ||
      status === 'Delivered' ||
      status === 'Cancelled' ||
      status === 'Refunded'
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void fetchOrder(activeNum);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [record?.order?.order_number, record?.order?.order_status, fetchOrder]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = lookupInput.trim().toUpperCase();
    if (!normalized) return;
    if (normalized === (initialOrderNumber || '').toUpperCase()) {
      void fetchOrder(normalized);
      return;
    }
    navigate(`/track/${encodeURIComponent(normalized)}`);
  };

  const currentStatus = String(record?.order?.order_status || '');
  const activeStepIdx = TIMELINE_STEPS.indexOf(currentStatus as OrderStatus);

  const isDeliveryOrder =
    Boolean(record) && String(record?.order?.shipping_method || '') !== 'Store Pick Up';

  const hasExactCustomerGps =
    record?.order?.customer_lat !== null &&
    record?.order?.customer_lat !== undefined &&
    record?.order?.customer_lng !== null &&
    record?.order?.customer_lng !== undefined &&
    Number.isFinite(Number(record.order.customer_lat)) &&
    Number.isFinite(Number(record.order.customer_lng));

  const customerCoords = record
    ? hasExactCustomerGps
      ? {
          lat: Number(record.order.customer_lat),
          lng: Number(record.order.customer_lng),
          isApproximate: false,
        }
      : (() => {
          const fb =
            record.fallbackCustomerLocation ||
            resolveFallbackLocationPoint({
              shippingAddress: String(record.order.shipping_address || ''),
              city: String(record.order.city || ''),
              province: String(record.order.province || ''),
              postalCode: String(record.order.postal_code || ''),
            });
          return {
            lat: fb.lat,
            lng: fb.lng,
            isApproximate: fb.isEstimated,
          };
        })()
    : { lat: STORE_ORIGIN.lat, lng: STORE_ORIGIN.lng, isApproximate: true };

  const hasRiderGps =
    record?.order?.rider_lat !== null &&
    record?.order?.rider_lat !== undefined &&
    record?.order?.rider_lng !== null &&
    record?.order?.rider_lng !== undefined &&
    Number.isFinite(Number(record.order.rider_lat)) &&
    Number.isFinite(Number(record.order.rider_lng));

  const riderCoords = hasRiderGps
    ? { lat: Number(record?.order?.rider_lat), lng: Number(record?.order?.rider_lng) }
    : null;

  const grabStageIndex =
    currentStatus === 'Delivered'
      ? 3
      : currentStatus === 'Out for Delivery' || currentStatus === 'Shipped'
      ? 2
      : currentStatus === 'Preparing Order' || currentStatus === 'Ready for Pickup' || currentStatus === 'Processing'
      ? 1
      : 0;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">Live Order Tracking</h1>
          <p className="text-sm text-slate-400 mt-1">
            {myOrders.length > 0 || record
              ? 'Showing your latest orders and live delivery map automatically.'
              : 'Your orders and live delivery route map appear here automatically once placed.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowManualLookup((v) => !v)}
          className="self-start sm:self-auto px-3 py-1.5 rounded-lg border border-white/15 bg-[#12161E] text-xs font-medium text-slate-200 hover:text-white hover:border-[#0088FF]/60 inline-flex items-center gap-1.5"
        >
          <Search className="w-3 h-3 text-[#0088FF]" />
          {showManualLookup ? 'Hide Reference Lookup' : 'Lookup Another Order #'}
        </button>
      </div>

      {(showManualLookup || Boolean(error)) && (
        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-2.5 h-2.5 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={lookupInput}
              onChange={(e) => setLookupInput(e.target.value)}
              placeholder="Order Number (e.g. DTB-2026-...)"
              className="w-full bg-[#12161E] border border-white/15 rounded-lg pl-10 pr-4 py-2.5 text-sm text-white uppercase font-mono"
            />
          </div>
          <button
            type="submit"
            className="w-full sm:w-auto px-6 py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB] whitespace-nowrap"
          >
            Track Order
          </button>
        </form>
      )}

      {/* Automatic Order Switcher */}
      {myOrders.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold text-slate-300 uppercase tracking-wide">
            Your Orders ({myOrders.length})
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {myOrders.map((ord) => {
              const isSelected =
                String(record?.order?.order_number || '').toUpperCase() ===
                ord.order_number.toUpperCase();
              return (
                <button
                  key={ord.order_number}
                  type="button"
                  onClick={() => {
                    if (initialOrderNumber) {
                      navigate(`/track/${encodeURIComponent(ord.order_number)}`);
                    } else {
                      void fetchOrder(ord.order_number);
                    }
                  }}
                  className={`text-left p-3 rounded-xl border transition-colors text-xs space-y-1 ${
                    isSelected
                      ? 'bg-[#101B16] border-[#00B14F] ring-1 ring-[#00B14F]/40'
                      : 'bg-[#12161E] border-white/10 hover:border-white/25'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-bold text-white break-all">{ord.order_number}</span>
                    <span
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                        ord.order_status === 'Delivered'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : ord.order_status === 'Out for Delivery'
                          ? 'bg-[#00B14F]/20 text-[#4ADE80]'
                          : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      {ord.rider_status || ord.order_status}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-slate-400 pt-0.5">
                    <span className="break-words">{ord.shipping_method}</span>
                    <span className="font-mono font-semibold text-slate-200 tabular-nums shrink-0">
                      {formatPHP(Number(ord.total_centavos))}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl border border-red-500/30 bg-red-500/10 text-sm text-red-300 flex items-center gap-2">
          <ShieldAlert className="w-2.5 h-2.5 shrink-0" />
          {error}
        </div>
      )}

      {loadingAuto && !record ? (
        <div className="bg-[#12161E] border border-white/10 rounded-xl p-10 text-center text-sm text-slate-300">
          Loading your active orders and live delivery map...
        </div>
      ) : !record ? (
        <div className="space-y-6">
          <div className="bg-[#12161E] border border-white/10 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="font-display text-lg font-bold text-white">No Recent Orders Found Yet</h2>
              <p className="text-xs text-slate-400">
                Place an order or check out as a customer and your live Grab-style tracking map will appear here automatically.
              </p>
            </div>
            <div className="flex flex-wrap gap-2 shrink-0">
              <button
                type="button"
                onClick={() => navigate('/shop')}
                className="px-4 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB]"
              >
                Shop Now
              </button>
            </div>
          </div>

          <StoreHubLocationMap subtitle="D. Suazo St., Brgy. 28-C, Poblacion District, Davao City · Store Dispatch & Pick-Up Hub" />
        </div>
      ) : (
        <div className="bg-[#12161E] border border-white/10 rounded-xl p-5 sm:p-8 space-y-6 sm:space-y-8">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-5">
            <div>
              <p className="font-mono text-xs text-slate-400">
                {String(record.order.order_number)} · Placed{' '}
                {new Date(String(record.order.created_at)).toLocaleDateString('en-PH')}
                {Number(record.order.is_simulated) === 1 ? ' · Simulated Record' : ''}
              </p>
              <h2 className="font-display text-xl font-bold text-white mt-1">
                Status: {currentStatus}
              </h2>
            </div>
            <div className="text-left sm:text-right">
              <p className="text-xs text-slate-400">
                Payment: {String(record.order.payment_status)} ({String(record.payment?.payment_method || 'Direct')})
              </p>
              <p className="font-mono text-xl font-bold tabular-nums text-[#0088FF] mt-0.5">
                {formatPHP(Number(record.order.total_centavos))}
              </p>
            </div>
          </div>

          <PushNotificationControl
            audience="customer"
            orderNumber={String(record.order.order_number)}
            variant="banner"
          />

          {currentStatus !== 'Cancelled' && currentStatus !== 'Refunded' && (
            <div className="rounded-xl border border-[#00B14F]/25 bg-[#0B0E14] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#4ADE80] inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#00B14F] animate-pulse" />
                  {isDeliveryOrder ? 'Live Delivery Progress' : 'Store Pick-Up Progress'}
                </span>
                {Boolean(record.order.rider_phone) && isDeliveryOrder && (
                  <a
                    href={`tel:${String(record.order.rider_phone)}`}
                    className="px-2.5 py-1 rounded-lg bg-[#00B14F]/15 border border-[#00B14F]/35 text-[#4ADE80] hover:bg-[#00B14F]/25 inline-flex items-center gap-1.5 font-medium"
                  >
                    <Smartphone className="w-3 h-3" />
                    Call Rider: {String(record.order.rider_phone)}
                  </a>
                )}
              </div>
              <div className="grid grid-cols-4 gap-2 text-[11px]">
                {(isDeliveryOrder
                  ? ['Confirmed', 'Preparing', 'On The Way', 'Delivered']
                  : ['Confirmed', 'Preparing', 'Ready Counter', 'Picked Up']
                ).map((label, idx) => {
                  const active = grabStageIndex >= idx;
                  return (
                    <div key={label} className="space-y-1.5">
                      <div
                        className={`h-1.5 rounded-full transition-colors ${
                          active ? 'bg-[#00B14F]' : 'bg-white/10'
                        }`}
                      />
                      <p className={`truncate font-medium ${active ? 'text-white' : 'text-slate-500'}`}>
                        {label}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {isDeliveryOrder ? (
            <GrabStyleTrackingMap
              mode="customer"
              orderNumber={String(record.order.order_number)}
              orderStatus={currentStatus}
              customerName={String(record.order.customer_name || 'Customer')}
              customerAddress={`${String(record.order.shipping_address || '')}, ${String(record.order.city || '')}, ${String(record.order.province || '')} ${String(record.order.postal_code || '')}`}
              customerPhone={String(record.order.customer_phone || '')}
              landmarkLabel={
                record.order.landmark_label
                  ? String(record.order.landmark_label)
                  : detectAddressLandmark({
                      shippingAddress: String(record.order.shipping_address || ''),
                      city: String(record.order.city || ''),
                      province: String(record.order.province || ''),
                      lat: customerCoords.lat,
                      lng: customerCoords.lng,
                    })
              }
              storeOrigin={record.storeOrigin || STORE_ORIGIN}
              customerCoords={customerCoords}
              riderCoords={riderCoords}
              riderName={record.order.rider_name ? String(record.order.rider_name) : undefined}
              riderPhone={record.order.rider_phone ? String(record.order.rider_phone) : undefined}
              riderStatus={record.order.rider_status ? String(record.order.rider_status) : undefined}
              riderUpdatedAt={record.order.rider_updated_at ? String(record.order.rider_updated_at) : null}
            />
          ) : (
            <StoreHubLocationMap
              orderNumber={String(record.order.order_number)}
              storeOrigin={record.storeOrigin || STORE_ORIGIN}
              subtitle="Store Pick-Up Counter · D. Suazo St., Brgy. 28-C, Poblacion District, Davao City"
            />
          )}

          {/* Timeline */}
          {currentStatus === 'Cancelled' || currentStatus === 'Refunded' ? (
            <div className="p-4 rounded-lg bg-red-500/10 border border-red-500/30 text-sm text-red-200">
              This order is currently marked <strong>{currentStatus}</strong>.
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {TIMELINE_STEPS.map((step, idx) => {
                const reached = activeStepIdx >= idx;
                return (
                  <div
                    key={step}
                    className={`p-3 rounded-lg border text-xs ${
                      reached
                        ? 'border-[#0088FF]/60 bg-[#0088FF]/10 text-white'
                        : 'border-white/8 bg-[#0B0E14] text-slate-500'
                    }`}
                  >
                    <p className="font-mono text-[11px] mb-1">0{idx + 1}</p>
                    <p className="font-semibold">{step}</p>
                  </div>
                );
              })}
            </div>
          )}

          {/* Shipping & Items */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t border-white/10 pt-6">
            <div className="space-y-2 text-sm">
              <h3 className="font-semibold text-white inline-flex items-center gap-2">
                {record.order.shipping_method === 'Store Pick Up' ? (
                  <Store className="w-2.5 h-2.5 text-[#0088FF]" />
                ) : (
                  <Truck className="w-2.5 h-2.5 text-[#0088FF]" />
                )}
                {record.order.shipping_method === 'Store Pick Up'
                  ? 'Store Pick-Up Details'
                  : 'Delivery Details'}
              </h3>
              <p className="text-slate-300">
                {String(record.order.customer_name)} ·{' '}
                <span className="text-xs text-[#0088FF]">
                  {String(record.order.shipping_method || 'Door-to-Door Delivery')}
                </span>
              </p>
              <p className="text-slate-400">
                {String(record.order.shipping_address)}, {String(record.order.city)},{' '}
                {String(record.order.province)} {String(record.order.postal_code)}
              </p>
              {Boolean(record.order.landmark_label) && record.order.shipping_method !== 'Store Pick Up' && (
                <p className="text-xs text-[#4ADE80] inline-flex items-center gap-1.5">
                  <Landmark className="w-2.5 h-2.5 shrink-0" />
                  Landmark: {String(record.order.landmark_label)}
                </p>
              )}
              {record.order.shipping_method !== 'Store Pick Up' && (
                <p className="text-xs font-mono text-slate-300 pt-1">
                  Carrier: {String(record.order.carrier || 'Pending assignment')} · Tracking:{' '}
                  {String(record.order.tracking_number || 'Pending')}
                  {record.order.estimated_delivery
                    ? ` · ETA: ${String(record.order.estimated_delivery)}`
                    : ''}
                </p>
              )}
            </div>

            <div className="space-y-2 text-sm">
              <h3 className="font-semibold text-white inline-flex items-center gap-2">
                <Package className="w-2.5 h-2.5 text-[#0088FF]" />
                Items Ordered
              </h3>
              {record.items.map((item) => (
                <div key={String(item.id)} className="flex justify-between text-slate-300">
                  <span>
                    {String(item.product_name)} × {String(item.quantity)}
                  </span>
                  <span className="font-mono tabular-nums text-white">
                    {formatPHP(Number(item.line_total_centavos))}
                  </span>
                </div>
              ))}
              <div className="space-y-1.5 pt-3 border-t border-white/10 text-sm">
                <div className="flex justify-between text-slate-400">
                  <span>Subtotal</span>
                  <span className="font-mono tabular-nums text-white">
                    {formatPHP(Number(record.order.subtotal_centavos))}
                  </span>
                </div>
                {Number(record.order.discount_centavos) > 0 && (
                  <div className="flex justify-between text-emerald-400">
                    <span>Discount</span>
                    <span className="font-mono tabular-nums">
                      -{formatPHP(Number(record.order.discount_centavos))}
                    </span>
                  </div>
                )}
                <div className="flex justify-between text-slate-400">
                  <span>Shipping Fee</span>
                  <span className="font-mono tabular-nums text-white">
                    {String(record.order.shipping_method) === 'Store Pick Up'
                      ? '₱0.00 (Store Pick Up)'
                      : Number(record.order.shipping_fee_centavos) === 0
                      ? '₱0.00 (Free Shipping)'
                      : formatPHP(Number(record.order.shipping_fee_centavos))}
                  </span>
                </div>
                <div className="flex justify-between font-bold text-white pt-1.5 border-t border-white/10">
                  <span>Total</span>
                  <span className="font-mono tabular-nums text-[#0088FF]">
                    {formatPHP(Number(record.order.total_centavos))}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
