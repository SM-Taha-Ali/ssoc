import type { IncomingMessage, ServerResponse } from 'node:http';
import { Storage } from '@ssoc/storage';
import { SsocServices } from '@ssoc/services';
import { runMaintenanceCycle } from '@ssoc/worker-maintenance';
import { createApp } from './app.js';

type CachedRuntime = {
  storage: Storage;
  services: SsocServices;
  app: ReturnType<typeof createApp>;
};

let runtimePromise: Promise<CachedRuntime> | null = null;

function resolveBaseUrl(req?: IncomingMessage): string {
  if (process.env.SSOC_BASE_URL) return process.env.SSOC_BASE_URL.replace(/\/+$/, '');
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  const host = req?.headers['x-forwarded-host'] || req?.headers.host;
  const proto = req?.headers['x-forwarded-proto'] || 'https';
  if (host) return `${String(proto).split(',')[0].trim()}://${String(host).split(',')[0].trim()}`;
  return 'http://127.0.0.1:4100';
}

async function getRuntime(req?: IncomingMessage): Promise<CachedRuntime> {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      const uri = process.env.SSOC_MONGODB_URI || process.env.MONGODB_URI;
      if (!uri) {
        throw new Error('Missing MONGODB_URI or SSOC_MONGODB_URI environment variable');
      }
      const cursorSecret =
        process.env.SSOC_CURSOR_SECRET ||
        process.env.JWT_SECRET ||
        '';
      if (!cursorSecret) {
        throw new Error('Missing JWT_SECRET or SSOC_CURSOR_SECRET environment variable');
      }
      const baseUrl = resolveBaseUrl(req);
      const storage = await Storage.connect(uri);
      await storage.ensureIndexes();
      const services = new SsocServices(storage, {
        baseUrl,
        mcpResourceUrl: `${baseUrl}/mcp`,
        cursorSecret
      });
      const app = createApp(services);

      // Scheduled maintenance endpoint — fail closed when CRON_SECRET is missing in production
      app.get('/api/cron/maintenance', async (cronReq, cronRes) => {
        const expected = process.env.CRON_SECRET;
        if (!expected) {
          cronRes.status(503).json({ error: 'CRON_SECRET not configured' });
          return;
        }
        const auth = cronReq.headers.authorization ?? '';
        if (auth !== `Bearer ${expected}`) {
          cronRes.status(401).json({ error: 'Unauthorized cron invocation' });
          return;
        }
        try {
          const summary = await runMaintenanceCycle(storage);
          cronRes.json({ ok: true, summary });
        } catch (err) {
          cronRes.status(500).json({
            ok: false,
            error: err instanceof Error ? err.message : 'Maintenance failed'
          });
        }
      });

      return { storage, services, app };
    })().catch((err) => {
      // Allow retry on next invocation after transient startup failure
      runtimePromise = null;
      throw err;
    });
  }
  return runtimePromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const runtime = await getRuntime(req);
    const liveBase = resolveBaseUrl(req);
    if (!process.env.SSOC_BASE_URL && !process.env.VERCEL_PROJECT_PRODUCTION_URL) {
      runtime.services.config.baseUrl = liveBase;
      runtime.services.config.mcpResourceUrl = `${liveBase}/mcp`;
    }
    return runtime.app(req as never, res as never);
  } catch (err) {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        code: 'INTERNAL',
        message: err instanceof Error ? err.message : 'Server initialization error',
        retryable: true
      })
    );
  }
}
