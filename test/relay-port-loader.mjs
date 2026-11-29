import { fileURLToPath } from 'node:url';

const RELAY_SCRIPT = /playwriter[\\/]dist[\\/]start-relay-server\.js$/;
const DEFAULT_PORT = 'port = 19988';
const TEST_PORT = 'port = Number(process.env.PWP_TEST_RELAY_PORT) || 19988';

export async function load(url, context, nextLoad) {
  const loaded = await nextLoad(url, context);
  if (!url.startsWith('file:') || !RELAY_SCRIPT.test(fileURLToPath(url))) return loaded;
  const source = String(loaded.source);
  const hits = source.split(DEFAULT_PORT).length - 1;
  if (hits !== 1) throw new Error(`relay-port: expected one default relay port in start-relay-server.js, found ${hits}`);
  return { ...loaded, source: source.replace(DEFAULT_PORT, TEST_PORT) };
}
