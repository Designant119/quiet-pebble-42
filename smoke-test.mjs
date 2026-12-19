// Dependency-free smoke test for the skycua bridge (raw MCP JSON-RPC over stdio, like DSH does).
// Usage: node smoke-test.mjs   (any Node 20+; the plugin itself prefers the host's bundled Node)
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveRunner } from './lib/index.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const runner = resolveRunner(root);
const child = spawn(runner.command, [path.join(root, 'server.mjs')], {
  cwd: root,
  env: { ...process.env, ...runner.env },
  stdio: ['pipe', 'pipe', 'inherit'],
});

let buf = '';
const waiters = new Map();
child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id !== undefined && waiters.has(msg.id)) {
      const { resolve, reject } = waiters.get(msg.id);
      waiters.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    }
  }
});

let nextId = 1;
function request(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiters.delete(id); reject(new Error(`timeout waiting for ${method}`)); }, 60000);
    waiters.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) }) + '\n');
  });
}
function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) }) + '\n');
}

try {
  const init = await request('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'skycua-smoke-test', version: '1.0.0' },
  });
  notify('notifications/initialized', {});
  console.log('CONNECTED server=', JSON.stringify(init.serverInfo), 'protocol=', init.protocolVersion, 'instructions=', (init.instructions || '').length);
  const tools = await request('tools/list', {});
  console.log('TOOLS (' + tools.tools.length + '):', tools.tools.map(t => t.name).join(', '));
  const res = await request('tools/call', { name: 'list_windows', arguments: {} });
  const text = (res.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  console.log('list_windows isError=', !!res.isError, text.slice(0, 300));
} catch (e) {
  console.error('SMOKE TEST FAILED:', e.message);
  process.exitCode = 1;
} finally {
  child.stdin.end();
  setTimeout(() => process.exit(process.exitCode || 0), 300);
}