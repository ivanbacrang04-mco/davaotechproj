import { validateRealGmailAddress } from '../shared/gmail.ts';

export interface AdminStaffVaultEntry {
  staffKey: string;
  fullName: string;
  username: string;
  email: string;
  role: 'Staff' | 'Sales Staff' | 'Inventory Staff' | 'Payment Staff';
  status: 'active' | 'suspended';
  staffSnapshot: string;
  updatedAt: number;
}

const ADMIN_VAULT_KEY = 'dtb_admin_staff_vault';
const ADMIN_DELETED_KEY = 'dtb_admin_staff_deleted';
const ADMIN_PENDING_CLOUD_DELETES_KEY = 'dtb_admin_staff_pending_cloud_deletes';
const STAFF_SELF_SNAPSHOTS_KEY = 'dtb_staff_self_snapshots';
const STAFF_VAULT_GMAIL_RESET_FLAG = 'dtb_staff_vault_gmail_reset_v1';

const ALLOWED_ROLES = ['Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff'] as const;

export function ensureStaffVaultGmailReset(): void {
  try {
    if (typeof window === 'undefined') return;
    if (window.localStorage.getItem(STAFF_VAULT_GMAIL_RESET_FLAG) === '1') return;
    window.localStorage.removeItem(ADMIN_VAULT_KEY);
    window.localStorage.removeItem(ADMIN_DELETED_KEY);
    window.localStorage.removeItem(ADMIN_PENDING_CLOUD_DELETES_KEY);
    window.localStorage.removeItem(STAFF_SELF_SNAPSHOTS_KEY);
    window.localStorage.setItem(STAFF_VAULT_GMAIL_RESET_FLAG, '1');
  } catch {
    // ignore storage errors
  }
}

ensureStaffVaultGmailReset();

export function deriveStaffDocKey(username?: string | null, email?: string | null): string {
  const raw = String(username || '')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '');
  const emailPart = String(email || '')
    .trim()
    .toLowerCase();
  const seed = raw || emailPart || 'member';
  const clean = seed.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  const base = clean || 'member';
  return `staff_${base}`.slice(0, 128);
}

function readJsonMap<T>(storageKey: string): Record<string, T> {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, T>) : {};
  } catch {
    return {};
  }
}

function writeJsonMap<T>(storageKey: string, value: Record<string, T>): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

export function getStaffDeletedMap(): Record<string, number> {
  return readJsonMap<number>(ADMIN_DELETED_KEY);
}

export function getPendingCloudDeletes(): string[] {
  const map = readJsonMap<number>(ADMIN_PENDING_CLOUD_DELETES_KEY);
  return Object.keys(map);
}

export function clearPendingCloudDeletes(staffKeys: string[]): void {
  if (staffKeys.length === 0) return;
  const map = readJsonMap<number>(ADMIN_PENDING_CLOUD_DELETES_KEY);
  let changed = false;
  for (const k of staffKeys) {
    if (k in map) {
      delete map[k];
      changed = true;
    }
  }
  if (changed) writeJsonMap(ADMIN_PENDING_CLOUD_DELETES_KEY, map);
}

export function clearStaffDeletedTombstone(username?: string | null, email?: string | null): void {
  const key = deriveStaffDocKey(username, email);
  const delMap = getStaffDeletedMap();
  if (key in delMap) {
    delete delMap[key];
    writeJsonMap(ADMIN_DELETED_KEY, delMap);
  }
  clearPendingCloudDeletes([key]);
}

export function getAdminStaffVault(): Record<string, AdminStaffVaultEntry> {
  const vault = readJsonMap<AdminStaffVaultEntry>(ADMIN_VAULT_KEY);
  const deleted = getStaffDeletedMap();
  const filtered: Record<string, AdminStaffVaultEntry> = {};
  for (const [k, v] of Object.entries(vault)) {
    if (!(k in deleted) && v && typeof v.staffSnapshot === 'string' && v.staffSnapshot.length > 10) {
      filtered[k] = v;
    }
  }
  return filtered;
}

export function upsertAdminStaffVault(
  members: Array<{
    full_name?: unknown;
    fullName?: unknown;
    username?: unknown;
    email?: unknown;
    role?: unknown;
    status?: unknown;
    staffSnapshot?: unknown;
  }>
): AdminStaffVaultEntry[] {
  const vault = readJsonMap<AdminStaffVaultEntry>(ADMIN_VAULT_KEY);
  const deleted = getStaffDeletedMap();
  const upserted: AdminStaffVaultEntry[] = [];

  for (const m of members) {
    const snap = typeof m.staffSnapshot === 'string' ? m.staffSnapshot : '';
    const username = String(m.username || '').trim().toLowerCase().replace(/^@+/, '');
    const email = String(m.email || '').trim().toLowerCase();
    const fullName = String(m.full_name ?? m.fullName ?? '').trim();
    const roleRaw = String(m.role || 'Staff');
    const role = ALLOWED_ROLES.includes(roleRaw as (typeof ALLOWED_ROLES)[number])
      ? (roleRaw as AdminStaffVaultEntry['role'])
      : 'Staff';
    const status: 'active' | 'suspended' = m.status === 'suspended' ? 'suspended' : 'active';
    if (!snap || !email || !username || !fullName) continue;
    if (!validateRealGmailAddress(email).valid) continue;

    const staffKey = deriveStaffDocKey(username, email);
    if (staffKey in deleted) continue;

    const entry: AdminStaffVaultEntry = {
      staffKey,
      fullName: fullName.slice(0, 120),
      username: username.slice(0, 40),
      email: email.slice(0, 160),
      role,
      status,
      staffSnapshot: snap,
      updatedAt: Date.now(),
    };
    vault[staffKey] = entry;
    upserted.push(entry);
  }

  writeJsonMap(ADMIN_VAULT_KEY, vault);
  return upserted;
}

export function markStaffDeletedInVault(
  accounts: Array<{ username?: string | null; email?: string | null }>
): string[] {
  const vault = readJsonMap<AdminStaffVaultEntry>(ADMIN_VAULT_KEY);
  const deleted = getStaffDeletedMap();
  const pendingCloud = readJsonMap<number>(ADMIN_PENDING_CLOUD_DELETES_KEY);
  const keys: string[] = [];

  for (const acc of accounts) {
    const key = deriveStaffDocKey(acc.username, acc.email);
    keys.push(key);
    delete vault[key];
    deleted[key] = Date.now();
    pendingCloud[key] = Date.now();

    // Also match any entry by email/username just in case
    const cleanEmail = String(acc.email || '').trim().toLowerCase();
    const cleanUser = String(acc.username || '').trim().toLowerCase().replace(/^@+/, '');
    for (const [vk, vv] of Object.entries(vault)) {
      if (
        (cleanEmail && vv.email.toLowerCase() === cleanEmail) ||
        (cleanUser && vv.username.toLowerCase() === cleanUser)
      ) {
        delete vault[vk];
        deleted[vk] = Date.now();
        pendingCloud[vk] = Date.now();
        if (!keys.includes(vk)) keys.push(vk);
      }
    }
  }

  writeJsonMap(ADMIN_VAULT_KEY, vault);
  writeJsonMap(ADMIN_DELETED_KEY, deleted);
  writeJsonMap(ADMIN_PENDING_CLOUD_DELETES_KEY, pendingCloud);
  return keys;
}

export function saveStaffSelfSnapshot(
  user: { username?: string | null; email?: string | null },
  snapshot?: string | null
): void {
  if (!snapshot) return;
  const map = readJsonMap<string>(STAFF_SELF_SNAPSHOTS_KEY);
  const username = String(user.username || '').trim().toLowerCase().replace(/^@+/, '');
  const email = String(user.email || '').trim().toLowerCase();
  if (username) map[username] = snapshot;
  if (email) map[email] = snapshot;
  writeJsonMap(STAFF_SELF_SNAPSHOTS_KEY, map);
}

export function findStaffSelfSnapshot(identifier: string): string | undefined {
  const clean = String(identifier || '').trim().toLowerCase().replace(/^@+/, '');
  if (!clean) return undefined;
  const map = readJsonMap<string>(STAFF_SELF_SNAPSHOTS_KEY);
  return map[clean];
}
