import { Storage } from '@ssoc/storage';
import { runMaintenanceCycle } from './index.js';

const uri = process.env.SSOC_MONGODB_URI ?? 'mongodb://127.0.0.1:27099/ssoc_v2_dev?replicaSet=rs0';
const storage = await Storage.connect(uri);
try {
  const summary = await runMaintenanceCycle(storage);
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await storage.close();
}
