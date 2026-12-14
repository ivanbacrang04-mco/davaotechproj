import { validateRealGmailAddress } from '../shared/gmail.ts';

export interface AdminVaultEntry {
  adminKey: string;
  fullName: string;
  username: string;
  email: string;
  role: 'Super Admin' | 'Admin';
  adminSnapshot: string;
  updatedAt: number;
}

const ADMIN_VAULT_KEY = 'dtb_admin_vault';
const ADMIN_SELF_SNAPSHOTS_KEY = 'dtb_admin_self_snapshots';

function readJson<T>(storageKey: string, fallback: T): T {
  try {
    if (typeof window === 'undefined') return fallback;
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed !== null && parsed !== undefined ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson<T>(storageKey: string, value: T): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    // ignore quota errors
  }
}

export function deriveAdminDocKey(username?: string | null, email?: string | null): string {
  const userClean = String(username || '')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  const emailClean = String(email || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  const seed = userClean || emailClean || 'owner';
  return `admin_${seed}`.slice(0, 128);
}

export function getAdminVault(): AdminVaultEntry | null {
  const entry = readJson<AdminVaultEntry | null>(ADMIN_VAULT_KEY, null);
  if (
    entry &&
    typeof entry.adminSnapshot === 'string' &&
    entry.adminSnapshot.length > 16 &&
    validateRealGmailAddress(entry.email).valid
  ) {
    return entry;
  }
  return null;
}

export function saveAdminSelfSnapshot(
  user: {
    fullName?: string | null;
    full_name?: string | null;
    username?: string | null;
    email?: string | null;
    role?: string | null;
  },
  snapshot?: string | null
): void {
  if (!snapshot || typeof snapshot !== 'string' || snapshot.length < 16) return;
  const username = String(user.username || '').trim().toLowerCase().replace(/^@+/, '');
  const email = String(user.email || '').trim().toLowerCase();
  const fullName = String(user.fullName ?? user.full_name ?? '').trim() || 'Store Owner';
  const role: 'Super Admin' | 'Admin' = user.role === 'Admin' ? 'Admin' : 'Super Admin';

  const map = readJson<Record<string, string>>(ADMIN_SELF_SNAPSHOTS_KEY, {});
  if (username) map[username] = snapshot;
  if (email) map[email] = snapshot;
  writeJson(ADMIN_SELF_SNAPSHOTS_KEY, map);

  const entry: AdminVaultEntry = {
    adminKey: deriveAdminDocKey(username, email),
    fullName: fullName.slice(0, 120),
    username: username.slice(0, 40),
    email: email.slice(0, 160),
    role,
    adminSnapshot: snapshot,
    updatedAt: Date.now(),
  };
  writeJson(ADMIN_VAULT_KEY, entry);
}

export function findAdminSelfSnapshot(identifier?: string | null): string | undefined {
  const map = readJson<Record<string, string>>(ADMIN_SELF_SNAPSHOTS_KEY, {});
  const clean = String(identifier || '').trim().toLowerCase().replace(/^@+/, '');

  if (clean && map[clean]) {
    return map[clean];
  }

  // If no exact match or no identifier passed, check if we have an active admin in the vault
  const vault = getAdminVault();
  if (vault?.adminSnapshot) {
    if (!clean) return vault.adminSnapshot;
    if (
      vault.email.toLowerCase() === clean ||
      vault.username.toLowerCase() === clean
    ) {
      return vault.adminSnapshot;
    }
    // If identifier is an email and vault has adminSnapshot
    if (clean.includes('@') && vault.email.toLowerCase() === clean) {
      return vault.adminSnapshot;
    }
  }

  // Fallback to first available snapshot if any exists
  const values = Object.values(map);
  if (!clean && values.length > 0) {
    return values[0];
  }

  return undefined;
}

export function clearAdminVault(): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(ADMIN_VAULT_KEY);
    window.localStorage.removeItem(ADMIN_SELF_SNAPSHOTS_KEY);
  } catch {
    // ignore
  }
}
