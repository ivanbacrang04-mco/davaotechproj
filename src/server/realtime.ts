import type { Request, Response } from 'express';
import { IS_VERCEL } from './paths.ts';

export type LiveSyncTopic =
  | 'products'
  | 'inventory'
  | 'orders'
  | 'payments'
  | 'inquiries'
  | 'settings';

export interface LiveSyncEvent {
  topics: LiveSyncTopic[];
  ts: number;
  source?: 'admin' | 'staff' | 'store';
  productId?: number;
  orderId?: number;
}

const clients = new Set<Response>();

export function registerSseClient(req: Request, res: Response): void {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  if (IS_VERCEL) {
    res.write('retry: 60000\n');
    res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now(), live: false })}\n\n`);
    res.end();
    return;
  }

  res.write('retry: 3000\n');
  res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);

  clients.add(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      clearInterval(heartbeat);
      clients.delete(res);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    clients.delete(res);
  });
}

export function emitLiveSync(
  topics: LiveSyncTopic[],
  meta: Omit<LiveSyncEvent, 'topics' | 'ts'> = {}
): void {
  if (clients.size === 0 || topics.length === 0) return;
  const payload: LiveSyncEvent = {
    topics,
    ts: Date.now(),
    ...meta,
  };
  const frame = `event: sync\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) {
    try {
      res.write(frame);
    } catch {
      clients.delete(res);
    }
  }
}
