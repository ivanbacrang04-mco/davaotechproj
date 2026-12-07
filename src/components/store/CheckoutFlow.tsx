import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  Lock,
  MapPin,
  Minus,
  Package,
  Plus,
  Search,
  ShieldAlert,
  Store,
  Trash2,
  Truck,
  XCircle,
} from 'lucide-react';
import { useApp, useLiveSync } from '../../context/AppContext.tsx';
import { apiFetch, downloadOrderInvoicePDF, formatPHP } from '../../lib/api.ts';
import { PushNotificationControl } from '../PWAControls.tsx';
import {
  calculateShippingQuote,
  POPULAR_CITY_SUGGESTIONS,
  POPULAR_PROVINCE_SUGGESTIONS,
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

export function CheckoutPage() {
  const { cart, updateCartQty, removeFromCart, clearCart, user, settings, navigate, notify } = useApp();
  const [addresses, setAddresses] = useState<SavedAddress[]>([]);

  const [fulfillmentMethod, setFulfillmentMethod] = useState<'pickup' | 'delivery'>('delivery');
  const [customerName, setCustomerName] = useState(user?.fullName || '');
  const [customerEmail, setCustomerEmail] = useState(user?.email || '');
  const [customerPhone, setCustomerPhone] = useState(user?.phone || '');
  const [shippingAddress, setShippingAddress] = useState('');
  const [city, setCity] = useState('');
  const [province, setProvince] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('GCash');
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

  const handleConfirmOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cart.length === 0) return;
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        orderNumber: string;
        checkoutSessionId: string;
        checkoutUrl: string;
        isSimulated: boolean;
      }>('/api/checkout', {
        method: 'POST',
        body: JSON.stringify({
          fulfillmentMethod,
          customerName,
          customerEmail,
          customerPhone,
          shippingAddress: fulfillmentMethod === 'delivery' ? shippingAddress : '',
          city: fulfillmentMethod === 'delivery' ? city : '',
          province: fulfillmentMethod === 'delivery' ? province : '',
          postalCode: fulfillmentMethod === 'delivery' ? postalCode : '',
          orderNotes,
          paymentMethod,
          items: cart.map((i) => ({
            productId: i.product_id,
            variantId: i.variant_id,
            quantity: i.quantity,
          })),
        }),
      });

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

  const methods: { id: PaymentMethod; label: string; detail: string }[] = [
    { id: 'GCash', label: 'GCash', detail: 'Instant e-wallet confirmation via PayMongo' },
    { id: 'Maya', label: 'Maya', detail: 'Pay via Maya Wallet or QR' },
    { id: 'Credit Card', label: 'Credit Card', detail: 'Visa / Mastercard secured by PayMongo' },
    { id: 'Debit Card', label: 'Debit Card', detail: '3DS-verified local & international debit' },
    { id: 'QR Ph', label: 'QR Ph', detail: 'National QR standard across PH banks' },
  ];

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <h1 className="font-display text-3xl font-bold text-white mb-2">Secure Checkout</h1>
      <p className="text-sm text-slate-400 mb-8">
        Payments are processed via PayMongo Checkout Sessions. No card details are stored on our servers.
      </p>

      <form onSubmit={handleConfirmOrder} className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-7 space-y-6">
          {/* Step 1: Pick Up vs Delivery Choice */}
          <div className="bg-[#12161E] border border-white/10 rounded-xl p-6 space-y-4">
            <div>
              <h2 className="font-display text-lg font-semibold text-white">
                1. Choose Fulfillment Option
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Select whether you want to pick up your order at our Davao store or have it delivered to your address.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setFulfillmentMethod('pickup')}
                className={`p-4 rounded-lg border text-left transition-colors ${
                  fulfillmentMethod === 'pickup'
                    ? 'border-[#0088FF] bg-[#0088FF]/12'
                    : 'border-white/12 bg-[#0B0E14] hover:border-white/25'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-sm font-semibold text-white">
                    <Store className="w-4 h-4 text-[#0088FF]" />
                    Store Pick Up
                  </span>
                  <span className="text-xs font-mono text-emerald-400">Free (₱0.00)</span>
                </div>
                <p className="text-xs text-slate-400 mt-1.5">
                  Claim in person at {settings.store_address || 'Davao City Store Counter'} once ready.
                </p>
              </button>

              <button
                type="button"
                onClick={() => setFulfillmentMethod('delivery')}
                className={`p-4 rounded-lg border text-left transition-colors ${
                  fulfillmentMethod === 'delivery'
                    ? 'border-[#0088FF] bg-[#0088FF]/12'
                    : 'border-white/12 bg-[#0B0E14] hover:border-white/25'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-sm font-semibold text-white">
                    <Truck className="w-4 h-4 text-[#0088FF]" />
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
                <p className="text-xs text-slate-400 mt-1.5">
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
          </div>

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
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#0B0E14] border border-white/15 text-xs text-slate-200 hover:border-[#0088FF]"
                  >
                    {addr.label} — {addr.city}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Step 2: Customer & Fulfillment Details */}
          <div className="bg-[#12161E] border border-white/10 rounded-xl p-6 space-y-4">
            <h2 className="font-display text-lg font-semibold text-white">
              {fulfillmentMethod === 'pickup'
                ? '2. Customer Pick-Up Contact Details'
                : '2. Complete Delivery & Contact Details'}
            </h2>

            {fulfillmentMethod === 'pickup' && (
              <div className="p-3.5 rounded-lg bg-[#0B0E14] border border-[#0088FF]/30 flex items-start gap-2.5 text-xs text-slate-300">
                <MapPin className="w-4 h-4 text-[#0088FF] shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-white">DAVAO TECH BARGAIN Pick-Up Counter</p>
                  <p className="text-slate-400 mt-0.5">
                    {settings.store_address || 'Davao City, Philippines'} · Bring your Order Number upon claim.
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
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Juan Dela Cruz"
                  className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Email / Gmail Address *</label>
                <input
                  type="email"
                  required
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                  placeholder="juan@gmail.com"
                  className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
                />
              </div>
              <div className={fulfillmentMethod === 'pickup' ? 'sm:col-span-2' : ''}>
                <label className="block text-xs text-slate-400 mb-1">Contact Number *</label>
                <input
                  type="text"
                  required
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="+63 9XX XXX XXXX"
                  className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
                />
              </div>
              {fulfillmentMethod === 'delivery' && (
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Postal Code *</label>
                  <input
                    type="text"
                    required
                    value={postalCode}
                    onChange={(e) => setPostalCode(e.target.value)}
                    placeholder="e.g. 8000"
                    className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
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
                    onChange={(e) => setShippingAddress(e.target.value)}
                    placeholder="House/Unit No., Street, Subdivision, Barangay"
                    className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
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
                      onChange={(e) => setCity(e.target.value)}
                      placeholder="e.g. Davao City, Tagum, Cebu, Manila"
                      className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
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
                      onChange={(e) => setProvince(e.target.value)}
                      placeholder="e.g. Davao del Sur, Cebu, Metro Manila"
                      className="w-full bg-[#0B0E14] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white"
                    />
                    <datalist id="ph-provinces-list">
                      {POPULAR_PROVINCE_SUGGESTIONS.map((p) => (
                        <option key={p} value={p} />
                      ))}
                    </datalist>
                  </div>
                </div>

                {shippingMode === 'distance' && (
                  <div className="p-3.5 rounded-lg bg-[#0B0E14] border border-[#0088FF]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                    <div className="space-y-1">
                      <p className="font-semibold text-white inline-flex items-center gap-1.5">
                        <Truck className="w-3.5 h-3.5 text-[#0088FF]" />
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
          </div>

          <div className="bg-[#12161E] border border-white/10 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-white">
                3. PayMongo Payment Method
              </h2>
              <span className="text-xs text-slate-400 inline-flex items-center gap-1">
                <Lock className="w-3.5 h-3.5 text-[#0088FF]" />
                {settings.paymongo_configured === '1' ? 'PayMongo Live/Test API' : 'PayMongo Sandbox Mode'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {methods.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPaymentMethod(m.id)}
                  className={`p-3.5 rounded-lg border text-left transition-colors ${
                    paymentMethod === m.id
                      ? 'border-[#0088FF] bg-[#0088FF]/10'
                      : 'border-white/12 bg-[#0B0E14] hover:border-white/25'
                  }`}
                >
                  <p className="text-sm font-semibold text-white">{m.label}</p>
                  <p className="text-xs text-slate-400 mt-0.5">{m.detail}</p>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Order Summary */}
        <aside className="lg:col-span-5 bg-[#12161E] border border-white/10 rounded-xl p-6 space-y-5 lg:sticky lg:top-24">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-semibold text-white">Order Summary</h2>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {cart.reduce((sum, i) => sum + i.quantity, 0)}{' '}
              {cart.reduce((sum, i) => sum + i.quantity, 0) === 1 ? 'item' : 'items'}
            </span>
          </div>

          <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
            {cart.map((item) => (
              <div
                key={`${item.product_id}-${item.variant_id ?? 'base'}`}
                className="p-3 rounded-lg bg-[#0B0E14] border border-white/8 space-y-2.5 text-sm"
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

                <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/8">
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
                        <Minus className="w-3.5 h-3.5" />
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
                        <Plus className="w-3.5 h-3.5" />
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
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>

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
            <div className="flex justify-between text-base font-bold text-white pt-2 border-t border-white/10">
              <span>Total Amount</span>
              <span className="font-mono tabular-nums text-[#0088FF] text-xl">
                {formatPHP(totalCentavos)}
              </span>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB] disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            <CreditCard className="w-4 h-4" />
            {submitting ? 'Creating PayMongo Session...' : `Proceed to PayMongo (${paymentMethod})`}
          </button>
        </aside>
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
          <div className="grid grid-cols-2 gap-3">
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
  const { navigate } = useApp();
  const [data, setData] = useState<{
    order: Record<string, unknown>;
    items: Record<string, unknown>[];
    payment: Record<string, unknown> | null;
  } | null>(null);
  const [verifying, setVerifying] = useState(true);

  useEffect(() => {
    setVerifying(true);
    // Always perform a trusted backend verification check rather than trusting URL redirect
    apiFetch(`/api/payments/verify-order/${encodeURIComponent(orderNumber)}`, {
      method: 'POST',
    })
      .catch(() => {})
      .finally(() => {
        apiFetch<typeof data>(`/api/orders/track/${encodeURIComponent(orderNumber)}`)
          .then(setData)
          .finally(() => setVerifying(false));
      });
  }, [orderNumber]);

  if (verifying || !data) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-20 text-center text-slate-300">
        Verifying payment status with PayMongo backend...
      </div>
    );
  }

  const order = data.order;
  const isPaid = order.payment_status === 'Paid';

  return (
    <div className="max-w-3xl mx-auto px-4 py-12 space-y-6">
      <div className="bg-[#12161E] border border-white/12 rounded-xl p-8 space-y-6">
        <div className="flex items-start gap-4">
          {isPaid ? (
            <CheckCircle2 className="w-9 h-9 text-emerald-400 shrink-0" />
          ) : order.payment_status === 'Pending' ? (
            <Clock className="w-9 h-9 text-amber-400 shrink-0" />
          ) : (
            <XCircle className="w-9 h-9 text-red-400 shrink-0" />
          )}
          <div>
            <p className="text-xs font-mono text-slate-400">
              Order {String(order.order_number)}
              {Number(order.is_simulated) === 1 ? ' · Simulated Test Transaction' : ''}
            </p>
            <h1 className="font-display text-2xl font-bold text-white mt-1">
              {isPaid
                ? 'Payment Verified & Order Confirmed'
                : order.payment_status === 'Pending'
                ? 'Awaiting Payment Verification'
                : `Payment ${String(order.payment_status)}`}
            </h1>
            <p className="text-sm text-slate-300 mt-1">
              Fulfillment: <strong className="text-white">{String(order.shipping_method || 'Door-to-Door Delivery')}</strong> ·{' '}
              Payment: <strong className="text-white">{String(order.payment_status)}</strong> ·{' '}
              Order Status: <strong className="text-white">{String(order.order_status)}</strong>
            </p>
          </div>
        </div>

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

        <div className="flex flex-wrap gap-3 pt-2">
          <button
            onClick={() => navigate(`/track/${encodeURIComponent(String(order.order_number))}`)}
            className="px-5 py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB]"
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
            className="px-4 py-2.5 rounded-lg border border-white/15 text-sm font-medium text-slate-200 hover:bg-white/5 inline-flex items-center gap-2"
          >
            <Download className="w-4 h-4" />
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
  const { navigate } = useApp();
  const [lookupInput, setLookupInput] = useState(initialOrderNumber || '');
  const [record, setRecord] = useState<{
    order: Record<string, unknown>;
    items: Record<string, unknown>[];
    payment: Record<string, unknown> | null;
  } | null>(null);
  const [error, setError] = useState('');

  const fetchOrder = async (num: string) => {
    if (!num.trim()) return;
    setError('');
    try {
      const res = await apiFetch<typeof record>(`/api/orders/track/${encodeURIComponent(num.trim())}`);
      setRecord(res);
    } catch (err: unknown) {
      setRecord(null);
      setError(err instanceof Error ? err.message : 'Order not found.');
    }
  };

  useEffect(() => {
    if (initialOrderNumber) {
      setLookupInput(initialOrderNumber);
      fetchOrder(initialOrderNumber);
    }
  }, [initialOrderNumber]);

  useLiveSync(['orders', 'payments'], () => {
    const targetNum = String(record?.order?.order_number || lookupInput || '').trim();
    if (targetNum) {
      void fetchOrder(targetNum);
    }
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookupInput.trim()) return;
    navigate(`/track/${encodeURIComponent(lookupInput.trim().toUpperCase())}`);
  };

  const currentStatus = String(record?.order?.order_status || '');
  const activeStepIdx = TIMELINE_STEPS.indexOf(currentStatus as OrderStatus);

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-8">
      <div>
        <h1 className="font-display text-3xl font-bold text-white">Order Tracking</h1>
        <p className="text-sm text-slate-400 mt-1">
          Enter your order reference number (e.g. DTB-2026-...) to view real-time fulfillment and payment status.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="flex gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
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
          className="px-6 py-2.5 rounded-lg bg-[#0088FF] text-white text-sm font-semibold hover:bg-[#0073DB]"
        >
          Track Order
        </button>
      </form>

      {error && (
        <div className="p-4 rounded-xl border border-red-500/30 bg-red-500/10 text-sm text-red-300 flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      {record && (
        <div className="bg-[#12161E] border border-white/10 rounded-xl p-6 sm:p-8 space-y-8">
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
            <div className="text-right">
              <p className="text-xs text-slate-400">
                Payment: {String(record.order.payment_status)} ({String(record.payment?.payment_method || 'PayMongo')})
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
                  <Store className="w-4 h-4 text-[#0088FF]" />
                ) : (
                  <Truck className="w-4 h-4 text-[#0088FF]" />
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
                <Package className="w-4 h-4 text-[#0088FF]" />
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
