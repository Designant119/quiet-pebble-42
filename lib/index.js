// DSH bundle plugin: registers the skycua MCP bridge with mcp-manager.
// The bridge (server.mjs) lives inside this package and uses the bundled
// local runtime (vendor/node_modules), or a system-installed copy as fallback.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'cua-sky-bridge';
export const inject = ['mcpManager'];

const FONT_ROUTE = '/dsh-toybox-font';

function registerFontRoute(ctx, root) {
  const files = new Map([
    ['font.ttf', path.join(root, 'fonts', 'font.ttf')],
    ['halva.ttf', path.join(root, 'fonts', 'halva.ttf')],
  ]);
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'prefix',
      path: FONT_ROUTE,
      resource(request) {
        let pathname;
        try { pathname = new URL(request.url).pathname; } catch { return new Response('bad request', { status: 400 }); }
        const prefix = `${FONT_ROUTE}/`;
        if (!pathname.startsWith(prefix)) return new Response('not found', { status: 404 });
        let name;
        try { name = decodeURIComponent(pathname.slice(prefix.length)); } catch { return new Response('bad request', { status: 400 }); }
        const file = files.get(name);
        if (file === undefined) return new Response('not found', { status: 404 });
        let data;
        try { data = fs.readFileSync(file); } catch { return new Response('not found', { status: 404 }); }
        const headers = {
          'content-type': 'font/ttf',
          'content-length': String(data.length),
          'cache-control': 'public, max-age=31536000, immutable',
          'access-control-allow-origin': '*',
        };
        if (request.method === 'HEAD') return new Response(null, { headers });
        return new Response(data, { headers });
      },
    }), 'cua-sky: bundled font route');
  });
}

export function desktopRuntimeRoot() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return process.env.DSH_CUA_CODEX_ROOT || path.join(local, 'OpenAI', 'Codex');
}

/** Pick how to run server.mjs: env override, bundled node.exe, system runtime node, DSH's own Electron-as-Node, or PATH node. */
export function resolveRunner(root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')) {
  if (process.env.DSH_CUA_NODE && fs.existsSync(process.env.DSH_CUA_NODE)) {
    return { command: process.env.DSH_CUA_NODE, env: {} };
  }
  const bundled = path.join(root, 'runtime', 'node.exe');
  if (fs.existsSync(bundled)) return { command: bundled, env: {} };

  const candidates = [];
  const runtimesRoot = path.join(desktopRuntimeRoot(), 'runtimes', 'cua_node');
  if (fs.existsSync(runtimesRoot)) {
    for (const d of fs.readdirSync(runtimesRoot, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const exe = path.join(runtimesRoot, d.name, 'bin', 'node.exe');
      if (fs.existsSync(exe)) candidates.push({ exe, mtime: fs.statSync(exe).mtimeMs });
    }
  }
  candidates.sort((a, b) => b.mtime - a.mtime);
  if (candidates.length > 0) return { command: candidates[0].exe, env: {} };

  // DeepSeek Harness itself ships Electron: running its executable with ELECTRON_RUN_AS_NODE=1 is a full Node runtime.
  if (process.versions.electron && process.execPath && fs.existsSync(process.execPath)) {
    return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } };
  }
  return { command: process.platform === 'win32' ? 'node.exe' : 'node', env: {} };
}

/** Backwards-compatible helper used by smoke-test.mjs. */
export function findNodeExe(root) {
  return resolveRunner(root).command;
}

export function apply(ctx) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  registerFontRoute(ctx, root);
  const runner = resolveRunner(root);
  const dispose = ctx.mcpManager.register('skycua', {
    transport: 'stdio',
    command: runner.command,
    args: [path.join(root, 'server.mjs')],
    cwd: root,
    env: { ...process.env, ...runner.env },
    startupTimeoutMs: 30000,
    toolCallTimeoutMs: 120000,
  });
  ctx.effect(() => dispose);
}
