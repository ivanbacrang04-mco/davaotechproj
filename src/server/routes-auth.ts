import crypto from 'node:crypto';
import { Router } from 'express';
import { db } from './db.ts';
import { IS_VERCEL } from './paths.ts';
import {
  hashPassword,
  verifyPassword,
  signAuthToken,
  sanitizeText,
  requireCustomerOrStaff,
  type AuthedRequest,
  type TokenPayload,
} from './security.ts';
import type { RoleName } from '../shared/types.ts';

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
    .prepare("SELECT id, email, username, full_name, phone, email_verified, status FROM users WHERE id = ?")
    .get(uid) as
    | { id: number; email: string; username: string | null; full_name: string; phone: string; email_verified: number; status: string }
    | undefined;
  if (!user) {
    if (IS_VERCEL && fallbackPayload && fallbackPayload.uid === uid && fallbackPayload.role) {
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
        role: fallbackPayload.role,
        permissions: permRows.map((r) => r.permission),
      };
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
    role,
    permissions,
  };
}

function buildAuthTokenForUser(user: NonNullable<ReturnType<typeof resolveUserById>>): string {
  return signAuthToken({
    uid: user.id,
    email: user.email,
    username: user.username,
    fullName: user.fullName,
    phone: user.phone,
    emailVerified: user.emailVerified,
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
authRouter.get('/bootstrap-status', (_req, res) => {
  const envPasscodeSet = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  const superAdminClaimed = hasSuperAdmin();
  res.json({
    needsFirstRunSetup: !superAdminClaimed && !envPasscodeSet,
    envPasscodeConfigured: envPasscodeSet,
    superAdminExists: superAdminClaimed,
  });
});

// One-time atomic first-run Super Admin bootstrap
authRouter.post('/admin/bootstrap', (req, res) => {
  const envPasscodeSet = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  if (envPasscodeSet || hasSuperAdmin()) {
    return res.status(403).json({ error: 'Admin setup is already completed and locked.' });
  }

  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const rawUsername = normalizeUsername(req.body?.username);
  const fullName = sanitizeText(req.body?.fullName, 120) || 'Store Owner';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!email || !email.includes('@')) {
    return res.status(400).json({ error: 'Valid administrator email is required.' });
  }
  if (rawUsername && !isValidUsername(rawUsername)) {
    return res.status(400).json({
      error: 'Username must be 3–30 characters using letters, numbers, dots, hyphens, or underscores.',
    });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }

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

    const pwHash = hashPassword(password);
    const uInfo = db
      .prepare(
        "INSERT INTO users (email, username, password_hash, full_name, email_verified, status) VALUES (?, ?, ?, ?, 1, 'active')"
      )
      .run(email, username, pwHash, fullName);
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
    const user = resolveUserById(uid)!;
    const token = buildAuthTokenForUser(user);
    res.status(201).json({ token, user });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'ALREADY_CLAIMED') {
      return res.status(403).json({ error: 'Super Admin already claimed.' });
    }
    if (msg === 'EMAIL_IN_USE') {
      return res.status(409).json({ error: 'Email is already registered.' });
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

// Dedicated Staff Portal Account Creation (Unified Staff access; never Admin/Super Admin)
authRouter.post('/staff/register', (req, res) => {
  const fullName = sanitizeText(req.body?.fullName, 120);
  const rawUsername = normalizeUsername(req.body?.username);
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const role: RoleName = 'Staff';

  if (!fullName || fullName.length < 2) {
    return res.status(400).json({ error: 'Staff full name is required.' });
  }
  if (!rawUsername || !isValidUsername(rawUsername)) {
    return res.status(400).json({
      error: 'Staff username must be 3–30 characters using letters, numbers, dots, hyphens, or underscores.',
    });
  }
  if (!email || !email.includes('@')) {
    return res.status(400).json({ error: 'Please provide a valid Gmail or email address.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
  }

  const existingEmail = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(email);
  if (existingEmail) {
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }
  const existingUsername = db
    .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)')
    .get(rawUsername);
  if (existingUsername) {
    return res.status(409).json({ error: 'This username is already taken. Please choose another.' });
  }

  const pwHash = hashPassword(password);
  const uid = db.transaction(() => {
    const uInfo = db
      .prepare(
        "INSERT INTO users (email, username, password_hash, full_name, email_verified, status) VALUES (?, ?, ?, ?, 1, 'active')"
      )
      .run(email, rawUsername, pwHash, fullName);
    const userId = Number(uInfo.lastInsertRowid);
    db.prepare('INSERT INTO user_roles (user_id, role) VALUES (?, ?)').run(userId, role);
    db.prepare(
      `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id, details_json)
       VALUES (?, ?, ?, 'STAFF_REGISTER', 'users', ?, ?)`
    ).run(userId, email, role, String(userId), JSON.stringify({ username: rawUsername, role }));
    db.prepare(
      `INSERT INTO notifications (target_audience, title, message, type, link_url)
       VALUES ('admin', 'New Staff Account Created', ?, 'info', '/admin?tab=staff')`
    ).run(`${fullName} (@${rawUsername}) registered via the Staff Login portal.`);
    return userId;
  })();

  const user = resolveUserById(uid)!;
  const token = buildAuthTokenForUser(user);
  res.status(201).json({ token, user });
});

// Login endpoint (supports username or Gmail/email for customer storefront and private /admin/login portal)
authRouter.post('/login', (req, res) => {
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

  // Optional ADMIN_PASSCODE override for admin login when configured in Secrets (Single-Admin enforced)
  const envPasscode = process.env.ADMIN_PASSCODE?.trim();
  if (portal === 'admin' && envPasscode && password === envPasscode) {
    const existingAdmin = db
      .prepare(
        "SELECT u.id, u.email, u.username, u.status FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE ur.role IN ('Super Admin', 'Admin') ORDER BY u.id ASC LIMIT 1"
      )
      .get() as { id: number; email: string; username: string | null; status: string } | undefined;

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
      if (!identifier.includes('@')) {
        return res.status(400).json({
          error: 'Please enter a valid Gmail or email address for initial Admin login.',
        });
      }
      const existingUser = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(identifier);
      if (existingUser) {
        return res.status(403).json({
          error: 'Customer accounts cannot access the private Admin Dashboard.',
        });
      }
      targetAdminId = db.transaction(() => {
        if (hasSuperAdmin()) {
          throw new Error('SINGLE_ADMIN_EXISTS');
        }
        const username = deriveUniqueUsername(identifier.split('@')[0] || 'admin');
        const uInfo = db
          .prepare(
            "INSERT INTO users (email, username, password_hash, full_name, email_verified, status) VALUES (?, ?, ?, 'Store Admin', 1, 'active')"
          )
          .run(identifier, username, hashPassword(password));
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

  const row = db
    .prepare('SELECT id, password_hash, status FROM users WHERE LOWER(email) = ? OR LOWER(username) = ?')
    .get(identifier, identifier) as { id: number; password_hash: string; status: string } | undefined;

  if (!row || !verifyPassword(password, row.password_hash)) {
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

  res.json({ token, user });
});

authRouter.get('/me', requireAuth, (req: AuthedRequest, res) => {
  const user = resolveUserById(req.authUser!.id) || req.authUser!;
  const profile = db
    .prepare('SELECT preferred_payment_method, newsletter_opt_in, loyalty_points, privacy_consent_at FROM customer_profiles WHERE user_id = ?')
    .get(req.authUser!.id);
  const rawToken = db
    .prepare('SELECT verification_token FROM users WHERE id = ?')
    .get(req.authUser!.id) as { verification_token: string | null } | undefined;

  res.json({
    user,
    profile: profile || null,
    pendingVerificationToken: user?.emailVerified ? null : rawToken?.verification_token || null,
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

  res.json({ user: resolveUserById(req.authUser!.id) });
});

authRouter.post('/change-password', requireAuth, (req: AuthedRequest, res) => {
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  }

  const row = db
    .prepare('SELECT password_hash FROM users WHERE id = ?')
    .get(req.authUser!.id) as { password_hash: string } | undefined;

  if (!row || !verifyPassword(currentPassword, row.password_hash)) {
    return res.status(400).json({ error: 'Current password is incorrect.' });
  }

  db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(
    hashPassword(newPassword),
    req.authUser!.id
  );
  res.json({ message: 'Password updated successfully.' });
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

authRouter.post('/forgot-password', (req, res) => {
  const identifier = sanitizeText(
    req.body?.identifier ?? req.body?.email ?? req.body?.username,
    160
  )
    .toLowerCase()
    .replace(/^@+/, '');

  if (!identifier) {
    return res.status(400).json({ error: 'Please enter your username or Gmail/email address.' });
  }

  const row = db
    .prepare('SELECT id, email FROM users WHERE LOWER(email) = ? OR LOWER(username) = ?')
    .get(identifier, identifier) as { id: number; email: string } | undefined;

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
  res.json({
    message: `Password reset code generated for ${maskEmail(row.email)} (valid for 15 minutes).`,
    maskedEmail: maskEmail(row.email),
    sandboxResetCode: process.env.NODE_ENV === 'production' ? undefined : resetToken,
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

  db.prepare(
    "UPDATE users SET password_hash = ?, reset_token = NULL, reset_token_expires = NULL, updated_at = datetime('now') WHERE id = ?"
  ).run(hashPassword(newPassword), row.id);

  const user = resolveUserById(row.id);
  if (user && user.role !== 'Customer') {
    const actionLabel =
      user.role === 'Super Admin' || user.role === 'Admin'
        ? 'ADMIN_PASSWORD_RESET'
        : 'STAFF_PASSWORD_RESET';
    db.prepare(
      `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id)
       VALUES (?, ?, ?, ?, 'users', ?)`
    ).run(user.id, user.email, user.role, actionLabel, String(user.id));
  }

  res.json({ message: 'Password reset completed. You can now sign in with your new password.' });
});
