export type RoleName =
  | 'Super Admin'
  | 'Admin'
  | 'Staff'
  | 'Sales Staff'
  | 'Inventory Staff'
  | 'Payment Staff'
  | 'Customer';

export type OrderStatus =
  | 'Pending Payment'
  | 'Paid'
  | 'Processing'
  | 'Preparing Order'
  | 'Ready for Pickup'
  | 'Shipped'
  | 'Out for Delivery'
  | 'Delivered'
  | 'Cancelled'
  | 'Refunded';

export type PaymentStatus =
  | 'Pending'
  | 'Paid'
  | 'Failed'
  | 'Cancelled'
  | 'Refunded'
  | 'Partially Refunded';

export type PaymentMethod =
  | 'GCash'
  | 'BPI'
  | 'Cash on Delivery'
  | 'Cash Payment'
  | 'Maya'
  | 'Credit Card'
  | 'Debit Card'
  | 'QR Ph';

export interface UserSession {
  id: number;
  email: string;
  username: string;
  fullName: string;
  phone: string;
  emailVerified: boolean;
  gmailConnected?: boolean;
  role: RoleName;
  permissions: string[];
}

export interface Product {
  id: number;
  sku: string;
  name: string;
  slug: string;
  brand_id: number;
  brand_name: string;
  category_id: number;
  category_ids?: number[];
  category_name: string;
  category_slug: string;
  parent_group: string;
  categories?: { id: number; name: string; slug: string; parent_group: string }[];
  model: string;
  description: string;
  specs: Record<string, string>;
  compatibility: Record<string, string | number | boolean>;
  price_centavos: number;
  sale_price_centavos: number | null;
  warranty_info: string;
  status: 'Active' | 'Inactive' | 'Out of Stock';
  is_featured: number;
  is_bestseller: number;
  is_new_arrival: number;
  rating_avg: number;
  review_count: number;
  stock_qty: number;
  reserved_qty: number;
  low_stock_threshold: number;
  warehouse_location: string;
  images: { id: number; image_url: string; alt_text: string; is_primary: number }[];
  variants: { id: number; variant_name: string; sku_suffix: string; price_delta_centavos: number }[];
}

export interface CartItemView {
  id: number;
  product_id: number;
  variant_id: number | null;
  variant_name?: string;
  quantity: number;
  product_name: string;
  sku: string;
  unit_price_centavos: number;
  stock_qty: number;
  image_url: string;
  category_name: string;
}

export interface StoreSettings {
  store_name: string;
  store_tagline: string;
  store_email: string;
  store_phone: string;
  store_address: string;
  facebook_url: string;
  messenger_url: string;
  shipping_mode?: string;
  shipping_base_fee_centavos?: string;
  shipping_flat_fee_centavos: string;
  free_shipping_threshold_centavos: string;
  tax_rate_percent: string;
  paymongo_mode: string;
  notify_email_enabled: string;
  paymongo_configured?: string;
  gcash_enabled?: string;
  gcash_mode?: string;
  gcash_account_name?: string;
  gcash_account_number?: string;
  gcash_qr_url?: string;
  gcash_instructions?: string;
  bpi_enabled?: string;
  bpi_account_name?: string;
  bpi_account_number?: string;
  bpi_qr_url?: string;
  bpi_instructions?: string;
  cod_enabled?: string;
  cash_payment_enabled?: string;
}

export interface GeoCoordinate {
  lat: number;
  lng: number;
}

export interface OrderTrackingLocation {
  customer_lat?: number | null;
  customer_lng?: number | null;
  rider_lat?: number | null;
  rider_lng?: number | null;
  rider_heading?: number | null;
  rider_name?: string | null;
  rider_phone?: string | null;
  rider_status?: string | null;
  rider_updated_at?: string | null;
}

