import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response, NextFunction } from 'express';
import { IS_VERCEL, getBundledDataDir, getWritableDataDir } from './paths.ts';
import { validateRealGmailAddress } from '../shared/gmail.ts';
import type { RoleName } from '../shared/types.ts';

let cachedFirebaseProjectId: string | null = null;
function getFirebaseProjectId(): string {
  if (cachedFirebaseProjectId) return cachedFirebaseProjectId;
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
      if (parsed.projectId) {
        cachedFirebaseProjectId = parsed.projectId;
        return parsed.projectId;
      }
    }
  } catch {
    // ignore read error
  }
  cachedFirebaseProjectId = 'gen-lang-client-0532258850';
  return cachedFirebaseProjectId;
}

let cachedGoogleCerts: {
  certs: Record<string, string>;
  expiresAt: number;
  googleEpochSec: number;
  fetchedAtMs: number;
} | null = null;
async function fetchGoogleSecureTokenCerts(): Promise<{
  certs: Record<string, string>;
  nowSec: number;
}> {
  if (cachedGoogleCerts && cachedGoogleCerts.expiresAt > Date.now()) {
    const elapsedSec = Math.max(0, Math.floor((Date.now() - cachedGoogleCerts.fetchedAtMs) / 1000));
    return {
      certs: cachedGoogleCerts.certs,
      nowSec: cachedGoogleCerts.googleEpochSec + elapsedSec,
    };
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!resp.ok) {
    throw new Error('Unable to verify Google Sign-In certificate right now. Please try again.');
  }
  const certs = (await resp.json()) as Record<string, string>;
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600;
  const dateHeader = resp.headers.get('date');
  const parsedDateMs = dateHeader ? Date.parse(dateHeader) : NaN;
  const nowLocalMs = Date.now();
  const googleEpochSec = Number.isFinite(parsedDateMs)
    ? Math.floor(parsedDateMs / 1000)
    : Math.floor(nowLocalMs / 1000);
  cachedGoogleCerts = {
    certs,
    expiresAt: nowLocalMs + maxAgeSec * 1000,
    googleEpochSec,
    fetchedAtMs: nowLocalMs,
  };
  return { certs, nowSec: googleEpochSec };
}

let cachedGmailMxOk: { ok: boolean; expiresAt: number } | null = null;
export async function verifyGmailMxRecord(): Promise<boolean> {
  if (cachedGmailMxOk && cachedGmailMxOk.expiresAt > Date.now()) {
    return cachedGmailMxOk.ok;
  }
  try {
    const records = await dns.resolveMx('gmail.com');
    const ok = Array.isArray(records) && records.length > 0;
    cachedGmailMxOk = { ok, expiresAt: Date.now() + 3600 * 1000 };
    return ok;
  } catch {
    // If DNS is temporarily unavailable in sandbox, do not false-reject gmail.com
    return true;
  }
}

export interface VerifiedGoogleGmailIdentity {
  uid: string;
  email: string;
  name: string;
  emailVerified: true;
}

export class GmailVerificationError extends Error {
  code: string;
  invalidGmail: boolean;
  constructor(message: string, code = 'INVALID_GMAIL') {
    super(message);
    this.code = code;
    this.invalidGmail = true;
  }
}

export async function verifyFirebaseGoogleIdToken(
  idToken: string
): Promise<VerifiedGoogleGmailIdentity> {
  const cleanToken = typeof idToken === 'string' ? idToken.trim() : '';
  if (!cleanToken || cleanToken.split('.').length !== 3) {
    throw new GmailVerificationError(
      'Google Sign-In verification is required. Connect a real @gmail.com account first.',
      'GMAIL_VERIFICATION_REQUIRED'
    );
  }

  const [headerB64, payloadB64, sigB64] = cleanToken.split('.');
  let header: { alg?: string; kid?: string } = {};
  let payload: Record<string, unknown> = {};
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
  } catch {
    throw new GmailVerificationError('Malformed Google verification token.', 'INVALID_GMAIL');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new GmailVerificationError('Invalid Google token algorithm or key ID.', 'INVALID_GMAIL');
  }

  const certBundle = await fetchGoogleSecureTokenCerts();
  let effectiveNowSec = certBundle.nowSec;
  const certPem = certBundle.certs[header.kid];
  if (!certPem) {
    cachedGoogleCerts = null;
    const freshBundle = await fetchGoogleSecureTokenCerts();
    effectiveNowSec = freshBundle.nowSec;
    if (!freshBundle.certs[header.kid]) {
      throw new GmailVerificationError(
        'Google Sign-In certificate could not be verified. Please reconnect Google.',
        'INVALID_GMAIL'
      );
    }
    const verifierFresh = crypto.createVerify('RSA-SHA256');
    verifierFresh.update(`${headerB64}.${payloadB64}`);
    if (!verifierFresh.verify(freshBundle.certs[header.kid], Buffer.from(sigB64, 'base64url'))) {
      throw new GmailVerificationError('Invalid Google Sign-In signature.', 'INVALID_GMAIL');
    }
  } else {
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    if (!verifier.verify(certPem, Buffer.from(sigB64, 'base64url'))) {
      throw new GmailVerificationError('Invalid Google Sign-In signature.', 'INVALID_GMAIL');
    }
  }

  const projectId = getFirebaseProjectId();
  const nowSec = effectiveNowSec;
  const exp = Number(payload.exp || 0);
  const iat = Number(payload.iat || 0);
  const authTime = Number(payload.auth_time || 0);
  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';

  if (
    payload.aud !== projectId ||
    payload.iss !== `https://securetoken.google.com/${projectId}` ||
    !sub ||
    exp <= nowSec ||
    iat > nowSec + 300 ||
    authTime > nowSec + 300
  ) {
    throw new GmailVerificationError(
      'Google Sign-In session expired or project mismatch. Please sign in with Google again.',
      'GMAIL_VERIFICATION_REQUIRED'
    );
  }

  const firebaseMeta = (payload.firebase || {}) as { sign_in_provider?: string };
  if (firebaseMeta.sign_in_provider !== 'google.com') {
    throw new GmailVerificationError(
      'Account must be connected directly using Google Sign-In.',
      'GMAIL_VERIFICATION_REQUIRED'
    );
  }

  if (payload.email_verified !== true) {
    throw new GmailVerificationError(
      'Your Google account email is not verified. Use a verified Gmail account.',
      'INVALID_GMAIL'
    );
  }

  const gmailCheck = validateRealGmailAddress(payload.email);
  if (!gmailCheck.valid) {
    throw new GmailVerificationError(
      gmailCheck.reason || 'Only real @gmail.com Google accounts are permitted.',
      'INVALID_GMAIL'
    );
  }

  return {
    uid: sub,
    email: gmailCheck.email,
    name: typeof payload.name === 'string' ? payload.name.trim() : '',
    emailVerified: true,
  };
}

let cachedFallbackSecret: string | null = null;

function deriveVercelFallbackSecret(): string {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    const raw = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf8') : 'dtb-vercel-default';
    return crypto
      .createHash('sha256')
      .update(`dtb-auth-token-secret:${raw}`)
      .digest('hex');
  } catch {
    return crypto
      .createHash('sha256')
      .update('dtb-auth-token-secret:fallback')
      .digest('hex');
  }
}

function getFallbackSecret(): string {
  if (cachedFallbackSecret) return cachedFallbackSecret;
  const bundledSecretPath = path.join(getBundledDataDir(), '.auth_secret');
  const writableSecretPath = path.join(getWritableDataDir(), '.auth_secret');
  try {
    for (const candidate of [writableSecretPath, bundledSecretPath]) {
      if (fs.existsSync(candidate)) {
        const existing = fs.readFileSync(candidate, 'utf8').trim();
        if (existing.length >= 32) {
          cachedFallbackSecret = existing;
          return existing;
        }
      }
    }
    if (IS_VERCEL) {
      cachedFallbackSecret = deriveVercelFallbackSecret();
      return cachedFallbackSecret;
    }
    fs.mkdirSync(path.dirname(writableSecretPath), { recursive: true });
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(writableSecretPath, generated, { mode: 0o600 });
    cachedFallbackSecret = generated;
    return generated;
  } catch {
    cachedFallbackSecret = IS_VERCEL
      ? deriveVercelFallbackSecret()
      : crypto.randomBytes(32).toString('hex');
    return cachedFallbackSecret;
  }
}

function getTokenSecret(): string {
  return process.env.AUTH_TOKEN_SECRET?.trim() || getFallbackSecret();
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export interface TokenPayload {
  uid: number;
  email: string;
  username?: string;
  fullName?: string;
  phone?: string;
  emailVerified?: boolean;
  gmailConnected?: boolean;
  authVersion?: number;
  authEpoch?: string;
  role: RoleName;
  iat?: number;
  exp: number;
}

export function signAuthToken(payload: Omit<TokenPayload, 'exp'>, ttlSeconds = 60 * 60 * 12): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const full: TokenPayload = {
    ...payload,
    iat: nowSec,
    exp: nowSec + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(full)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyAuthToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(encoded)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenPayload;
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export interface StaffSnapshotPayload {
  kind: 'staff_snapshot';
  fullName: string;
  username: string;
  email: string;
  role: 'Staff' | 'Sales Staff' | 'Inventory Staff' | 'Payment Staff';
  status: 'active' | 'suspended';
  passwordHash: string;
  createdAt?: string;
  updatedAt: number;
}

export interface AdminSnapshotPayload {
  kind: 'admin_snapshot';
  fullName: string;
  username: string;
  email: string;
  role: 'Super Admin' | 'Admin';
  status: 'active' | 'suspended';
  passwordHash: string;
  createdAt?: string;
  updatedAt: number;
}

const ALLOWED_SNAPSHOT_STAFF_ROLES = ['Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff'] as const;
const ALLOWED_SNAPSHOT_ADMIN_ROLES = ['Super Admin', 'Admin'] as const;

export function signStaffSnapshotToken(payload: Omit<StaffSnapshotPayload, 'kind'>): string {
  const full: StaffSnapshotPayload = {
    kind: 'staff_snapshot',
    ...payload,
  };
  const encoded = Buffer.from(JSON.stringify(full)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(`staff:${encoded}`)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyStaffSnapshotToken(token: string): StaffSnapshotPayload | null {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(`staff:${encoded}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as StaffSnapshotPayload;
    if (
      parsed.kind !== 'staff_snapshot' ||
      typeof parsed.email !== 'string' ||
      !parsed.email.includes('@') ||
      typeof parsed.username !== 'string' ||
      !/^[a-z0-9._-]{3,30}$/.test(parsed.username.toLowerCase()) ||
      typeof parsed.fullName !== 'string' ||
      parsed.fullName.trim().length < 2 ||
      !ALLOWED_SNAPSHOT_STAFF_ROLES.includes(parsed.role as (typeof ALLOWED_SNAPSHOT_STAFF_ROLES)[number]) ||
      (parsed.status !== 'active' && parsed.status !== 'suspended') ||
      typeof parsed.passwordHash !== 'string' ||
      !parsed.passwordHash.includes(':')
    ) {
      return null;
    }
    return {
      ...parsed,
      email: parsed.email.trim().toLowerCase(),
      username: parsed.username.trim().toLowerCase(),
      fullName: parsed.fullName.trim().slice(0, 120),
    };
  } catch {
    return null;
  }
}

export function signAdminSnapshotToken(payload: Omit<AdminSnapshotPayload, 'kind'>): string {
  const full: AdminSnapshotPayload = {
    kind: 'admin_snapshot',
    ...payload,
  };
  const encoded = Buffer.from(JSON.stringify(full)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(`admin:${encoded}`)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyAdminSnapshotToken(token: string): AdminSnapshotPayload | null {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(`admin:${encoded}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as AdminSnapshotPayload;
    if (
      parsed.kind !== 'admin_snapshot' ||
      typeof parsed.email !== 'string' ||
      !parsed.email.includes('@') ||
      typeof parsed.username !== 'string' ||
      !/^[a-z0-9._-]{3,30}$/.test(parsed.username.toLowerCase()) ||
      typeof parsed.fullName !== 'string' ||
      parsed.fullName.trim().length < 2 ||
      !ALLOWED_SNAPSHOT_ADMIN_ROLES.includes(parsed.role as (typeof ALLOWED_SNAPSHOT_ADMIN_ROLES)[number]) ||
      (parsed.status !== 'active' && parsed.status !== 'suspended') ||
      typeof parsed.passwordHash !== 'string' ||
      !parsed.passwordHash.includes(':')
    ) {
      return null;
    }
    return {
      ...parsed,
      email: parsed.email.trim().toLowerCase(),
      username: parsed.username.trim().toLowerCase(),
      fullName: parsed.fullName.trim().slice(0, 120),
    };
  } catch {
    return null;
  }
}

export function getSandboxWebhookSecret(): string {
  return process.env.PAYMONGO_WEBHOOK_SECRET?.trim() || getTokenSecret();
}

export function signPayMongoStyleWebhook(rawBody: string, timestamp: number, secret: string): string {
  const signedPayload = `${timestamp}.${rawBody}`;
  const sig = crypto.createHmac('sha256', secret).update(signedPayload).digest('hex');
  return `t=${timestamp},te=${sig},li=${sig}`;
}

export function verifyPayMongoWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!signatureHeader) return false;
  const pairs = signatureHeader.split(',').reduce<Record<string, string>>((acc, part) => {
    const [k, v] = part.split('=');
    if (k && v) acc[k.trim()] = v.trim();
    return acc;
  }, {});
  const t = pairs.t;
  const candidateSig = pairs.li || pairs.te;
  if (!t || !candidateSig) return false;

  // Reject replay timestamps older than 10 minutes
  const ts = Number(t);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 600) {
    return false;
  }

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${t}.${rawBody}`)
    .digest('hex');
  const a = Buffer.from(candidateSig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function sanitizeText(value: unknown, maxLen = 500): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

export function normalizeHttpUrlInput(raw: unknown, maxLen = 600): { value: string; valid: boolean } {
  const clean = sanitizeText(raw, maxLen);
  if (!clean) return { value: '', valid: true };
  if (clean.startsWith('/')) return { value: clean, valid: false };
  const candidate = /^https?:\/\//i.test(clean)
    ? clean
    : /^[a-z0-9.-]+\.[a-z]{2,}(?:[/:?#].*)?$/i.test(clean)
    ? `https://${clean}`
    : clean;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { value: clean, valid: false };
    }
    return { value: parsed.toString().slice(0, maxLen), valid: true };
  } catch {
    return { value: clean, valid: false };
  }
}

export function isValidHttpUrl(url: string): boolean {
  if (!url) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export interface AuthedRequest extends Request {
  authUser?: {
    id: number;
    email: string;
    username?: string;
    fullName: string;
    phone?: string;
    emailVerified?: boolean;
    gmailConnected?: boolean;
    role: RoleName;
    permissions: string[];
  };
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim() || null;
}

export function requireCustomerOrStaff(
  resolveUser: (uid: number, fallbackPayload?: TokenPayload) => AuthedRequest['authUser'] | null
) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const payload = verifyAuthToken(token);
    if (!payload) {
      return res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    }
    const user = resolveUser(payload.uid, payload);
    if (!user) {
      return res.status(401).json({ error: 'Account unavailable or suspended.' });
    }
    req.authUser = user;
    next();
  };
}

export function requirePermission(permission: string) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (req.authUser.role === 'Customer') {
      return res.status(403).json({ error: 'Staff authorization required.' });
    }
    if (
      req.authUser.role === 'Super Admin' ||
      req.authUser.permissions.includes('*') ||
      req.authUser.permissions.includes(permission)
    ) {
      return next();
    }
    return res.status(403).json({ error: `Permission denied: requires ${permission}.` });
  };
}
