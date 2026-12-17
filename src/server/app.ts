import 'dotenv/config';
import express, { type Express } from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import { db, initializeDatabase } from './db.ts';
import { IS_VERCEL, getBundledDataDir, getUploadsRootDir } from './paths.ts';
import { authRouter } from './routes-auth.ts';
import { storeRouter } from './routes-store.ts';
import { adminRouter } from './routes-admin.ts';
import { staffRouter } from './routes-staff.ts';
import { registerSseClient } from './realtime.ts';

let dbInitialized = false;

export function createApiApp(): Express {
  if (!dbInitialized) {
    initializeDatabase();
    dbInitialized = true;
  }

  const writableUploadsRoot = getUploadsRootDir();
  const writableProductUploadsDir = path.join(writableUploadsRoot, 'products');
  fs.mkdirSync(writableProductUploadsDir, { recursive: true });

  const bundledUploadsRoot = path.join(getBundledDataDir(), 'uploads');
  const bundledProductUploadsDir = path.join(bundledUploadsRoot, 'products');

  const app = express();
  app.set('trust proxy', 1);

  // Security headers (allow cross-device asset/API loading, AI Studio preview iframe, Firebase Auth popups & Vite dev scripts)
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      originAgentCluster: false,
      frameguard: false,
    })
  );

  // Cross-device / cross-origin CORS headers & preflight handling (reflect explicit Origin, never wildcard with credentials)
  app.use((req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (origin && (origin.startsWith('https://') || origin.startsWith('http://'))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, x-auth-epoch, x-admin-snapshot, x-restore-snapshot, x-requested-with'
    );
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    next();
  });

  // Restore /uploads/* subpath when rewritten from Vercel via /api?__upload=$1
  app.use((req, _res, next) => {
    const uploadSubpath = req.query.__upload;
    if (typeof uploadSubpath === 'string' && uploadSubpath.length > 0) {
      const clean = uploadSubpath.replace(/^\/+/, '');
      req.url = `/uploads/${clean}`;
    }
    next();
  });

  // Serve uploaded product images safely (writable dir -> bundled dir -> SQLite fallback)
  app.use('/uploads', express.static(writableUploadsRoot));
  if (bundledUploadsRoot !== writableUploadsRoot && fs.existsSync(bundledUploadsRoot)) {
    app.use('/uploads', express.static(bundledUploadsRoot));
  }

  app.get('/uploads/products/:file', (req, res) => {
    const fileName = req.params.file;
    if (!/^[A-Za-z0-9._-]+$/.test(fileName)) {
      return res.status(400).end();
    }

    const writablePath = path.join(writableProductUploadsDir, fileName);
    if (fs.existsSync(writablePath)) {
      return res.sendFile(writablePath);
    }

    const bundledPath = path.join(bundledProductUploadsDir, fileName);
    if (fs.existsSync(bundledPath)) {
      return res.sendFile(bundledPath);
    }

    const row = db
      .prepare('SELECT mime_type, data FROM uploaded_assets WHERE filename = ?')
      .get(fileName) as { mime_type: string; data: Buffer } | undefined;
    if (!row) {
      return res.status(404).end();
    }

    try {
      fs.mkdirSync(writableProductUploadsDir, { recursive: true });
      fs.writeFileSync(writablePath, row.data);
    } catch {
      // Ignore disk cache write errors and serve directly from SQLite
    }

    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.type(row.mime_type).send(row.data);
  });

  // Preserve raw JSON body for PayMongo webhook HMAC verification & allow base64 image uploads
  app.use(
    express.json({
      limit: '10mb',
      verify: (req, _res, buf) => {
        (req as unknown as { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 250,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    message: { error: 'Too many authentication attempts. Please try again shortly.' },
  });

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 1200,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, runtime: IS_VERCEL ? 'vercel' : 'node' });
  });

  app.get('/api/events', (req, res) => {
    registerSseClient(req, res);
  });

  app.use('/api/auth', authLimiter, authRouter);
  app.use('/api/admin', apiLimiter, adminRouter);
  app.use('/api/staff', apiLimiter, staffRouter);
  app.use('/api', apiLimiter, storeRouter);

  return app;
}
