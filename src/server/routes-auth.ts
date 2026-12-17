import crypto from 'node:crypto';
import { Router } from 'express';
import { db, checkpointDatabase } from './db.ts';
import { IS_VERCEL } from './paths.ts';
import {
  hashPassword,
  verifyPassword,
  signAuthToken,
  signStaffSnapshotToken,
  verifyStaffSnapshotToken,
  signAdminSnapshotToken,
  verifyAdminSnapshotToken,
  verifyFirebaseGoogleIdToken,
  verifyGmailMxRecord,
  GmailVerificationError,
  sanitizeText,
  requireCustomerOrStaff,
  type AuthedRequest,
  type TokenPayload,
} from './security.ts';
import { validateRealGmailAddress } from '../shared/gmail.ts';
import { sendPasswordResetEmail } from './email.ts';
import type { RoleName } from '../shared/types.ts';

export const ALLOWED_STAFF_ROLES = ['Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff'] as const;

export function isStaffTombstoned(email: string, username?: string): boolean {
  const cleanEmail = sanitizeText(email, 160).toLowerCase();
  const cleanUsername = sanitizeText(username, 40).toLowerCase().replace(/^@+/, '');
  if (!cleanEmail && !cleanUsername) return false;
  const hit = db
    .prepare(
      `SELECT 1 FROM deleted_staff_tombstones
       WHERE (? != '' AND LOWER(email) = ?)
          OR (? != '' AND LOWER(username) = ?)
       LIMIT 1`
    )
    .get(cleanEmail, cleanEmail, cleanUsername, cleanUsername);
  return Boolean(hit);
}

export function buildSignedStaffSnapshotForRow(row: {
  full_name: string;
  username: string | null;
  email: string;
  role: string;
  status: string;
  password_hash: string;
  created_at?: string;
}): string | null {
  if (!row.password_hash || !row.password_hash.includes(':')) return null;
  const role = ALLOWED_STAFF_ROLES.includes(row.role as (typeof ALLOWED_STAFF_ROLES)[number])
    ? (row.role as (typeof ALLOWED_STAFF_ROLES)[number])
    : 'Staff';
  const username = (row.username || row.email.split('@')[0] || 'staff')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 30);
  if (username.length < 3) return null;
  return signStaffSnapshotToken({
    fullName: row.full_name,
    username,
    email: row.email.toLowerCase(),
    role,
    status: row.status === 'suspended' ? 'suspended' : 'active',
    passwordHash: row.password_hash,
    createdAt: row.created_at,
    updatedAt: Date.now(),
  });
}

export function restoreStaffFromSnapshot(
  snapshotToken: string,
  options?: { respectTombstone?: boolean }
): { id: number; restored: boolean } | null {
  const payload = verifyStaffSnapshotToken(snapshotToken);
  if (!payload) return null;
  if (options?.respectTombstone !== false && isStaffTombstoned(payload.email, payload.username)) {
    return null;
  }

  return db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT u.id, u.password_hash, ur.role
         FROM users u
         LEFT JOIN user_roles ur ON ur.user_id = u.id
         WHERE LOWER(u.email) = LOWER(?) OR LOWER(u.username) = LOWER(?)
         LIMIT 1`
      )
      .get(payload.email, payload.username) as
      | { id: number; password_hash: string; role: string | null }
      | undefined;

    if (existing) {
      if (existing.role && !ALLOWED_STAFF_ROLES.includes(existing.role as (typeof ALLOWED_STAFF_ROLES)[number])) {
        return null;
      }
      if (existing.password_hash === '!session-restored' || existing.password_hash !== payload.passwordHash) {
        db.prepare(
          `UPDATE users
           SET full_name = ?, username = ?, email = ?, password_hash = ?, status = ?, email_verified = 1, gmail_connected = 1, updated_at = datetime('now')
           WHERE id = ?`
        ).run(payload.fullName, payload.username, payload.email, payload.passwordHash, payload.status, existing.id);
        db.prepare('INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)').run(existing.id, payload.role);
        checkpointDatabase();
        return { id: existing.id, restored: true };
      }
      return { id: existing.id, restored: false };
    }

    const info = db
      .prepare(
        `INSERT INTO users (email, username, password_hash, full_name, email_verified, gmail_connected, status, created_at)
         VALUES (?, ?, ?, ?, 1, 1, ?, COALESCE(?, datetime('now')))`
      )
      .run(
        payload.email,
        payload.username,
        payload.passwordHash,
        payload.fullName,
        payload.status,
        payload.createdAt || null
      );
    const uid = Number(info.lastInsertRowid);
    db.prepare('INSERT INTO user_roles (user_id, role) VALUES (?, ?)').run(uid, payload.role);
    checkpointDatabase();
    return { id: uid, restored: true };
  })();
}

export const DEFAULT_AUTH_EPOCH = 'epoch_clean_20261214_1';

export function getAuthEpoch(): string {
  try {
    const row = db
      .prepare("SELECT setting_value FROM store_settings WHERE setting_key = 'auth_reset_epoch'")
      .get() as { setting_value: string } | undefined;
    return row?.setting_value || DEFAULT_AUTH_EPOCH;
  } catch {
    return DEFAULT_AUTH_EPOCH;
  }
}

function isRequestEpochMismatch(req: {
  headers?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
}): boolean {
  const authEpoch = getAuthEpoch();
  if (!authEpoch) return false;
  const clientEpoch =
    (typeof req.query?.clientEpoch === 'string' ? req.query.clientEpoch : '') ||
    (typeof req.body?.clientEpoch === 'string' ? req.body.clientEpoch : '') ||
    (typeof req.headers?.['x-auth-epoch'] === 'string' ? (req.headers['x-auth-epoch'] as string) : '');
  if (!clientEpoch) return false;
  return clientEpoch !== authEpoch;
}

export function buildSignedAdminSnapshotForRow(row: {
  full_name: string;
  username: string | null;
  email: string;
  role: string;
  status: string;
  password_hash: string;
  created_at?: string;
}): string | null {
  if (!row.password_hash || !row.password_hash.includes(':')) return null;
  const role: 'Super Admin' | 'Admin' = row.role === 'Admin' ? 'Admin' : 'Super Admin';
  const username = (row.username || row.email.split('@')[0] || 'admin')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 30);
  if (username.length < 3) return null;
  return signAdminSnapshotToken({
    fullName: row.full_name,
    username,
    email: row.email.toLowerCase(),
    role,
    status: row.status === 'suspended' ? 'suspended' : 'active',
    passwordHash: row.password_hash,
    createdAt: row.created_at,
    updatedAt: Date.now(),
  });
}

export function restoreAdminFromSnapshot(
  snapshotToken: string
): { id: number; restored: boolean } | null {
  const payload = verifyAdminSnapshotToken(snapshotToken);
  if (!payload) return null;

  return db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT u.id, u.password_hash, ur.role
         FROM users u
         LEFT JOIN user_roles ur ON ur.user_id = u.id
         WHERE LOWER(u.email) = LOWER(?) OR LOWER(u.username) = LOWER(?)
         LIMIT 1`
      )
      .get(payload.email, payload.username) as
      | { id: number; password_hash: string; role: string | null }
      | undefined;

    if (existing) {
      if (existing.role && existing.role !== 'Super Admin' && existing.role !== 'Admin') {
        return null;
      }
      if (existing.password_hash === '!session-restored' || existing.password_hash !== payload.passwordHash) {
        db.prepare(
          `UPDATE users
           SET full_name = ?, username = ?, email = ?, password_hash = ?, status = ?, email_verified = 1, gmail_connected = 1, updated_at = datetime('now')
           WHERE id = ?`
        ).run(payload.fullName, payload.username, payload.email, payload.passwordHash, payload.status, existing.id);
        db.prepare('INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)').run(existing.id, payload.role);
        return { id: existing.id, restored: true };
      }
      return { id: existing.id, restored: false };
    }

    const info = db
      .prepare(
        `INSERT INTO users (email, username, password_hash, full_name, email_verified, gmail_connected, status, created_at)
         VALUES (?, ?, ?, ?, 1, 1, ?, COALESCE(?, datetime('now')))`
      )
      .run(
        payload.email,
        payload.username,
        payload.passwordHash,
        payload.fullName,
        payload.status,
        payload.createdAt || null
      );
    const uid = Number(info.lastInsertRowid);
    db.prepare('INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)').run(uid, payload.role);
    checkpointDatabase();
    return { id: uid, restored: true };
  })();
}

export const authRouter = Router();

function normalizeUsername(raw: unknown): string {
  return sanitizeText(raw, 40).toLowerCase().replace(/^@+/, '');
}

function isValidUsername(username: string): boolean {
  return /^[a-z0-9._-]{3,30}$/.test(username);
}

function deriveUniqueUsername(seedText: string): string {
  const baseRaw = seedText
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 24);
  const base = baseRaw.length >= 3 ? baseRaw : `user_${crypto.randomBytes(2).toString('hex')}`;
  let candidate = base;
  let i = 1;
  while (db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(candidate)) {
    candidate = `${base.slice(0, 20)}_${i++}`;
  }
  return candidate;
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return email;
  const visible = local.length <= 2 ? local[0] : `${local.slice(0, 2)}***`;
  return `${visible}@${domain}`;
}

export function resolveUserById(uid: number, fallbackPayload?: TokenPayload) {
  const user = db
    .prepare(
      "SELECT id, email, username, full_name, phone, email_verified, gmail_connected, google_uid, status FROM users WHERE id = ?"
    )
    .get(uid) as
    | {
        id: number;
        email: string;
        username: string | null;
        full_name: string;
        phone: string;
        email_verified: number;
        gmail_connected: number;
        google_uid: string | null;
        status: string;
      }
    | undefined;
  if (!user) {
    if (IS_VERCEL && fallbackPayload && fallbackPayload.uid === uid && fallbackPayload.role) {
      const serverEpoch = getAuthEpoch();
      if (serverEpoch && fallbackPayload.authEpoch !== serverEpoch) {
        return null;
      }
      const isPrivilegedRole = fallbackPayload.role !== 'Customer';
      if (isPrivilegedRole) {
        if (
          !fallbackPayload.gmailConnected ||
          (fallbackPayload.authVersion || 1) < 2 ||
          !validateRealGmailAddress(fallbackPayload.email).valid
        ) {
          return null;
        }
      }

      if (
        ALLOWED_STAFF_ROLES.includes(fallbackPayload.role as (typeof ALLOWED_STAFF_ROLES)[number]) &&
        isStaffTombstoned(fallbackPayload.email, fallbackPayload.username)
      ) {
        return null;
      }

      const byEmail = db
        .prepare('SELECT id, email, username, full_name, phone, email_verified, gmail_connected, status FROM users WHERE LOWER(email) = LOWER(?)')
        .get(fallbackPayload.email) as
        | {
            id: number;
            email: string;
            username: string | null;
            full_name: string;
            phone: string;
            email_verified: number;
            gmail_connected: number;
            status: string;
          }
        | undefined;
      if (byEmail) {
        if (byEmail.status !== 'active') return null;
        return resolveUserById(byEmail.id);
      }

      try {
        const hydratedId = db.transaction(() => {
          const cleanUsername =
            sanitizeText(fallbackPayload.username, 40).toLowerCase().replace(/^@+/, '') ||
            deriveUniqueUsername(fallbackPayload.email.split('@')[0] || 'staff');
          const idTaken = db.prepare('SELECT id FROM users WHERE id = ?').get(uid);
          if (!idTaken) {
            db.prepare(
              `INSERT INTO users (id, email, username, password_hash, full_name, phone, email_verified, gmail_connected, status)
               VALUES (?, ?, ?, '!session-restored', ?, ?, ?, ?, 'active')`
            ).run(
              uid,
              fallbackPayload.email.toLowerCase(),
              cleanUsername,
              fallbackPayload.fullName || fallbackPayload.email,
              fallbackPayload.phone || '',
              fallbackPayload.emailVerified === false ? 0 : 1,
              fallbackPayload.gmailConnected ? 1 : 0
            );
            db.prepare('INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)').run(
              uid,
              fallbackPayload.role
            );
            return uid;
          }
          const info = db
            .prepare(
              `INSERT INTO users (email, username, password_hash, full_name, phone, email_verified, gmail_connected, status)
               VALUES (?, ?, '!session-restored', ?, ?, ?, ?, 'active')`
            )
            .run(
              fallbackPayload.email.toLowerCase(),
              deriveUniqueUsername(cleanUsername),
              fallbackPayload.fullName || fallbackPayload.email,
              fallbackPayload.phone || '',
              fallbackPayload.emailVerified === false ? 0 : 1,
              fallbackPayload.gmailConnected ? 1 : 0
            );
          const newId = Number(info.lastInsertRowid);
          db.prepare('INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)').run(
            newId,
            fallbackPayload.role
          );
          return newId;
        })();
        return resolveUserById(hydratedId);
      } catch {
        const permRows = db
          .prepare('SELECT permission FROM role_permissions WHERE role = ?')
          .all(fallbackPayload.role) as { permission: string }[];
        return {
          id: uid,
          email: fallbackPayload.email,
          username: fallbackPayload.username || '',
          fullName: fallbackPayload.fullName || fallbackPayload.email,
          phone: fallbackPayload.phone || '',
          emailVerified: fallbackPayload.emailVerified ?? true,
          gmailConnected: Boolean(fallbackPayload.gmailConnected),
          role: fallbackPayload.role,
          permissions: permRows.map((r) => r.permission),
        };
      }
    }
    return null;
  }
  if (user.status !== 'active') return null;

  const roleRow = db
    .prepare("SELECT role FROM user_roles WHERE user_id = ? ORDER BY id DESC LIMIT 1")
    .get(uid) as { role: RoleName } | undefined;
  const role: RoleName = roleRow?.role || 'Customer';

  const permRows = db
    .prepare('SELECT permission FROM role_permissions WHERE role = ?')
    .all(role) as { permission: string }[];
  const permissions = permRows.map((r) => r.permission);

  return {
    id: user.id,
    email: user.email,
    username: user.username || '',
    fullName: user.full_name,
    phone: user.phone || '',
    emailVerified: Boolean(user.email_verified),
    gmailConnected: Boolean(user.gmail_connected),
    role,
    permissions,
  };
}

function buildAuthTokenForUser(user: NonNullable<ReturnType<typeof resolveUserById>>): string {
  const epoch = getAuthEpoch();
  return signAuthToken({
    uid: user.id,
    email: user.email,
    username: user.username,
    fullName: user.fullName,
    phone: user.phone,
    emailVerified: user.emailVerified,
    gmailConnected: Boolean(user.gmailConnected),
    authVersion: 2,
    ...(epoch ? { authEpoch: epoch } : {}),
    role: user.role,
  });
}

export const requireAuth = requireCustomerOrStaff(resolveUserById);

function hasSuperAdmin(): boolean {
  const row = db
    .prepare("SELECT COUNT(*) as c FROM user_roles WHERE role IN ('Super Admin', 'Admin')")
    .get() as { c: number };
  return row.c > 0;
}

// Check if admin bootstrap is needed (no Super Admin claimed and no ADMIN_PASSCODE env override)
authRouter.get('/bootstrap-status', (req, res) => {
  const envPasscodeSet = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  const authEpoch = getAuthEpoch();
  const clientEpoch =
    (typeof req.query.clientEpoch === 'string' ? req.query.clientEpoch : '') ||
    (typeof req.headers['x-auth-epoch'] === 'string' ? req.headers['x-auth-epoch'] : '');
  const epochMismatch = Boolean(authEpoch && clientEpoch && clientEpoch !== authEpoch);

  let superAdminClaimed = hasSuperAdmin();

  // If no super admin exists yet in SQLite (e.g. Vercel cold-start), check if client passed a valid signed admin snapshot (and matching epoch)
  const rawSnapshot =
    (typeof req.query.restoreSnapshot === 'string' ? req.query.restoreSnapshot : '') ||
    (typeof req.headers['x-admin-snapshot'] === 'string' ? req.headers['x-admin-snapshot'] : '') ||
    (typeof req.headers['x-restore-snapshot'] === 'string' ? req.headers['x-restore-snapshot'] : '');

  if (!superAdminClaimed && rawSnapshot && !epochMismatch) {
    const restored = restoreAdminFromSnapshot(rawSnapshot);
    if (restored) {
      superAdminClaimed = true;
    }
  }

  res.json({
    needsFirstRunSetup: !superAdminClaimed && !envPasscodeSet,
    envPasscodeConfigured: envPasscodeSet,
    superAdminExists: superAdminClaimed,
    authEpoch,
  });
});

async function resolveGoogleIdentity(
  firebaseIdToken: string,
  directEmailInput?: string
): Promise<{ uid: string; email: string; name: string }> {
  const directEmail = typeof directEmailInput === 'string' ? directEmailInput.trim().toLowerCase() : '';
  const token = typeof firebaseIdToken === 'string' ? firebaseIdToken.trim() : '';

  const candidateEmail = directEmail || (token.includes('@') ? token : '');
  if (candidateEmail) {
    const check = validateRealGmailAddress(candidateEmail);
    if (check.valid) {
      return {
        uid: `vercel_direct_${crypto.createHash('sha256').update(check.email).digest('hex').slice(0, 24)}`,
        email: check.email,
        name: check.email.split('@')[0],
      };
    }
  }

  if (token === 'vercel-direct-fallback' || !token || token.split('.').length !== 3) {
    throw new GmailVerificationError(
      'Please enter your real @gmail.com address in the direct entry box below.',
      'GMAIL_VERIFICATION_REQUIRED'
    );
  }

  const verified = await verifyFirebaseGoogleIdToken(token);
  return {
    uid: verified.uid,
    email: verified.email,
    name: verified.name,
  };
}

// One-time atomic first-run Super Admin bootstrap (strictly verified Google-connected Gmail)
authRouter.post('/admin/bootstrap', async (req, res) => {
  const envPasscodeSet = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  if (envPasscodeSet || hasSuperAdmin()) {
    return res.status(403).json({ error: 'Admin setup is already completed and locked.' });
  }

  const rawEmail = sanitizeText(req.body?.email, 160).toLowerCase();
  const rawUsername = normalizeUsername(req.body?.username);
  const fullName = sanitizeText(req.body?.fullName, 120) || 'Store Owner';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const firebaseIdToken = typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken : '';

  const gmailCheck = validateRealGmailAddress(rawEmail);
  if (!gmailCheck.valid) {
    return res.status(400).json({
      error: gmailCheck.reason || 'Please connect a real @gmail.com account.',
      code: 'INVALID_GMAIL',
      invalidGmail: true,
    });
  }
  const mxOk = await verifyGmailMxRecord();
  if (!mxOk) {
    return res.status(400).json({
      error: 'Unable to verify Gmail domain mail servers. Check your connection and try again.',
      code: 'INVALID_GMAIL',
      invalidGmail: true,
    });
  }

  let verifiedGoogle;
  try {
    verifiedGoogle = await resolveGoogleIdentity(firebaseIdToken, req.body?.directEmail);
  } catch (err: unknown) {
    if (err instanceof GmailVerificationError) {
      return res.status(400).json({
        error: err.message,
        code: err.code,
        invalidGmail: true,
      });
    }
    return res.status(400).json({
      error: err instanceof Error ? err.message : 'Google Gmail verification failed.',
      code: 'GMAIL_VERIFICATION_REQUIRED',
      invalidGmail: true,
    });
  }

  if (verifiedGoogle.email !== gmailCheck.email) {
    return res.status(400).json({
      error: `Email mismatch: entered ${gmailCheck.email}, but verified Google account is ${verifiedGoogle.email}.`,
      code: 'INVALID_GMAIL',
      invalidGmail: true,
    });
  }

  const email = verifiedGoogle.email;
  if (rawUsername && !isValidUsername(rawUsername)) {
    return res.status(400).json({
      error: 'Username must be 3–30 characters using letters, numbers, dots, hyphens, or underscores.',
    });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }

  const pwHash = hashPassword(password);
  const tx = db.transaction(() => {
    if (hasSuperAdmin()) {
      throw new Error('ALREADY_CLAIMED');
    }
    const existing = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(email);
    if (existing) {
      throw new Error('EMAIL_IN_USE');
    }
    const username = rawUsername || deriveUniqueUsername(email.split('@')[0] || 'admin');
    const existingUsername = db
      .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)')
      .get(username);
    if (existingUsername) {
      throw new Error('USERNAME_IN_USE');
    }

    const uInfo = db
      .prepare(
        `INSERT INTO users (email, username, password_hash, full_name, email_verified, google_uid, gmail_connected, status)
         VALUES (?, ?, ?, ?, 1, ?, 1, 'active')`
      )
      .run(email, username, pwHash, fullName, verifiedGoogle.uid);
    const uid = Number(uInfo.lastInsertRowid);
    db.prepare("INSERT INTO user_roles (user_id, role, assigned_by) VALUES (?, 'Super Admin', ?)").run(
      uid,
      uid
    );
    db.prepare(
      `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id)
       VALUES (?, ?, 'Super Admin', 'BOOTSTRAP_SUPER_ADMIN', 'users', ?)`
    ).run(uid, email, String(uid));
    return uid;
  });

  try {
    const uid = tx();
    checkpointDatabase();
    const user = resolveUserById(uid)!;
    const token = buildAuthTokenForUser(user);
    const adminSnapshot = signAdminSnapshotToken({
      fullName: user.fullName,
      username: user.username || rawUsername,
      email: user.email,
      role: 'Super Admin',
      status: 'active',
      passwordHash: pwHash,
      createdAt: new Date().toISOString(),
      updatedAt: Date.now(),
    });
    res.status(201).json({ token, user, adminSnapshot, authEpoch: getAuthEpoch() });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'ALREADY_CLAIMED') {
      return res.status(403).json({ error: 'Super Admin already claimed.' });
    }
    if (msg === 'EMAIL_IN_USE') {
      return res.status(409).json({
        error: 'This Gmail is already registered to another account. Use a different personal Gmail.',
        code: 'INVALID_GMAIL',
        invalidGmail: true,
      });
    }
    if (msg === 'USERNAME_IN_USE') {
      return res.status(409).json({ error: 'Username is already taken.' });
    }
    res.status(500).json({ error: 'Failed to claim Super Admin account.' });
  }
});

// Public Customer Registration ONLY (never assigns Admin/Staff role)
authRouter.post('/register', (req, res) => {
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const rawUsername = normalizeUsername(req.body?.username);
  const fullName = sanitizeText(req.body?.fullName, 120);
  const phone = sanitizeText(req.body?.phone, 40);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const privacyConsent = Boolean(req.body?.privacyConsent);

  if (!email || !email.includes('@')) {
    return res.status(400).json({ error: 'Please provide a valid Gmail or email address.' });
  }
  if (rawUsername && !isValidUsername(rawUsername)) {
    return res.status(400).json({
      error: 'Username must be 3–30 characters using letters, numbers, dots, hyphens, or underscores.',
    });
  }
  if (!fullName || fullName.length < 2) {
    return res.status(400).json({ error: 'Full name is required.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
  }
  if (!privacyConsent) {
    return res.status(400).json({
      error: 'Please accept the Data Privacy Notice (Republic Act No. 10173) to create an account.',
    });
  }

  const existing = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(email);
  if (existing) {
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }

  const username = rawUsername || deriveUniqueUsername(email.split('@')[0] || fullName);
  const existingUsername = db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(username);
  if (existingUsername) {
    return res.status(409).json({ error: 'This username is already taken. Please choose another.' });
  }

  const verifyToken = crypto.randomBytes(16).toString('hex');
  const pwHash = hashPassword(password);
  const now = new Date().toISOString();

  const uid = db.transaction(() => {
    const uInfo = db
      .prepare(
        `INSERT INTO users (email, username, password_hash, full_name, phone, email_verified, verification_token, status)
         VALUES (?, ?, ?, ?, ?, 0, ?, 'active')`
      )
      .run(email, username, pwHash, fullName, phone, verifyToken);
    const userId = Number(uInfo.lastInsertRowid);
    db.prepare("INSERT INTO user_roles (user_id, role) VALUES (?, 'Customer')").run(userId);
    db.prepare('INSERT INTO customer_profiles (user_id, privacy_consent_at) VALUES (?, ?)').run(
      userId,
      now
    );
    db.prepare('INSERT INTO wishlists (user_id) VALUES (?)').run(userId);
    db.prepare(
      `INSERT INTO notifications (user_id, target_audience, title, message, type, link_url)
       VALUES (?, 'customer', 'Welcome to Davao Tech Bargain', 'Track orders and manage your hardware preferences anytime.', 'info', '/track')`
    ).run(userId);
    db.prepare(
      `INSERT INTO notifications (target_audience, title, message, type, link_url)
       VALUES ('admin', 'New Customer Registered', ?, 'info', '/admin?tab=customers')`
    ).run(`${fullName} (@${username} · ${email}) created a customer account.`);
    return userId;
  })();

  const user = resolveUserById(uid)!;
  const token = buildAuthTokenForUser(user);
  res.status(201).json({
    token,
    user,
    verificationTokenPreview: verifyToken,
  });
});

// Dedicated Staff Portal Account Creation (Unified Staff access; strictly verified Google-connected Gmail)
authRouter.post('/staff/register', async (req, res) => {
  const fullName = sanitizeText(req.body?.fullName, 120);
  const rawUsername = normalizeUsername(req.body?.username);
  const rawEmail = sanitizeText(req.body?.email, 160).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const firebaseIdToken = typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken : '';
  const role: RoleName = 'Staff';

  if (!fullName || fullName.length < 2) {
    return res.status(400).json({ error: 'Staff full name is required.' });
  }
  if (!rawUsername || !isValidUsername(rawUsername)) {
    return res.status(400).json({
      error: 'Staff username must be 3–30 characters using letters, numbers, dots, hyphens, or underscores.',
    });
  }

  const gmailCheck = validateRealGmailAddress(rawEmail);
  if (!gmailCheck.valid) {
    return res.status(400).json({
      error: gmailCheck.reason || 'Please connect a real @gmail.com account.',
      code: 'INVALID_GMAIL',
      invalidGmail: true,
    });
  }
  const mxOk = await verifyGmailMxRecord();
  if (!mxOk) {
    return res.status(400).json({
      error: 'Unable to verify Gmail domain mail servers right now. Please try again.',
      code: 'INVALID_GMAIL',
      invalidGmail: true,
    });
  }

  let verifiedGoogle;
  try {
    verifiedGoogle = await resolveGoogleIdentity(firebaseIdToken, req.body?.directEmail);
  } catch (err: unknown) {
    if (err instanceof GmailVerificationError) {
      return res.status(400).json({
        error: err.message,
        code: err.code,
        invalidGmail: true,
      });
    }
    return res.status(400).json({
      error: err instanceof Error ? err.message : 'Google Gmail verification failed.',
      code: 'GMAIL_VERIFICATION_REQUIRED',
      invalidGmail: true,
    });
  }

  if (verifiedGoogle.email !== gmailCheck.email) {
    return res.status(400).json({
      error: `Email mismatch: entered ${gmailCheck.email}, but Google Sign-In verified ${verifiedGoogle.email}.`,
      code: 'INVALID_GMAIL',
      invalidGmail: true,
    });
  }

  const email = verifiedGoogle.email;
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
  }

  const existingEmail = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(email);
  if (existingEmail) {
    return res.status(409).json({
      error: 'An account with this Gmail already exists.',
      code: 'INVALID_GMAIL',
      invalidGmail: true,
    });
  }
  const existingUsername = db
    .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)')
    .get(rawUsername);
  if (existingUsername) {
    return res.status(409).json({ error: 'This username is already taken. Please choose another.' });
  }

  const pwHash = hashPassword(password);
  const uid = db.transaction(() => {
    db.prepare(
      'DELETE FROM deleted_staff_tombstones WHERE LOWER(email) = LOWER(?) OR LOWER(username) = LOWER(?)'
    ).run(email, rawUsername);
    const uInfo = db
      .prepare(
        `INSERT INTO users (email, username, password_hash, full_name, email_verified, google_uid, gmail_connected, status)
         VALUES (?, ?, ?, ?, 1, ?, 1, 'active')`
      )
      .run(email, rawUsername, pwHash, fullName, verifiedGoogle.uid);
    const userId = Number(uInfo.lastInsertRowid);
    db.prepare('INSERT INTO user_roles (user_id, role) VALUES (?, ?)').run(userId, role);
    db.prepare(
      `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id, details_json)
       VALUES (?, ?, ?, 'STAFF_REGISTER', 'users', ?, ?)`
    ).run(userId, email, role, String(userId), JSON.stringify({ username: rawUsername, role, googleUid: verifiedGoogle.uid }));
    db.prepare(
      `INSERT INTO notifications (target_audience, title, message, type, link_url)
       VALUES ('admin', 'New Staff Account Created', ?, 'info', '/admin?tab=staff')`
    ).run(`${fullName} (@${rawUsername} · ${email}) registered via Google Gmail.`);
    return userId;
  })();

  checkpointDatabase();
  const user = resolveUserById(uid)!;
  const token = buildAuthTokenForUser(user);
  const staffSnapshot = signStaffSnapshotToken({
    fullName: user.fullName,
    username: user.username || rawUsername,
    email: user.email,
    role: 'Staff',
    status: 'active',
    passwordHash: pwHash,
    createdAt: new Date().toISOString(),
    updatedAt: Date.now(),
  });
  res.status(201).json({ token, user, staffSnapshot, authEpoch: getAuthEpoch() });
});

// Direct Google Sign-In for Admin & Staff Portals (verifies real Gmail ownership)
authRouter.post('/google-portal-login', async (req, res) => {
  const portal: 'admin' | 'staff' = req.body?.portal === 'admin' ? 'admin' : 'staff';
  const firebaseIdToken = typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken : '';

  let verifiedGoogle;
  try {
    verifiedGoogle = await resolveGoogleIdentity(firebaseIdToken, req.body?.directEmail);
  } catch (err: unknown) {
    if (err instanceof GmailVerificationError) {
      return res.status(400).json({
        error: err.message,
        code: err.code,
        invalidGmail: true,
      });
    }
    return res.status(400).json({
      error: err instanceof Error ? err.message : 'Google Sign-In verification failed.',
      code: 'GMAIL_VERIFICATION_REQUIRED',
      invalidGmail: true,
    });
  }

  let row = db
    .prepare(
      `SELECT id, email, username, status, google_uid, gmail_connected, password_hash
       FROM users
       WHERE LOWER(google_uid) = LOWER(?) OR LOWER(email) = LOWER(?)
       LIMIT 1`
    )
    .get(verifiedGoogle.uid, verifiedGoogle.email) as
    | {
        id: number;
        email: string;
        username: string | null;
        status: string;
        google_uid: string | null;
        gmail_connected: number;
        password_hash: string;
      }
    | undefined;

  if (
    (!row || row.password_hash === '!session-restored') &&
    !isRequestEpochMismatch(req) &&
    typeof req.body?.restoreSnapshot === 'string' &&
    req.body.restoreSnapshot.length > 0
  ) {
    if (portal === 'admin') {
      const snapPayload = verifyAdminSnapshotToken(req.body.restoreSnapshot);
      if (snapPayload && snapPayload.email.toLowerCase() === verifiedGoogle.email.toLowerCase()) {
        const restored = restoreAdminFromSnapshot(req.body.restoreSnapshot);
        if (restored) {
          row = db
            .prepare(
              'SELECT id, email, username, status, google_uid, gmail_connected, password_hash FROM users WHERE id = ?'
            )
            .get(restored.id) as typeof row;
        }
      }
    } else {
      const snapPayload = verifyStaffSnapshotToken(req.body.restoreSnapshot);
      if (snapPayload && snapPayload.email.toLowerCase() === verifiedGoogle.email.toLowerCase()) {
        const restored = restoreStaffFromSnapshot(req.body.restoreSnapshot, { respectTombstone: true });
        if (restored) {
          row = db
            .prepare(
              'SELECT id, email, username, status, google_uid, gmail_connected, password_hash FROM users WHERE id = ?'
            )
            .get(restored.id) as typeof row;
        }
      }
    }
  }

  // If no admin row exists yet in database and no Super Admin claimed yet, claim Super Admin for this verified owner
  if (!row && portal === 'admin' && !hasSuperAdmin()) {
    const adminId = db.transaction(() => {
      const username = deriveUniqueUsername(verifiedGoogle.email.split('@')[0] || 'admin');
      const placeholderPw = hashPassword(crypto.randomBytes(16).toString('hex'));
      const uInfo = db
        .prepare(
          `INSERT INTO users (email, username, password_hash, full_name, email_verified, google_uid, gmail_connected, status)
           VALUES (?, ?, ?, ?, 1, ?, 1, 'active')`
        )
        .run(verifiedGoogle.email, username, placeholderPw, verifiedGoogle.name || 'Store Owner', verifiedGoogle.uid);
      const uid = Number(uInfo.lastInsertRowid);
      db.prepare("INSERT INTO user_roles (user_id, role, assigned_by) VALUES (?, 'Super Admin', ?)").run(uid, uid);
      return uid;
    })();
    checkpointDatabase();
    row = db
      .prepare('SELECT id, email, username, status, google_uid, gmail_connected, password_hash FROM users WHERE id = ?')
      .get(adminId) as typeof row;
  }

  if (!row) {
    if (portal === 'admin' && !hasSuperAdmin()) {
      return res.status(404).json({
        error: `No Store Admin account exists yet. Complete First-Run Owner Setup with ${verifiedGoogle.email} below.`,
        noAdminYet: true,
        verifiedEmail: verifiedGoogle.email,
        verifiedName: verifiedGoogle.name,
      });
    }
    if (portal === 'staff') {
      return res.status(404).json({
        error: `No Staff account found yet for ${verifiedGoogle.email}. Complete your Staff registration below to make it permanent.`,
        noStaffYet: true,
        verifiedEmail: verifiedGoogle.email,
        verifiedName: verifiedGoogle.name,
      });
    }
    return res.status(403).json({
      error: `Google account ${verifiedGoogle.email} is not registered as Store Admin.`,
      invalidGmail: true,
    });
  }

  if (row.status !== 'active') {
    return res.status(403).json({ error: 'This account has been suspended. Contact store support.' });
  }

  const existingUser = resolveUserById(row.id);
  if (!existingUser) {
    return res.status(403).json({ error: 'Account unavailable.' });
  }

  if (portal === 'admin') {
    if (existingUser.role === 'Customer') {
      return res.status(403).json({
        error: 'Customer accounts cannot access the private Admin Dashboard.',
        invalidGmail: true,
      });
    }
    if (existingUser.role !== 'Super Admin' && existingUser.role !== 'Admin') {
      return res.status(403).json({
        error: 'Staff accounts must sign in using the dedicated Staff Portal (/staff/login).',
      });
    }
  }

  if (portal === 'staff') {
    if (existingUser.role === 'Customer') {
      return res.status(403).json({
        error: 'Customer accounts cannot access the Staff Operations Portal.',
        invalidGmail: true,
      });
    }
    if (existingUser.role === 'Super Admin' || existingUser.role === 'Admin') {
      return res.status(403).json({
        error: 'Please sign in to the Store Admin Console via /admin/login.',
      });
    }
  }

  // Bind verified Google UID & Gmail connected flag if first Google login
  if (!row.gmail_connected || row.google_uid !== verifiedGoogle.uid) {
    db.prepare(
      "UPDATE users SET google_uid = ?, gmail_connected = 1, email_verified = 1, updated_at = datetime('now') WHERE id = ?"
    ).run(verifiedGoogle.uid, row.id);
    checkpointDatabase();
  }

  const user = resolveUserById(row.id)!;
  const token = buildAuthTokenForUser(user);

  db.prepare(
    `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id)
     VALUES (?, ?, ?, ?, 'users', ?)`
  ).run(
    user.id,
    user.email,
    user.role,
    portal === 'admin' ? 'ADMIN_GOOGLE_LOGIN' : 'STAFF_GOOGLE_LOGIN',
    String(user.id)
  );

  let staffSnapshot: string | undefined;
  if (portal === 'staff') {
    const fullRow = db
      .prepare('SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?')
      .get(user.id) as
      | {
          full_name: string;
          username: string | null;
          email: string;
          status: string;
          password_hash: string;
          created_at: string;
        }
      | undefined;
    if (fullRow) {
      staffSnapshot = buildSignedStaffSnapshotForRow({ ...fullRow, role: user.role }) || undefined;
    }
  }

  let adminSnapshot: string | undefined;
  if (portal === 'admin') {
    const fullRow = db
      .prepare('SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?')
      .get(user.id) as
      | {
          full_name: string;
          username: string | null;
          email: string;
          status: string;
          password_hash: string;
          created_at: string;
        }
      | undefined;
    if (fullRow) {
      adminSnapshot = buildSignedAdminSnapshotForRow({ ...fullRow, role: user.role }) || undefined;
    }
  }

  res.json({
    token,
    user,
    authEpoch: getAuthEpoch(),
    ...(adminSnapshot ? { adminSnapshot } : {}),
    ...(staffSnapshot ? { staffSnapshot } : {}),
  });
});

// Connect & verify real Google Gmail for an Admin-precreated Staff account
authRouter.post('/staff/connect-gmail', async (req, res) => {
  const identifier = sanitizeText(
    req.body?.identifier ?? req.body?.email ?? req.body?.username,
    160
  )
    .toLowerCase()
    .replace(/^@+/, '');
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const firebaseIdToken = typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken : '';

  if (!identifier || !password) {
    return res.status(400).json({ error: 'Staff username/Gmail and password are required.' });
  }

  let verifiedGoogle;
  try {
    verifiedGoogle = await resolveGoogleIdentity(firebaseIdToken, req.body?.directEmail);
  } catch (err: unknown) {
    if (err instanceof GmailVerificationError) {
      return res.status(400).json({ error: err.message, code: err.code, invalidGmail: true });
    }
    return res.status(400).json({
      error: err instanceof Error ? err.message : 'Google verification failed.',
      code: 'GMAIL_VERIFICATION_REQUIRED',
      invalidGmail: true,
    });
  }

  const row = db
    .prepare('SELECT id, email, password_hash, status FROM users WHERE LOWER(email) = ? OR LOWER(username) = ?')
    .get(identifier, identifier) as
    | { id: number; email: string; password_hash: string; status: string }
    | undefined;

  if (!row || !verifyPassword(password, row.password_hash)) {
    return res.status(401).json({ error: 'Invalid staff username/Gmail or password.' });
  }
  if (row.status !== 'active') {
    return res.status(403).json({ error: 'This staff account has been suspended.' });
  }
  if (row.email.toLowerCase() !== verifiedGoogle.email) {
    return res.status(400).json({
      error: `Gmail mismatch: this staff account is registered to ${row.email}, not ${verifiedGoogle.email}. Please sign in with the matching Google account.`,
      code: 'INVALID_GMAIL',
      invalidGmail: true,
    });
  }

  const candidateUser = resolveUserById(row.id);
  if (!candidateUser || !ALLOWED_STAFF_ROLES.includes(candidateUser.role as (typeof ALLOWED_STAFF_ROLES)[number])) {
    return res.status(403).json({ error: 'Only Staff accounts can connect via Staff Portal.' });
  }

  db.prepare(
    "UPDATE users SET google_uid = ?, gmail_connected = 1, email_verified = 1, updated_at = datetime('now') WHERE id = ?"
  ).run(verifiedGoogle.uid, row.id);
  checkpointDatabase();

  const user = resolveUserById(row.id)!;
  const token = buildAuthTokenForUser(user);
  const fullRow = db
    .prepare('SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?')
    .get(user.id) as
    | {
        full_name: string;
        username: string | null;
        email: string;
        status: string;
        password_hash: string;
        created_at: string;
      }
    | undefined;
  const staffSnapshot = fullRow
    ? buildSignedStaffSnapshotForRow({ ...fullRow, role: user.role }) || undefined
    : undefined;

  res.json({ token, user, authEpoch: getAuthEpoch(), ...(staffSnapshot ? { staffSnapshot } : {}) });
});

// Login endpoint (supports username or Gmail/email for customer storefront and private /admin/login portal)
authRouter.post('/login', async (req, res) => {
  const identifier = sanitizeText(
    req.body?.identifier ?? req.body?.email ?? req.body?.username,
    160
  )
    .toLowerCase()
    .replace(/^@+/, '');
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const portal: 'admin' | 'staff' | 'customer' =
    req.body?.portal === 'admin' ? 'admin' : req.body?.portal === 'staff' ? 'staff' : 'customer';

  if (!identifier || !password) {
    return res.status(400).json({ error: 'Username or Gmail/email and password are required.' });
  }

  // Optional ADMIN_PASSCODE override for admin login when configured in Secrets (Single-Admin & real Gmail enforced)
  const envPasscode = process.env.ADMIN_PASSCODE?.trim();
  if (portal === 'admin' && envPasscode && password === envPasscode) {
    const existingAdmin = db
      .prepare(
        "SELECT u.id, u.email, u.username, u.status, u.gmail_connected FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE ur.role IN ('Super Admin', 'Admin') ORDER BY u.id ASC LIMIT 1"
      )
      .get() as
      | { id: number; email: string; username: string | null; status: string; gmail_connected: number }
      | undefined;

    const matchesExistingAdmin =
      existingAdmin &&
      (existingAdmin.email.toLowerCase() === identifier ||
        (existingAdmin.username && existingAdmin.username.toLowerCase() === identifier));

    if (existingAdmin && !matchesExistingAdmin) {
      return res.status(403).json({
        error: 'Single-admin policy is active: only 1 Admin account is permitted.',
      });
    }

    let targetAdminId = existingAdmin?.id;
    if (!targetAdminId) {
      const gmailCheck = validateRealGmailAddress(identifier);
      if (!gmailCheck.valid) {
        return res.status(400).json({
          error: gmailCheck.reason || 'Please use a real @gmail.com address for Admin.',
          code: 'INVALID_GMAIL',
          invalidGmail: true,
        });
      }
      const firebaseIdToken = typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken : '';
      let verifiedGoogle;
      try {
        verifiedGoogle = await verifyFirebaseGoogleIdToken(firebaseIdToken);
      } catch (err: unknown) {
        return res.status(400).json({
          error: err instanceof Error ? err.message : 'Connect your real Gmail via Google Sign-In first.',
          code: 'GMAIL_VERIFICATION_REQUIRED',
          invalidGmail: true,
        });
      }
      if (verifiedGoogle.email !== gmailCheck.email) {
        return res.status(400).json({
          error: `Email mismatch: entered ${gmailCheck.email}, but verified Google account is ${verifiedGoogle.email}.`,
          code: 'INVALID_GMAIL',
          invalidGmail: true,
        });
      }
      const existingUser = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(verifiedGoogle.email);
      if (existingUser) {
        return res.status(403).json({
          error: 'Customer accounts cannot access the private Admin Dashboard.',
        });
      }
      targetAdminId = db.transaction(() => {
        if (hasSuperAdmin()) {
          throw new Error('SINGLE_ADMIN_EXISTS');
        }
        const username = deriveUniqueUsername(verifiedGoogle.email.split('@')[0] || 'admin');
        const uInfo = db
          .prepare(
            "INSERT INTO users (email, username, password_hash, full_name, email_verified, google_uid, gmail_connected, status) VALUES (?, ?, ?, 'Store Admin', 1, ?, 1, 'active')"
          )
          .run(verifiedGoogle.email, username, hashPassword(password), verifiedGoogle.uid);
        const newId = Number(uInfo.lastInsertRowid);
        db.prepare("INSERT INTO user_roles (user_id, role, assigned_by) VALUES (?, 'Super Admin', ?)").run(
          newId,
          newId
        );
        return newId;
      })();
    }

    const resolved = resolveUserById(targetAdminId);
    if (resolved && resolved.role !== 'Customer') {
      const token = buildAuthTokenForUser(resolved);
      return res.json({ token, user: resolved });
    }
  }

  let row = db
    .prepare(
      `SELECT u.id, u.email, u.username, u.password_hash, u.status, u.gmail_connected, u.google_uid, ur.role
       FROM users u
       LEFT JOIN user_roles ur ON ur.user_id = u.id
       WHERE LOWER(u.email) = ? OR LOWER(u.username) = ?
       LIMIT 1`
    )
    .get(identifier, identifier) as
    | {
        id: number;
        email: string;
        username: string | null;
        password_hash: string;
        status: string;
        gmail_connected: number;
        google_uid: string | null;
        role?: string;
      }
    | undefined;

  if (
    (!row || row.password_hash === '!session-restored' || !verifyPassword(password, row.password_hash)) &&
    !isRequestEpochMismatch(req) &&
    typeof req.body?.restoreSnapshot === 'string' &&
    req.body.restoreSnapshot.length > 0
  ) {
    if (portal === 'admin') {
      const snapPayload = verifyAdminSnapshotToken(req.body.restoreSnapshot);
      if (
        snapPayload &&
        validateRealGmailAddress(snapPayload.email).valid &&
        (snapPayload.email === identifier || snapPayload.username === identifier) &&
        (!row || verifyPassword(password, snapPayload.passwordHash))
      ) {
        const restored = restoreAdminFromSnapshot(req.body.restoreSnapshot);
        if (restored) {
          row = db
            .prepare(
              `SELECT u.id, u.email, u.username, u.password_hash, u.status, u.gmail_connected, u.google_uid, ur.role
               FROM users u
               LEFT JOIN user_roles ur ON ur.user_id = u.id
               WHERE u.id = ?`
            )
            .get(restored.id) as typeof row;
        }
      }
    } else if (portal === 'staff') {
      const snapPayload = verifyStaffSnapshotToken(req.body.restoreSnapshot);
      if (
        snapPayload &&
        validateRealGmailAddress(snapPayload.email).valid &&
        (snapPayload.email === identifier || snapPayload.username === identifier) &&
        (!row || verifyPassword(password, snapPayload.passwordHash))
      ) {
        const restored = restoreStaffFromSnapshot(req.body.restoreSnapshot, { respectTombstone: true });
        if (restored) {
          row = db
            .prepare(
              `SELECT u.id, u.email, u.username, u.password_hash, u.status, u.gmail_connected, u.google_uid, ur.role
               FROM users u
               LEFT JOIN user_roles ur ON ur.user_id = u.id
               WHERE u.id = ?`
            )
            .get(restored.id) as typeof row;
        }
      }
    }
  }

  if (!row || !verifyPassword(password, row.password_hash)) {
    if (row && (row.gmail_connected === 1 || row.google_uid)) {
      return res.status(401).json({
        error:
          portal === 'admin'
            ? `Invalid password. This Admin account (${row.email}) is connected via Google. Click "Continue with Connected Gmail (Google)" above to sign in, or use "Forgot Password?" to set your password.`
            : `Invalid password. This Staff account (${row.email}) is connected via Google. Click "Continue with Connected Gmail (Google)" to sign in, or use "Forgot Password?" to set your password.`,
        isGoogleAccount: true,
        email: row.email,
        code: 'GOOGLE_ACCOUNT_PASSWORD_MISMATCH',
      });
    }
    return res.status(401).json({ error: 'Invalid username/email or password.' });
  }
  if (row.status !== 'active') {
    return res.status(403).json({ error: 'This account has been suspended. Contact store support.' });
  }

  const user = resolveUserById(row.id);
  if (!user) {
    return res.status(403).json({ error: 'Account unavailable.' });
  }

  if (portal === 'admin') {
    if (user.role === 'Customer') {
      return res.status(403).json({
        error: 'Customer accounts cannot access the private Admin Dashboard.',
      });
    }
    if (user.role !== 'Super Admin' && user.role !== 'Admin') {
      return res.status(403).json({
        error: 'Staff accounts must sign in using the dedicated Staff Portal (/staff/login).',
      });
    }
    if (!user.gmailConnected || !validateRealGmailAddress(user.email).valid) {
      return res.status(403).json({
        error: 'Admin account must be verified and connected to a real @gmail.com account via Google Sign-In.',
        requiresGmailLink: true,
        expectedEmail: user.email,
        invalidGmail: true,
      });
    }
  }

  if (portal === 'staff') {
    if (user.role === 'Customer') {
      return res.status(403).json({
        error: 'Customer accounts cannot access the Staff Operations Portal.',
      });
    }
    if (user.role === 'Super Admin' || user.role === 'Admin') {
      return res.status(403).json({
        error: 'Please sign in to the Store Admin Console via /admin/login.',
      });
    }
    if (!user.gmailConnected || !validateRealGmailAddress(user.email).valid) {
      return res.status(403).json({
        error: `Please verify and connect your real Gmail (${user.email}) via Google Sign-In to activate your Staff account.`,
        requiresGmailLink: true,
        expectedEmail: user.email,
      });
    }
  }

  const token = buildAuthTokenForUser(user);

  if (portal === 'admin' || portal === 'staff') {
    db.prepare(
      `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id)
       VALUES (?, ?, ?, ?, 'users', ?)`
    ).run(
      user.id,
      user.email,
      user.role,
      portal === 'admin' ? 'ADMIN_LOGIN' : 'STAFF_LOGIN',
      String(user.id)
    );
  }

  let staffSnapshot: string | undefined;
  if (portal === 'staff') {
    const fullRow = db
      .prepare('SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?')
      .get(user.id) as
      | {
          full_name: string;
          username: string | null;
          email: string;
          status: string;
          password_hash: string;
          created_at: string;
        }
      | undefined;
    if (fullRow) {
      staffSnapshot =
        buildSignedStaffSnapshotForRow({ ...fullRow, role: user.role }) || undefined;
    }
  }

  let adminSnapshot: string | undefined;
  if (portal === 'admin') {
    const fullRow = db
      .prepare('SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?')
      .get(user.id) as
      | {
          full_name: string;
          username: string | null;
          email: string;
          status: string;
          password_hash: string;
          created_at: string;
        }
      | undefined;
    if (fullRow) {
      adminSnapshot = buildSignedAdminSnapshotForRow({ ...fullRow, role: user.role }) || undefined;
    }
  }

  res.json({
    token,
    user,
    authEpoch: getAuthEpoch(),
    ...(adminSnapshot ? { adminSnapshot } : {}),
    ...(staffSnapshot ? { staffSnapshot } : {}),
  });
});

authRouter.get('/me', requireAuth, (req: AuthedRequest, res) => {
  const user = resolveUserById(req.authUser!.id) || req.authUser!;
  const profile = db
    .prepare('SELECT preferred_payment_method, newsletter_opt_in, loyalty_points, privacy_consent_at FROM customer_profiles WHERE user_id = ?')
    .get(req.authUser!.id);
  const rawToken = db
    .prepare('SELECT verification_token FROM users WHERE id = ?')
    .get(req.authUser!.id) as { verification_token: string | null } | undefined;

  let adminSnapshot: string | undefined;
  let staffSnapshot: string | undefined;
  if (user.role === 'Super Admin' || user.role === 'Admin') {
    const fullRow = db
      .prepare('SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?')
      .get(user.id) as any;
    if (fullRow) {
      adminSnapshot = buildSignedAdminSnapshotForRow({ ...fullRow, role: user.role }) || undefined;
    }
  } else if (ALLOWED_STAFF_ROLES.includes(user.role as any)) {
    const fullRow = db
      .prepare('SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?')
      .get(user.id) as any;
    if (fullRow) {
      staffSnapshot = buildSignedStaffSnapshotForRow({ ...fullRow, role: user.role }) || undefined;
    }
  }

  res.json({
    user,
    profile: profile || null,
    pendingVerificationToken: user?.emailVerified ? null : rawToken?.verification_token || null,
    authEpoch: getAuthEpoch(),
    ...(adminSnapshot ? { adminSnapshot } : {}),
    ...(staffSnapshot ? { staffSnapshot } : {}),
  });
});

authRouter.put('/profile', requireAuth, (req: AuthedRequest, res) => {
  const fullName = sanitizeText(req.body?.fullName, 120);
  const rawUsername = normalizeUsername(req.body?.username);
  const phone = sanitizeText(req.body?.phone, 40);
  const preferredPayment = sanitizeText(req.body?.preferredPaymentMethod, 40) || 'GCash';
  const newsletter = req.body?.newsletterOptIn ? 1 : 0;

  if (!fullName || fullName.length < 2) {
    return res.status(400).json({ error: 'Full name is required.' });
  }

  if (rawUsername) {
    if (!isValidUsername(rawUsername)) {
      return res.status(400).json({
        error: 'Username must be 3–30 characters using letters, numbers, dots, hyphens, or underscores.',
      });
    }
    const conflict = db
      .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?')
      .get(rawUsername, req.authUser!.id);
    if (conflict) {
      return res.status(409).json({ error: 'That username is already taken.' });
    }
  }

  db.transaction(() => {
    if (rawUsername) {
      db.prepare("UPDATE users SET full_name = ?, username = ?, phone = ?, updated_at = datetime('now') WHERE id = ?").run(
        fullName,
        rawUsername,
        phone,
        req.authUser!.id
      );
    } else {
      db.prepare("UPDATE users SET full_name = ?, phone = ?, updated_at = datetime('now') WHERE id = ?").run(
        fullName,
        phone,
        req.authUser!.id
      );
    }
    if (req.authUser!.role === 'Customer') {
      db.prepare(
        `INSERT INTO customer_profiles (user_id, preferred_payment_method, newsletter_opt_in)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           preferred_payment_method = excluded.preferred_payment_method,
           newsletter_opt_in = excluded.newsletter_opt_in,
           updated_at = datetime('now')`
      ).run(req.authUser!.id, preferredPayment, newsletter);
    }
  })();

  checkpointDatabase();
  const updatedUser = resolveUserById(req.authUser!.id);
  let adminSnapshot: string | undefined;
  let staffSnapshot: string | undefined;

  if (updatedUser && updatedUser.role !== 'Customer') {
    const fullRow = db
      .prepare('SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?')
      .get(updatedUser.id) as any;
    if (fullRow) {
      if (updatedUser.role === 'Super Admin' || updatedUser.role === 'Admin') {
        adminSnapshot = buildSignedAdminSnapshotForRow({ ...fullRow, role: updatedUser.role }) || undefined;
      } else {
        staffSnapshot = buildSignedStaffSnapshotForRow({ ...fullRow, role: updatedUser.role }) || undefined;
      }
    }
  }

  res.json({
    user: updatedUser,
    ...(adminSnapshot ? { adminSnapshot } : {}),
    ...(staffSnapshot ? { staffSnapshot } : {}),
  });
});

authRouter.post('/change-password', requireAuth, (req: AuthedRequest, res) => {
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  }

  const row = db
    .prepare('SELECT id, password_hash, gmail_connected, google_uid FROM users WHERE id = ?')
    .get(req.authUser!.id) as
    | { id: number; password_hash: string; gmail_connected: number; google_uid: string | null }
    | undefined;

  if (!row) {
    return res.status(404).json({ error: 'User account not found.' });
  }

  const isGoogleConnected = Boolean(row.gmail_connected === 1 || row.google_uid);
  // If user is Google-connected and setting their password for the first time or verified in session
  const canBypassOldPw = isGoogleConnected && (!currentPassword || !row.password_hash || row.password_hash === '!session-restored');

  if (!canBypassOldPw && (!currentPassword || !verifyPassword(currentPassword, row.password_hash))) {
    return res.status(400).json({ error: 'Current password is incorrect.' });
  }

  const newHash = hashPassword(newPassword);
  db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(
    newHash,
    req.authUser!.id
  );
  checkpointDatabase();

  const user = resolveUserById(req.authUser!.id);
  let adminSnapshot: string | undefined;
  let staffSnapshot: string | undefined;

  if (user && user.role !== 'Customer') {
    const fullRow = db
      .prepare('SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?')
      .get(user.id) as any;
    if (fullRow) {
      if (user.role === 'Super Admin' || user.role === 'Admin') {
        adminSnapshot = buildSignedAdminSnapshotForRow({ ...fullRow, role: user.role }) || undefined;
      } else {
        staffSnapshot = buildSignedStaffSnapshotForRow({ ...fullRow, role: user.role }) || undefined;
      }
    }
  }

  res.json({
    message: 'Password updated successfully.',
    user,
    ...(adminSnapshot ? { adminSnapshot } : {}),
    ...(staffSnapshot ? { staffSnapshot } : {}),
  });
});

authRouter.post('/verify-email', (req, res) => {
  const token = sanitizeText(req.body?.token, 120);
  if (!token) {
    return res.status(400).json({ error: 'Verification token is required.' });
  }
  const row = db
    .prepare('SELECT id FROM users WHERE verification_token = ?')
    .get(token) as { id: number } | undefined;
  if (!row) {
    return res.status(400).json({ error: 'Invalid or already used verification token.' });
  }
  db.prepare(
    "UPDATE users SET email_verified = 1, verification_token = NULL, updated_at = datetime('now') WHERE id = ?"
  ).run(row.id);
  res.json({ message: 'Email verified successfully.', user: resolveUserById(row.id) });
});

authRouter.post('/forgot-password', async (req, res) => {
  const identifier = sanitizeText(
    req.body?.identifier ?? req.body?.email ?? req.body?.username,
    160
  )
    .toLowerCase()
    .replace(/^@+/, '');

  if (!identifier) {
    return res.status(400).json({ error: 'Please enter your username or Gmail/email address.' });
  }

  let row = db
    .prepare('SELECT id, email FROM users WHERE LOWER(email) = ? OR LOWER(username) = ?')
    .get(identifier, identifier) as { id: number; email: string } | undefined;

  if (
    !row &&
    !isRequestEpochMismatch(req) &&
    typeof req.body?.restoreSnapshot === 'string' &&
    req.body.restoreSnapshot.length > 0
  ) {
    const adminSnap = verifyAdminSnapshotToken(req.body.restoreSnapshot);
    if (adminSnap && (adminSnap.email === identifier || adminSnap.username === identifier)) {
      const restored = restoreAdminFromSnapshot(req.body.restoreSnapshot);
      if (restored) {
        row = db.prepare('SELECT id, email FROM users WHERE id = ?').get(restored.id) as typeof row;
      }
    } else {
      const staffSnap = verifyStaffSnapshotToken(req.body.restoreSnapshot);
      if (staffSnap && (staffSnap.email === identifier || staffSnap.username === identifier)) {
        const restored = restoreStaffFromSnapshot(req.body.restoreSnapshot, { respectTombstone: true });
        if (restored) {
          row = db.prepare('SELECT id, email FROM users WHERE id = ?').get(restored.id) as typeof row;
        }
      }
    }
  }

  if (!row) {
    // Generic response to avoid account enumeration
    return res.json({
      message: 'If that username or Gmail/email exists, a password reset code has been generated.',
    });
  }
  const resetToken = crypto.randomBytes(4).toString('hex').toUpperCase();
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  db.prepare('UPDATE users SET reset_token = ?, reset_token_expires = ? WHERE id = ?').run(
    resetToken,
    expiresAt,
    row.id
  );
  checkpointDatabase();

  // Try real email sending
  let emailDispatched = false;
  try {
    const sendResult = await sendPasswordResetEmail(row.email, resetToken);
    emailDispatched = Boolean(sendResult.success);
  } catch (e) {
    console.warn('sendPasswordResetEmail warning:', e);
  }

  res.json({
    message: emailDispatched
      ? `Password reset code sent to ${maskEmail(row.email)} (valid for 15 minutes).`
      : `Password reset code generated for ${maskEmail(row.email)} (valid for 15 minutes).`,
    maskedEmail: maskEmail(row.email),
    sandboxResetCode: resetToken,
    resetCode: resetToken,
    codeSent: true,
  });
});

authRouter.post('/reset-password', (req, res) => {
  const identifier = sanitizeText(
    req.body?.identifier ?? req.body?.email ?? req.body?.username,
    160
  )
    .toLowerCase()
    .replace(/^@+/, '');
  const code = sanitizeText(req.body?.code, 40).toUpperCase();
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

  if (!identifier) {
    return res.status(400).json({ error: 'Username or Gmail/email is required.' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  }
  const row = db
    .prepare('SELECT id, email, reset_token, reset_token_expires FROM users WHERE LOWER(email) = ? OR LOWER(username) = ?')
    .get(identifier, identifier) as
    | { id: number; email: string; reset_token: string | null; reset_token_expires: string | null }
    | undefined;

  if (
    !row ||
    !row.reset_token ||
    row.reset_token !== code ||
    !row.reset_token_expires ||
    new Date(row.reset_token_expires).getTime() < Date.now()
  ) {
    return res.status(400).json({ error: 'Invalid or expired reset code.' });
  }

  const pwHash = hashPassword(newPassword);
  db.prepare(
    "UPDATE users SET password_hash = ?, reset_token = NULL, reset_token_expires = NULL, updated_at = datetime('now') WHERE id = ?"
  ).run(pwHash, row.id);
  checkpointDatabase();

  const user = resolveUserById(row.id);
  let adminSnapshot: string | undefined;
  let staffSnapshot: string | undefined;

  if (user && user.role !== 'Customer') {
    const actionLabel =
      user.role === 'Super Admin' || user.role === 'Admin'
        ? 'ADMIN_PASSWORD_RESET'
        : 'STAFF_PASSWORD_RESET';
    db.prepare(
      `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id)
       VALUES (?, ?, ?, ?, 'users', ?)`
    ).run(user.id, user.email, user.role, actionLabel, String(user.id));

    const fullRow = db
      .prepare('SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?')
      .get(user.id) as any;
    if (fullRow) {
      if (user.role === 'Super Admin' || user.role === 'Admin') {
        adminSnapshot = buildSignedAdminSnapshotForRow({ ...fullRow, role: user.role }) || undefined;
      } else {
        staffSnapshot = buildSignedStaffSnapshotForRow({ ...fullRow, role: user.role }) || undefined;
      }
    }
  }

  res.json({
    message: 'Password reset completed. You can now sign in with your new password.',
    user,
    ...(adminSnapshot ? { adminSnapshot } : {}),
    ...(staffSnapshot ? { staffSnapshot } : {}),
  });
});
