import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';

const AUTH_TOKEN_STORAGE_KEY = 'dtb_auth_token';

function loadStoredAuthToken(): string | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY) : null;
  } catch {
    return null;
  }
}

let inMemoryAuthToken: string | null = loadStoredAuthToken();

export function setAuthToken(token: string | null) {
  inMemoryAuthToken = token;
  try {
    if (typeof window !== 'undefined') {
      if (token) {
        window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
      } else {
        window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      }
    }
  } catch {
    // ignore storage errors
  }
}

export function getAuthToken(): string | null {
  if (!inMemoryAuthToken) {
    inMemoryAuthToken = loadStoredAuthToken();
  }
  return inMemoryAuthToken;
}

const AUTH_EPOCH_STORAGE_KEY = 'dtb_auth_epoch';

export function getClientAuthEpoch(): string {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(AUTH_EPOCH_STORAGE_KEY) || '' : '';
  } catch {
    return '';
  }
}

export function syncClientAuthEpoch(serverEpoch?: string | null): boolean {
  if (!serverEpoch || typeof window === 'undefined') return false;
  try {
    const prev = window.localStorage.getItem(AUTH_EPOCH_STORAGE_KEY);
    if (prev === serverEpoch) return false;
    setAuthToken(null);
    const keysToClear = [
      'dtb_admin_vault',
      'dtb_admin_self_snapshots',
      'dtb_admin_staff_vault',
      'dtb_admin_staff_deleted',
      'dtb_admin_staff_pending_cloud_deletes',
      'dtb_staff_self_snapshots',
      'dtb_admin_settings_vault',
      'dtb_settings_pending_cloud_sync',
      'dtb_admin_catalog_vault',
      'dtb_admin_catalog_deleted',
      'dtb_admin_catalog_pending_cloud_deletes',
      'dtb_admin_catalog_dirty_skus',
      'dtb_local_stock_overrides',
      'dtb_local_order_stock_receipts',
      'dtb_admin_stock_overrides',
      'dtb_admin_featured_overrides',
    ];
    for (const k of keysToClear) {
      window.localStorage.removeItem(k);
    }
    window.localStorage.setItem(AUTH_EPOCH_STORAGE_KEY, serverEpoch);
    window.dispatchEvent(new CustomEvent('dtb:stock-updated'));
    return true;
  } catch {
    return false;
  }
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryAuthToken) {
    headers.set('Authorization', `Bearer ${inMemoryAuthToken}`);
  }
  const clientEpoch = getClientAuthEpoch();
  if (clientEpoch && !headers.has('x-auth-epoch')) {
    headers.set('x-auth-epoch', clientEpoch);
  }

  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let data: unknown = {};
  let jsonParseFailed = false;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    jsonParseFailed = true;
    data = { error: text || 'Unexpected server response' };
  }

  if (!res.ok || jsonParseFailed) {
    const errObj = data as {
      error?: string;
      quotaExceeded?: boolean;
      code?: string;
      invalidGmail?: boolean;
      requiresGmailLink?: boolean;
      expectedEmail?: string;
      isGoogleAccount?: boolean;
      email?: string;
      noAdminYet?: boolean;
      noStaffYet?: boolean;
      verifiedEmail?: string;
      verifiedName?: string;
    };
    const message =
      jsonParseFailed && res.ok
        ? 'Unexpected server response'
        : errObj.error || `Request failed (${res.status})`;
    const err = new Error(message) as Error & {
      status?: number;
      quotaExceeded?: boolean;
      code?: string;
      invalidGmail?: boolean;
      requiresGmailLink?: boolean;
      expectedEmail?: string;
      isGoogleAccount?: boolean;
      email?: string;
      noAdminYet?: boolean;
      noStaffYet?: boolean;
      verifiedEmail?: string;
      verifiedName?: string;
    };
    err.status = res.status;
    err.quotaExceeded = Boolean(errObj.quotaExceeded || res.status === 429);
    if (errObj.code) err.code = errObj.code;
    if (errObj.invalidGmail) err.invalidGmail = true;
    if (errObj.requiresGmailLink) err.requiresGmailLink = true;
    if (errObj.expectedEmail) err.expectedEmail = errObj.expectedEmail;
    if (errObj.isGoogleAccount) err.isGoogleAccount = true;
    if (errObj.email) err.email = errObj.email;
    if (errObj.noAdminYet) err.noAdminYet = true;
    if (errObj.noStaffYet) err.noStaffYet = true;
    if (errObj.verifiedEmail) err.verifiedEmail = errObj.verifiedEmail;
    if (errObj.verifiedName) err.verifiedName = errObj.verifiedName;
    throw err;
  }
  return data as T;
}

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { status?: number; quotaExceeded?: boolean; message?: string };
  return Boolean(
    e.quotaExceeded ||
      e.status === 429 ||
      (typeof e.message === 'string' && e.message.toLowerCase().includes('quota'))
  );
}

export function formatPHP(centavos: number): string {
  const pesos = (centavos || 0) / 100;
  return `₱${pesos.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function exportReportToExcel(title: string, rows: Record<string, unknown>[], format: 'xlsx' | 'csv') {
  const safeName = title.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const worksheet = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ Notice: 'No records available' }]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Report');
  if (format === 'csv') {
    XLSX.writeFile(workbook, `${safeName}.csv`, { bookType: 'csv' });
  } else {
    XLSX.writeFile(workbook, `${safeName}.xlsx`, { bookType: 'xlsx' });
  }
}

export function exportReportToPDF(title: string, rows: Record<string, unknown>[]) {
  const doc = new jsPDF({ orientation: 'landscape' });
  doc.setFontSize(14);
  doc.text('DAVAO TECH BARGAIN', 14, 15);
  doc.setFontSize(11);
  doc.text(title, 14, 22);
  doc.setFontSize(9);
  doc.text(`Generated: ${new Date().toLocaleString('en-PH')}`, 14, 28);

  if (rows.length === 0) {
    doc.text('No records found for this report period.', 14, 38);
  } else {
    const headers = Object.keys(rows[0]);
    const body = rows.map((r) => headers.map((h) => String(r[h] ?? '')));
    autoTable(doc, {
      head: [headers],
      body,
      startY: 34,
      styles: { fontSize: 8 },
      headStyles: { fillColor: [0, 136, 255] },
    });
  }

  const safeName = title.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  doc.save(`${safeName}.pdf`);
}

export function downloadOrderInvoicePDF(order: {
  order_number: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  shipping_address: string;
  city: string;
  province: string;
  postal_code: string;
  payment_status: string;
  order_status: string;
  subtotal_centavos: number;
  discount_centavos: number;
  shipping_fee_centavos: number;
  total_centavos: number;
  created_at: string;
  is_simulated?: number;
  items: { product_name: string; sku: string; quantity: number; unit_price_centavos: number; line_total_centavos: number }[];
}) {
  const doc = new jsPDF();
  doc.setFontSize(15);
  doc.text('DAVAO TECH BARGAIN', 14, 18);
  doc.setFontSize(10);
  doc.text(`Official Order Invoice · ${order.order_number}${order.is_simulated ? ' (Simulated)' : ''}`, 14, 25);
  doc.text(`Date: ${new Date(order.created_at).toLocaleString('en-PH')}`, 14, 31);
  doc.text(`Payment Status: ${order.payment_status}   |   Order Status: ${order.order_status}`, 14, 37);

  doc.setFontSize(10);
  doc.text('Bill / Ship To:', 14, 48);
  doc.setFontSize(9);
  doc.text(`${order.customer_name} (${order.customer_phone})`, 14, 54);
  doc.text(order.customer_email, 14, 59);
  doc.text(`${order.shipping_address}, ${order.city}, ${order.province} ${order.postal_code}`, 14, 64);

  autoTable(doc, {
    head: [['SKU', 'Product', 'Qty', 'Unit Price', 'Line Total']],
    body: order.items.map((item) => [
      item.sku,
      item.product_name,
      String(item.quantity),
      `PHP ${(item.unit_price_centavos / 100).toFixed(2)}`,
      `PHP ${(item.line_total_centavos / 100).toFixed(2)}`,
    ]),
    startY: 72,
    styles: { fontSize: 8.5 },
    headStyles: { fillColor: [15, 23, 42] },
  });

  const finalY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || 120) + 10;
  doc.setFontSize(10);
  doc.text(`Subtotal: PHP ${(order.subtotal_centavos / 100).toFixed(2)}`, 140, finalY);
  doc.text(`Discount: -PHP ${(order.discount_centavos / 100).toFixed(2)}`, 140, finalY + 6);
  doc.text(`Shipping: PHP ${(order.shipping_fee_centavos / 100).toFixed(2)}`, 140, finalY + 12);
  doc.setFontSize(11);
  doc.text(`Total: PHP ${(order.total_centavos / 100).toFixed(2)}`, 140, finalY + 20);

  doc.save(`invoice_${order.order_number}.pdf`);
}
