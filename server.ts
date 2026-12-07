import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { db, initializeDatabase } from './src/server/db.ts';
import { authRouter } from './src/server/routes-auth.ts';
import { storeRouter } from './src/server/routes-store.ts';
import { adminRouter } from './src/server/routes-admin.ts';
import { staffRouter } from './src/server/routes-staff.ts';
import { registerSseClient } from './src/server/realtime.ts';

async function startServer() {
  initializeDatabase();

  const uploadsRoot = path.resolve(process.cwd(), 'data/uploads');
  const productUploadsDir = path.join(uploadsRoot, 'products');
  fs.mkdirSync(productUploadsDir, { recursive: true });

  const app = express();
  const httpServer = http.createServer(app);
  const PORT = Number(process.env.PORT) || 3000;

  app.set('trust proxy', 1);

  // Security headers (allow AI Studio preview iframe, Firebase Auth popups & Vite dev inline scripts)
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      frameguard: false,
    })
  );

  // Serve uploaded product images safely (disk first, SQLite fallback)
  app.use('/uploads', express.static(uploadsRoot));
  app.get('/uploads/products/:file', (req, res) => {
    const fileName = req.params.file;
    if (!/^[A-Za-z0-9._-]+$/.test(fileName)) {
      return res.status(400).end();
    }
    const diskPath = path.join(productUploadsDir, fileName);
    if (fs.existsSync(diskPath)) {
      return res.sendFile(diskPath);
    }
    const row = db
      .prepare('SELECT mime_type, data FROM uploaded_assets WHERE filename = ?')
      .get(fileName) as { mime_type: string; data: Buffer } | undefined;
    if (!row) {
      return res.status(404).end();
    }
    try {
      fs.mkdirSync(productUploadsDir, { recursive: true });
      fs.writeFileSync(diskPath, row.data);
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
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many authentication attempts. Please try again shortly.' },
  });

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
  });

  app.get('/api/events', (req, res) => {
    registerSseClient(req, res);
  });

  app.use('/api/auth', authLimiter, authRouter);
  app.use('/api/admin', apiLimiter, adminRouter);
  app.use('/api/staff', apiLimiter, staffRouter);
  app.use('/api', apiLimiter, storeRouter);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`DAVAO TECH BARGAIN server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});
