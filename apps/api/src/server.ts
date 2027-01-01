import { Storage } from '@ssoc/storage';
import { SsocServices } from '@ssoc/services';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT ?? 4100);
const BASE_URL = process.env.SSOC_BASE_URL ?? `http://127.0.0.1:${PORT}`;
const MONGODB_URI = process.env.SSOC_MONGODB_URI ?? 'mongodb://127.0.0.1:27099/ssoc_v2_dev?replicaSet=rs0';
const CURSOR_SECRET = process.env.SSOC_CURSOR_SECRET ?? 'ssoc-dev-cursor-secret-change-me';

async function main() {
  const storage = await Storage.connect(MONGODB_URI);
  await storage.ensureIndexes();
  const services = new SsocServices(storage, {
    baseUrl: BASE_URL,
    mcpResourceUrl: `${BASE_URL}/mcp`,
    cursorSecret: CURSOR_SECRET
  });

  const app = createApp(services);
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`SSOC v2 API & MCP listening on ${BASE_URL}`);
    console.log(`MCP endpoint: ${BASE_URL}/mcp`);
  });
}

main().catch((err) => {
  console.error('Failed to start SSOC v2 server:', err);
  process.exit(1);
});
