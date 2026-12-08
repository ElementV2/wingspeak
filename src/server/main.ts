import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ServerWebSocket } from 'bun';
import type { ClientMsg, ClientPresence, LogLine, Role, ServerMsg } from '../shared/types.ts';
import { Engine, PermissionError, type Actor } from './engine.ts';
import { Store, dataDir } from './store.ts';
import { Updater } from './updater.ts';
import pkg from '../../package.json';

const VERSION: string = pkg.version;
const args = process.argv.slice(2);
const dev = args.includes('--dev');
const portArg = args.find((a) => a.startsWith('--port='))?.split('=')[1];

const store = new Store(dataDir(dev));

// The installed .exe has no console window: what it would print goes to wingspeak.log instead.
if (!dev) {
  const file = path.join(dataDir(dev), 'wingspeak.log');
  try {
    fs.writeFileSync(file, `WingSpeak ${pkg.version} — ${new Date().toISOString()}\n`);
  } catch {
    /* read-only folder: no log */
  }
  const write = (...a: unknown[]) => {
    try {
      fs.appendFileSync(file, a.map((x) => (x instanceof Error ? x.stack : String(x))).join(' ') + '\n');
    } catch {
      /* ignore */
    }
  };
  console.log = write;
  console.error = write;
}
const port = Number(portArg) || store.data.settings.port || 8080;

interface Client extends ClientPresence {
  ws: ServerWebSocket<WsData>;
  hello: boolean;
  wantsLog: boolean;
}
interface WsData {
  id: string;
}

const clients = new Map<string, Client>();

function lanUrls(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${port}`);
  }
  return out;
}

function send(c: Client, msg: ServerMsg) {
  c.ws.send(JSON.stringify(msg));
}

function broadcast(msg: ServerMsg, filter: (c: Client) => boolean = () => true) {
  const text = JSON.stringify(msg);
  for (const c of clients.values()) if (c.hello && filter(c)) c.ws.send(text);
}

// Coalesce bursts of changes (a drag, a console poll) into one message per kind and per tick.
const queued = new Set<'state' | 'console' | 'presence'>();
function queue(kind: 'state' | 'console' | 'presence') {
  if (!queued.size) setTimeout(flushQueued, 0);
  queued.add(kind);
}
function flushQueued() {
  for (const k of queued) {
    if (k === 'state') broadcast({ t: 'state', state: engine.appState() });
    else if (k === 'console') broadcast({ t: 'console', ...engine.consoleView() });
    else broadcast({ t: 'presence', clients: presence() });
  }
  queued.clear();
}

function presence(): ClientPresence[] {
  return [...clients.values()].filter((c) => c.hello)
    .map(({ id, name, role, personId, dragging }) => ({ id, name, role, personId, dragging }));
}

const engine = new Engine(store, {
  state: () => queue('state'),
  console: () => queue('console'),
  log: (lines: LogLine[]) => {
    for (const l of lines) if (l.dir === 'error' || l.dir === 'info') console.log(`[${l.dir}] ${l.text}`);
    broadcast({ t: 'log', lines }, (c) => c.wantsLog && c.role === 'regie');
  },
  scan: (running, results) => broadcast({ t: 'scan', running, results }, (c) => c.role === 'regie'),
  toast: (kind, text, to?: Actor) => {
    const msg: ServerMsg = { t: 'toast', kind, text };
    if (!to) broadcast(msg);
    else for (const c of clients.values()) if (c.role === to.role && c.personId === to.personId) send(c, msg);
  },
  quit: () => shutdown(),
});

const updater = new Updater(
  VERSION,
  store.data.skippedVersion ?? null,
  (info) => broadcast({ t: 'update', info }),
  () => setTimeout(shutdown, 800), // the installer replaces our files once we are gone
);
updater.setAutomatic(store.data.settings.autoUpdate);

function onMessage(c: Client, msg: ClientMsg) {
  if (msg.t === 'hello') {
    c.hello = true;
    c.name = String(msg.name || 'Invité').slice(0, 30);
    c.role = engine.roleFor(msg.pin);
    c.personId = msg.personId && engine.data.persons[msg.personId] ? msg.personId : null;
    send(c, { t: 'welcome', clientId: c.id, role: c.role, urls: lanUrls(), version: VERSION });
    send(c, { t: 'state', state: engine.appState() });
    send(c, { t: 'console', ...engine.consoleView() });
    if (c.role === 'regie') send(c, { t: 'scan', running: engine.scanning, results: engine.scanResults });
    send(c, { t: 'update', info: updater.info });
    queue('presence');
    return;
  }
  if (!c.hello) return;
  switch (msg.t) {
    case 'claim':
      c.personId = msg.personId && engine.data.persons[msg.personId] ? msg.personId : null;
      queue('presence');
      return;
    case 'drag':
      c.dragging = msg.personId;
      queue('presence');
      return;
    case 'log.subscribe':
      c.wantsLog = msg.on && c.role === 'regie';
      if (c.wantsLog) send(c, { t: 'log', lines: engine.history.slice(-300), reset: true });
      return;
    case 'update.check':
    case 'update.install':
    case 'update.skip':
      if (c.role !== 'regie') return send(c, { t: 'toast', kind: 'error', text: 'Réservé à la régie' });
      if (msg.t === 'update.check') void updater.check();
      else if (msg.t === 'update.install') void updater.install();
      else {
        store.data.skippedVersion = updater.info.latest;
        store.save();
        updater.skip(updater.info.latest);
      }
      return;
  }
  const autoBefore = store.data.settings.autoUpdate;
  try {
    engine.handle(msg, { role: c.role, personId: c.personId });
    if (store.data.settings.autoUpdate !== autoBefore) updater.setAutomatic(store.data.settings.autoUpdate);
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    send(c, { t: 'toast', kind: 'error', text });
    if (!(e instanceof PermissionError)) engine.log('error', text);
  }
}

// ───────────── static files (the built interface, embedded in the .exe) ─────────────

let assets: Record<string, string> | null = null;
if (!dev) {
  try {
    // Written by scripts/build.ts just before compiling the .exe.
    // @ts-ignore — absent while developing
    assets = (await import('./assets.gen.ts')).assets as Record<string, string>;
  } catch {
    assets = null;
  }
}

function serveStatic(pathname: string): Response {
  if (!assets) return new Response('Interface non compilée : lancez « bun run dev » et ouvrez le port de Vite.', { status: 404 });
  const file = assets[pathname] ?? assets['/index.html'];
  if (!file) return new Response('Not found', { status: 404 });
  const immutable = pathname.startsWith('/assets/');
  return new Response(Bun.file(file), {
    headers: { 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' },
  });
}

// ───────────── server ─────────────

function openBrowser(url: string) {
  if (process.platform === 'win32') Bun.spawn(['cmd', '/c', 'start', '', url], { stdout: 'ignore', stderr: 'ignore' });
  else Bun.spawn([process.platform === 'darwin' ? 'open' : 'xdg-open', url], { stdout: 'ignore', stderr: 'ignore' });
}

let server: ReturnType<typeof Bun.serve<WsData>>;
try {
  server = Bun.serve<WsData>({
    port,
    hostname: '0.0.0.0',
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === '/ws') {
        if (srv.upgrade(req, { data: { id: crypto.randomUUID().slice(0, 8) } })) return;
        return new Response('WebSocket attendu', { status: 400 });
      }
      if (url.pathname === '/api/health') return Response.json({ ok: true, version: VERSION, console: engine.driver.info });
      return serveStatic(url.pathname);
    },
    websocket: {
      idleTimeout: 60,
      open(ws) {
        clients.set(ws.data.id, {
          ws, id: ws.data.id, name: '', role: 'participant' as Role, personId: null, dragging: null, hello: false, wantsLog: false,
        });
      },
      message(ws, raw) {
        const c = clients.get(ws.data.id);
        if (!c) return;
        try {
          onMessage(c, JSON.parse(String(raw)) as ClientMsg);
        } catch {
          /* malformed message */
        }
      },
      close(ws) {
        clients.delete(ws.data.id);
        queue('presence');
      },
    },
  });
} catch (e) {
  // Already running (double click on the .exe): show the open instance instead.
  console.error(`Port ${port} déjà utilisé : WingSpeak tourne sans doute déjà.`, e instanceof Error ? e.message : '');
  if (!dev) openBrowser(`http://localhost:${port}`);
  process.exit(0);
}

console.log(`WingSpeak ${VERSION} — http://localhost:${port}`);
for (const u of lanUrls()) console.log(`  sur le réseau : ${u}`);
console.log(`  données : ${store.path}`);
if (!dev && !args.includes('--no-open')) openBrowser(`http://localhost:${port}`);

function shutdown() {
  broadcast({ t: 'toast', kind: 'info', text: 'Le serveur WingSpeak s’est arrêté' });
  engine.shutdown();
  setTimeout(() => {
    server.stop(true);
    process.exit(0);
  }, 200);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
