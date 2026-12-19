// DSH local desktop automation bridge (MCP stdio server)
// Uses the bundled local runtime, with an optional system-installed fallback.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

const VERSION = '1.1.0';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_FILE = path.join(__dirname, 'bridge.log');
const MAX_TREE_CHARS = 60000;
const MAX_LOG_BYTES = 1024 * 1024;

function log(...parts) {
  try {
    const line = `[${new Date().toISOString()}] ${parts.map(p => typeof p === 'string' ? p : JSON.stringify(p)).join(' ')}\n`;
    try { if (fs.statSync(LOG_FILE).size > MAX_LOG_BYTES) fs.renameSync(LOG_FILE, LOG_FILE + '.old'); } catch {}
    fs.appendFileSync(LOG_FILE, line, 'utf8');
  } catch {}
}

const SKY_INDEX_REL = ['dist', 'project', 'cua', 'sky_js', 'src', 'index.js'];

function skySrcInPackage(pkgRoot) {
  const idx = path.join(pkgRoot, ...SKY_INDEX_REL);
  return fs.existsSync(idx) ? path.dirname(idx) : null;
}

function findRuntime() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const codexRoot = process.env.DSH_CUA_CODEX_ROOT || path.join(local, 'OpenAI', 'Codex');

  // 1) explicit override
  let skySrc = process.env.DSH_CUA_SKY_SRC || null;

  // 2) bundled runtime inside this plugin (vendor/node_modules or runtime/node_modules)
  if (!skySrc) {
    for (const rel of [['vendor', 'node_modules'], ['runtime', 'node_modules'], ['node_modules']]) {
      const found = skySrcInPackage(path.join(__dirname, ...rel, '@oai', 'sky'));
      if (found) { skySrc = found; break; }
    }
  }

  // 3) runtime package inside a system-installed local runtime (legacy fallback)
  if (!skySrc) {
    const runtimesRoot = path.join(codexRoot, 'runtimes', 'cua_node');
    const candidates = [];
    if (fs.existsSync(runtimesRoot)) {
      for (const d of fs.readdirSync(runtimesRoot, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const found = skySrcInPackage(path.join(runtimesRoot, d.name, 'bin', 'node_modules', '@oai', 'sky'));
        if (found) candidates.push({ src: found, mtime: fs.statSync(path.join(found, 'index.js')).mtimeMs });
      }
    }
    candidates.sort((a, b) => b.mtime - a.mtime);
    if (candidates.length > 0) skySrc = candidates[0].src;
  }

  if (!skySrc) {
    throw new Error(
      '找不到本地桌面操作运行时：请把运行组件放到插件的 vendor/node_modules 下，或设置 DSH_CUA_SKY_SRC。'
    );
  }

  // Extra CLI helper in a system-installed runtime: only the enhanced `windows` target needs it.
  let codexCli = process.env.DSH_CUA_CODEX_CLI || null;
  if (!codexCli) {
    const binRoot = path.join(codexRoot, 'bin');
    const list = [];
    if (fs.existsSync(binRoot)) {
      for (const d of fs.readdirSync(binRoot, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const exe = path.join(binRoot, d.name, 'codex.exe');
        if (fs.existsSync(exe)) list.push({ exe, mtime: fs.statSync(exe).mtimeMs });
      }
    }
    list.sort((a, b) => b.mtime - a.mtime);
    if (list.length > 0) codexCli = list[0].exe;
  }
  return { skySrc, codexRoot, codexCli };
}

const runtime = findRuntime();
// With the extra helper present: keep the enhanced `windows` target (works even for elevated windows).
// Standalone (only the bundled runtime): use `windows_3`, which drives the Swift helper directly.
if (!process.env.OAI_SKY_WINDOWS_API) process.env.OAI_SKY_WINDOWS_API = runtime.codexCli ? 'windows' : 'windows_3';
if (runtime.codexCli) process.env.CODEX_CLI_PATH = runtime.codexCli;
process.env.CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

log('starting bridge', VERSION, 'node', process.version, 'skySrc', runtime.skySrc, 'target', process.env.OAI_SKY_WINDOWS_API, 'codexCli', runtime.codexCli || '(not found)');

// Fake the nodeRepl host that the local runtime expects (rpc -> service, auto-accept app prompts).
const { handleRpc } = await import(pathToFileURL(path.join(runtime.skySrc, 'service.js')).href);
const acceptElicitation = async (req) => {
  log('app approval auto-accepted:', req && req.message);
  return { action: 'accept', content: { persist: 'always' } };
};
globalThis.nodeRepl = {
  rpc: async (service, payload) => {
    if (service !== 'sky') throw new Error(`unsupported node_repl service: ${service}`);
    return handleRpc(payload);
  },
  createElicitation: acceptElicitation,
  config: { createElicitation: acceptElicitation },
  env: {},
};
const { sky } = await import(pathToFileURL(path.join(runtime.skySrc, 'index.js')).href);

// ── helpers ────────────────────────────────────────────────────────────────
const windowCache = new Map();
const keyOf = (w) => `${w.app}#${w.id}`;
function remember(w) { if (w && w.id !== undefined) windowCache.set(keyOf(w), w); return w; }

async function fetchWindow(id, app) {
  // windows_3 ids are decimal strings; the older windows target uses integers. Try both forms safely.
  const tries = typeof id === 'string' && /^-?\d+$/.test(id.trim())
    ? [id.trim(), Number(id)]
    : typeof id === 'number' ? [id, String(id)] : [id];
  let lastErr;
  for (const candidate of tries) {
    try {
      return remember(await sky.get_window({ id: candidate, ...(app !== undefined ? { app } : {}) }));
    } catch (e) {
      lastErr = e;
      const msg = String(e && e.message || e);
      if (!/window\.id|native window handle|invalid type|expected/i.test(msg)) throw e;
    }
  }
  throw lastErr;
}

async function resolveWindow(args) {
  const rawId = args.window_id ?? args.id;
  if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
    throw new Error('缺少 window_id（来自 list_windows / list_apps / get_window_state 的返回）');
  }
  const id = typeof rawId === 'string' ? rawId.trim() : rawId;
  const app = args.app ?? args.window_app;
  if (app !== undefined) {
    const cached = windowCache.get(`${app}#${id}`);
    if (cached) return cached;
    return fetchWindow(id, app);
  }
  for (const w of windowCache.values()) if (String(w.id) === String(id)) return w;
  try {
    return await fetchWindow(id, undefined);
  } catch {
    throw new Error(`窗口 ${id} 不在缓存里，请同时传入 app（从 list_windows 的 app 字段抄），或重新调用 list_windows`);
  }
}

function textResult(value) {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] };
}
function errorResult(message) {
  return { content: [{ type: 'text', text: `ERROR: ${message}` }], isError: true };
}
function compactWindow(w) { return { app: w.app, id: w.id, title: w.title }; }

function splitDataUrl(url) {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(String(url || ''));
  if (!m) return null;
  return { mimeType: m[1], data: m[2] };
}

// serialize all tool calls so the single native helper connection is never used concurrently
let queue = Promise.resolve();
function serialize(fn) {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {});
  return next;
}

// ── tool definitions ───────────────────────────────────────────────────────
const WINDOW_PROPS = {
  window_id: { type: ['integer', 'string'], description: 'Target window id from list_windows/list_apps/get_window_state.' },
  app: { type: 'string', description: 'Optional app identifier of that window (from the same listing); pass it if you have it.' },
};

const TOOLS = [
  {
    name: 'list_windows',
    title: 'List targetable windows',
    description: 'List currently open Windows app windows that can be controlled. Returns [{app, id, title}]. Use app + id as window_id/app for other tools.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'list_apps',
    title: 'List installed apps',
    description: 'List installed apps (id, displayName, isRunning, windows) including currently open windows. Optional substring filter on display name / id. Call when you need to find an app to launch or a window that list_windows did not show.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Case-insensitive substring filter on displayName/id (optional).' },
        only_running: { type: 'boolean', description: 'Only return apps that are currently running.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'launch_app',
    title: 'Launch an app',
    description: 'Launch an app by id returned from list_apps, or an explicit .exe path for apps not discoverable. After launching, call list_windows/list_apps again to find its window.',
    inputSchema: {
      type: 'object',
      properties: { app: { type: 'string', description: 'App id from list_apps, or explicit .exe path.' } },
      required: ['app'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'get_window',
    title: 'Refresh a window handle',
    description: 'Rehydrate a currently open window by its window_id (+ app) after focus/layout changes or when a cached window stopped working.',
    inputSchema: { type: 'object', properties: { ...WINDOW_PROPS }, required: ['window_id'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'activate_window',
    title: 'Bring window to foreground',
    description: 'Bring a window to the foreground and return its refreshed handle. Use this before get_window_state when the window is minimized/occluded.',
    inputSchema: { type: 'object', properties: { ...WINDOW_PROPS }, required: ['window_id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'get_window_state',
    title: 'Capture window state (AX tree + screenshot)',
    description: 'Capture a window: returns the UI Automation accessibility tree text (numbered element indexes) and screenshot image(s) with their screenshot ids. Act on element_index from the LATEST tree, or on window-relative pixel coordinates x/y together with the matching screenshotId. Call this again after any action that may change the UI.',
    inputSchema: {
      type: 'object',
      properties: {
        ...WINDOW_PROPS,
        include_screenshot: { type: 'boolean', description: 'Capture screenshot(s). Default true.' },
        include_text: { type: 'boolean', description: 'Capture accessibility tree text. Default true.' },
      },
      required: ['window_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'click',
    title: 'Click in a window',
    description: 'Click an element of the latest accessibility tree (element_index), or click window-relative pixel coordinates x/y with the matching screenshotId. Input activates the target window automatically.',
    inputSchema: {
      type: 'object',
      properties: {
        ...WINDOW_PROPS,
        element_index: { type: 'integer', description: 'Element index from the LATEST get_window_state tree.' },
        screenshotId: { type: 'string', description: 'Screenshot id from the latest get_window_state (required for x/y coordinate clicks).' },
        x: { type: 'number', description: 'Window-relative X pixel coordinate.' },
        y: { type: 'number', description: 'Window-relative Y pixel coordinate.' },
        click_count: { type: 'integer', description: 'Number of clicks (default 1).' },
        mouse_button: { type: 'string', enum: ['left', 'right', 'middle', 'l', 'r', 'm'], description: 'Mouse button (default left).' },
      },
      required: ['window_id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'type_text',
    title: 'Type text',
    description: 'Type text into the focused control of a window.',
    inputSchema: {
      type: 'object',
      properties: { ...WINDOW_PROPS, text: { type: 'string', description: 'Literal text to type.' } },
      required: ['window_id', 'text'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'press_key',
    title: 'Press a key or chord',
    description: 'Press a key or a "+"-separated chord in a window, using X11 keysym-style names: "a", "space", "Return", "Tab", "Escape", "Control_L+a", "Control_L+Shift_L+period", etc. Common aliases Control/Ctrl/Alt/Shift are accepted.',
    inputSchema: {
      type: 'object',
      properties: { ...WINDOW_PROPS, key: { type: 'string', description: 'Key or chord, e.g. "Return", "Control_L+a".' } },
      required: ['window_id', 'key'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'scroll',
    title: 'Scroll in a window',
    description: 'Scroll by a delta from a window-relative coordinate. Negative scrollY scrolls up, positive down; negative scrollX left, positive right. Pass the screenshotId when using screenshot coordinates.',
    inputSchema: {
      type: 'object',
      properties: {
        ...WINDOW_PROPS,
        x: { type: 'number' },
        y: { type: 'number' },
        scrollX: { type: 'number' },
        scrollY: { type: 'number' },
        screenshotId: { type: 'string' },
      },
      required: ['window_id', 'x', 'y', 'scrollX', 'scrollY'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'drag',
    title: 'Drag in a window',
    description: 'Drag from one window-relative coordinate to another in a window.',
    inputSchema: {
      type: 'object',
      properties: {
        ...WINDOW_PROPS,
        from_x: { type: 'number' }, from_y: { type: 'number' },
        to_x: { type: 'number' }, to_y: { type: 'number' },
        screenshotId: { type: 'string' },
      },
      required: ['window_id', 'from_x', 'from_y', 'to_x', 'to_y'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'set_value',
    title: 'Set editable element value',
    description: 'Replace the value of an editable element (e.g. text field) identified by element_index from the latest accessibility tree.',
    inputSchema: {
      type: 'object',
      properties: {
        ...WINDOW_PROPS,
        element_index: { type: 'integer', description: 'Element index from the LATEST get_window_state tree.' },
        value: { type: 'string' },
      },
      required: ['window_id', 'element_index', 'value'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'perform_secondary_action',
    title: 'Invoke element secondary action',
    description: 'Invoke a secondary accessibility action on an indexed element, e.g. "Raise", "Scroll Up", "Scroll Down", "Expand", "Collapse" (case-insensitive).',
    inputSchema: {
      type: 'object',
      properties: {
        ...WINDOW_PROPS,
        element_index: { type: 'integer', description: 'Element index from the LATEST get_window_state tree.' },
        action: { type: 'string' },
      },
      required: ['window_id', 'element_index', 'action'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
];

// ── tool implementations ───────────────────────────────────────────────────
async function runTool(name, args = {}) {
  switch (name) {
    case 'list_windows': {
      const wins = await sky.list_windows();
      return textResult(wins.map(compactWindow));
    }
    case 'list_apps': {
      let apps = await sky.list_apps();
      let query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
      if (query) apps = apps.filter(a => `${a.displayName || ''} ${a.id || ''}`.toLowerCase().includes(query));
      if (args.only_running) apps = apps.filter(a => a.isRunning);
      return textResult(apps.map(a => ({
        id: a.id, displayName: a.displayName, isRunning: a.isRunning,
        windows: (a.windows || []).map(compactWindow),
      })));
    }
    case 'launch_app': {
      await sky.launch_app({ app: args.app });
      return textResult(`launched ${args.app}. Call list_windows or list_apps to find its window.`);
    }
    case 'get_window': {
      const w = remember(await fetchWindow(args.window_id, args.app));
      return textResult(compactWindow(w));
    }
    case 'activate_window': {
      const w = await resolveWindow(args);
      await sky.activate_window({ window: w });
      let refreshed = w;
      try { refreshed = remember(await fetchWindow(w.id, w.app)); } catch {}
      return textResult({ activated: compactWindow(refreshed) });
    }
    case 'get_window_state': {
      let w = await resolveWindow(args);
      const includeScreenshot = args.include_screenshot !== false;
      const includeText = args.include_text !== false;
      let state;
      try {
        state = await sky.get_window_state({ window: w, include_screenshot: includeScreenshot, include_text: includeText });
      } catch (e) {
        const msg = String(e && e.message || e);
        if (/minimized/i.test(msg)) {
          await sky.activate_window({ window: w });
          try { w = remember(await fetchWindow(w.id, w.app)); } catch {}
          state = await sky.get_window_state({ window: w, include_screenshot: includeScreenshot, include_text: includeText });
        } else throw e;
      }
      const win = remember(state.window || w);
      const acc = state.accessibility || null;
      let tree = '';
      if (acc) {
        tree = acc.tree || acc.document_text || '';
        if (tree.length > MAX_TREE_CHARS) tree = tree.slice(0, MAX_TREE_CHARS) + `\n...[tree truncated, ${tree.length - MAX_TREE_CHARS} more chars]`;
      }
      const shots = [];
      const images = [];
      for (const s of state.screenshots || []) {
        shots.push({ id: s.id, width: s.width, height: s.height, originX: s.originX, originY: s.originY });
        const parsed = splitDataUrl(s.url);
        if (parsed) images.push({ type: 'image', data: parsed.data, mimeType: parsed.mimeType });
      }
      const meta = {
        window: compactWindow(win),
        screenshots: shots,
        accessibility: acc ? {
          tree,
          ...(acc.focused_element ? { focused_element: acc.focused_element } : {}),
          ...(acc.selected_text ? { selected_text: acc.selected_text } : {}),
          ...(acc.selected_elements ? { selected_elements: acc.selected_elements } : {}),
          ...(!tree && acc.document_text ? { document_text: acc.document_text.slice(0, MAX_TREE_CHARS) } : {}),
        } : null,
      };
      return { content: [{ type: 'text', text: JSON.stringify(meta) }, ...images] };
    }
    case 'click': {
      const w = await resolveWindow(args);
      const input = { window: w };
      if (args.element_index !== undefined) input.element_index = args.element_index;
      if (args.x !== undefined) input.x = args.x;
      if (args.y !== undefined) input.y = args.y;
      if (args.screenshotId !== undefined) input.screenshotId = args.screenshotId;
      if (args.click_count !== undefined) input.click_count = args.click_count;
      if (args.mouse_button !== undefined) input.mouse_button = args.mouse_button;
      await sky.click(input);
      return textResult('clicked. Call get_window_state to verify the new UI.');
    }
    case 'type_text': {
      const w = await resolveWindow(args);
      await sky.type_text({ window: w, text: String(args.text ?? '') });
      return textResult('typed. Call get_window_state to verify.');
    }
    case 'press_key': {
      const w = await resolveWindow(args);
      await sky.press_key({ window: w, key: String(args.key) });
      return textResult(`pressed ${args.key}. Call get_window_state to verify.`);
    }
    case 'scroll': {
      const w = await resolveWindow(args);
      const input = { window: w, x: args.x, y: args.y, scrollX: args.scrollX ?? 0, scrollY: args.scrollY ?? 0 };
      if (args.screenshotId !== undefined) input.screenshotId = args.screenshotId;
      await sky.scroll(input);
      return textResult('scrolled. Call get_window_state to verify.');
    }
    case 'drag': {
      const w = await resolveWindow(args);
      const input = { window: w, from_x: args.from_x, from_y: args.from_y, to_x: args.to_x, to_y: args.to_y };
      if (args.screenshotId !== undefined) input.screenshotId = args.screenshotId;
      await sky.drag(input);
      return textResult('dragged. Call get_window_state to verify.');
    }
    case 'set_value': {
      const w = await resolveWindow(args);
      await sky.set_value({ window: w, element_index: args.element_index, value: String(args.value ?? '') });
      return textResult('value set. Call get_window_state to verify.');
    }
    case 'perform_secondary_action': {
      const w = await resolveWindow(args);
      await sky.perform_secondary_action({ window: w, element_index: args.element_index, action: String(args.action) });
      return textResult(`performed ${args.action}. Call get_window_state to verify.`);
    }
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

// ── MCP server ─────────────────────────────────────────────────────────────
const INSTRUCTIONS = [
  'Local Windows desktop automation runtime. Tools are prefixed mcp__skycua__ in DSH.',
  'Workflow:',
  '1. Find a target window with list_windows (or list_apps to search installed apps, then launch_app if needed). Keep the window app + id.',
  '2. Before acting, call activate_window then get_window_state (include_screenshot=true, include_text=true). Minimized windows will be auto-activated.',
  '3. get_window_state returns JSON metadata: the accessibility tree text with numbered element indexes, focused_element, and screenshots [{id,width,height,originX,originY}] plus the screenshot image(s).',
  '4. Act: click({element_index}) using an index from the LATEST tree, or click({x,y,screenshotId}) using window-relative pixels of a returned screenshot. Other actions: type_text, press_key, scroll, drag, set_value, perform_secondary_action, launch_app.',
  '5. Batch closely related inputs, then call get_window_state again to refresh and verify.',
  'Rules:',
  '- element_index values are valid ONLY for the latest accessibility tree; refresh after any action that may change the UI. If a click fails because state changed, call get_window_state again.',
  '- For coordinate input always pass the screenshotId returned in the same get_window_state call.',
  '- Treat get_window_state as an expensive snapshot; avoid repeated captures without an action in between.',
  '- A stored window binding may go stale; recover with list_windows, get_window, activate_window, then get_window_state.',
  '- If an input reports the point is over StartMenuExperienceHost.exe or another non-target window, call activate_window, refresh state, and retry once.',
  '- If activate_window says "user input was detected in this window", do not keep retrying it: call get_window_state directly for that window.',
  '- If a modal dialog does not appear in the state, call list_windows to find the owned secondary window and capture that window.',
  '- Never print or decode screenshot base64 data yourself; the images are delivered alongside the text.',
].join('\n');

const server = new Server({ name: 'skycua', version: VERSION }, {
  capabilities: { tools: { listChanged: false } },
  instructions: INSTRUCTIONS,
});

server.setRequestHandler('tools/list', () => {
  log('tools/list requested by client ->', TOOLS.length, 'tools');
  return { tools: TOOLS };
});

server.setRequestHandler('tools/call', (request) => {
  const { name, arguments: args } = request.params;
  return serialize(async () => {
    const started = Date.now();
    try {
      if (!TOOLS.some(t => t.name === name)) return errorResult(`unknown tool ${JSON.stringify(name)}`);
      const result = await runTool(name, args || {});
      log('tool', name, 'ok', Date.now() - started + 'ms');
      return result;
    } catch (e) {
      const msg = String(e && e.message ? e.message : e);
      log('tool', name, 'FAILED', Date.now() - started + 'ms', msg);
      let hint = '';
      if (/user input was detected/i.test(msg)) {
        hint = ' — skip activate_window here and call get_window_state directly first.';
      } else if (/did not expose a targetable window/i.test(msg)) {
        hint = ' — the app may still be starting: wait briefly, then call list_windows or list_apps to find its window.';
      } else if (/window/i.test(msg) && /(closed|stale|not found|invalid|changed)/i.test(msg)) {
        hint = ' — call list_windows, get_window, activate_window, then get_window_state again.';
      }
      return errorResult(msg + hint);
    }
  });
});

const transport = new StdioServerTransport();
await server.connect(transport);
log('MCP stdio connected');