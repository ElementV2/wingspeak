import fs from 'node:fs';
import path from 'node:path';
import type { ServerWebSocket, Subprocess } from 'bun';
import type { ClientMsg, ClientPresence, LogLine, Role, ServerMsg } from '../shared/types.ts';
import { Engine, PermissionError, type Actor } from './engine.ts';
import { Store, dataDir } from './store.ts';
import { Updater } from './updater.ts';
import { autostartEnabled, setAutostart } from './autostart.ts';
import { listInterfaces, resolveNic } from './network.ts';
import pkg from '../../package.json';

const VERSION: string = pkg.version;
const args = process.argv.slice(2);

// `WingSpeak.exe --window <url>`: this process is only the launcher window (see window.ts).
if (args[0] === '--window' && args[1]) {
  const { runWindow } = await import('./window.ts');
  await runWindow(args[1], { hidden: args.includes('--hidden'), trayMinimize: !args.includes('--no-tray-minimize') });
}

const dev = args.includes('--dev');
const portArg = args.find((a) => a.startsWith('--port='))?.split('=')[1];
const compiled = /~BUN|\$bunfs/.test(Bun.main);
/** Proves a connection comes from our own launcher window: it gets the régie without a code. */
const launcherToken = dev ? 'dev' : crypto.randomUUID(); // fixed while developing, to preview it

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
// The Run key is the truth (the user may have turned it off in Windows' startup apps).
if (compiled) store.data.settings.autostart = autostartEnabled();

interface Client extends ClientPresence {
  ws: ServerWebSocket<WsData>;
  hello: boolean;
  wantsLog: boolean;
  launcher: boolean;
}
interface WsData {
  id: string;
}

const clients = new Map<string, Client>();

/** Addresses to give to the people joining: the chosen card's, or every card's. */
function lanUrls(): string[] {
  const nic = resolveNic(store.data.settings.nic);
  return (nic ? [nic] : listInterfaces()).map((n) => `http://${n.address}:${port}`);
}

function networkMsg(): ServerMsg {
  return { t: 'network', interfaces: listInterfaces(), urls: lanUrls() };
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
    c.launcher = !!msg.launcher && msg.launcher === launcherToken;
    c.name = c.launcher ? 'Lanceur' : String(msg.name || 'Invité').slice(0, 30);
    c.role = c.launcher ? 'regie' : msg.participant ? 'participant' : engine.roleFor(msg.pin);
    c.personId = !c.launcher && msg.personId && engine.data.persons[msg.personId] ? msg.personId : null;
    send(c, { t: 'welcome', clientId: c.id, role: c.role, urls: lanUrls(), version: VERSION, launcher: c.launcher, port });
    send(c, { t: 'state', state: engine.appState() });
    send(c, { t: 'console', ...engine.consoleView() });
    if (c.role === 'regie') send(c, { t: 'scan', running: engine.scanning, results: engine.scanResults });
    send(c, { t: 'update', info: updater.info });
    send(c, networkMsg());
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
    case 'open.browser':
      if (c.role === 'regie') openBrowser(dev ? 'http://localhost:5173' : `http://localhost:${port}`);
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
  const startBefore = store.data.settings.autostart;
  try {
    const result = engine.handle(msg, { role: c.role, personId: c.personId });
    if (msg.t === 'person.create' && msg.self && result?.createdId) {
      // This browser is now that person.
      c.personId = result.createdId;
      send(c, { t: 'created', personId: result.createdId });
      queue('presence');
    }
    if (store.data.settings.autoUpdate !== autoBefore) updater.setAutomatic(store.data.settings.autoUpdate);
    if (msg.t === 'settings.update' && 'nic' in msg.patch) broadcast(networkMsg());
    if (store.data.settings.autostart !== startBefore) {
      const want = store.data.settings.autostart;
      if (!compiled || !setAutostart(want, process.execPath)) {
        store.data.settings.autostart = startBefore;
        queue('state');
        send(c, { t: 'toast', kind: 'error', text: compiled ? 'Impossible de modifier le démarrage avec Windows' : 'Seulement avec WingSpeak installé' });
      }
    }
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

let windowProc: Subprocess | null = null;
let quitting = false;

/** Opens the launcher window, or brings it to the front if it is already open. */
function openWindow(hidden = false) {
  if (process.platform !== 'win32') return;
  if (windowProc && windowProc.exitCode === null) {
    void import('./win32.ts').then((m) => m.focusWindow('WingSpeak'));
    return;
  }
  // While developing, the page comes from Vite (which forwards /ws to this server).
  const origin = dev ? 'http://127.0.0.1:5173' : `http://127.0.0.1:${port}`;
  const url = `${origin}/?launcher=${launcherToken}`;
  const flags = [...(hidden ? ['--hidden'] : []), ...(store.data.settings.trayMinimize ? [] : ['--no-tray-minimize'])];
  const cmd = compiled ? [process.execPath, '--window', url, ...flags] : [process.execPath, Bun.main, '--window', url, ...flags];
  const proc = Bun.spawn(cmd, { stdout: 'ignore', stderr: 'ignore' });
  windowProc = proc;
  void proc.exited.then(() => {
    if (windowProc === proc) windowProc = null;
    // Closing the launcher quits WingSpeak (the console keeps its settings). Not while developing.
    if (!quitting && !dev) shutdown();
  });
}

function isLoopback(ip: string | undefined) {
  return !!ip && (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1');
}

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
      if (url.pathname === '/api/window' && req.method === 'POST') {
        // A second double click on WingSpeak.exe: show the window of the one already running.
        if (!isLoopback(srv.requestIP(req)?.address)) return new Response('Interdit', { status: 403 });
        openWindow();
        return Response.json({ ok: true });
      }
      return serveStatic(url.pathname);
    },
    websocket: {
      idleTimeout: 60,
      open(ws) {
        clients.set(ws.data.id, {
          ws, id: ws.data.id, name: '', role: 'participant' as Role, personId: null, dragging: null, hello: false, wantsLog: false, launcher: false,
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
  // Already running (double click on the .exe): show the open instance's window instead.
  console.error(`Port ${port} déjà utilisé : WingSpeak tourne sans doute déjà.`, e instanceof Error ? e.message : '');
  // This new process has the right to bring a window to the front; the running server may not.
  const shown = !dev && (await import('./win32.ts')).focusWindow('WingSpeak');
  if (!dev && !shown) await fetch(`http://127.0.0.1:${port}/api/window`, { method: 'POST' }).catch(() => undefined);
  process.exit(0);
}

console.log(`WingSpeak ${VERSION} — http://localhost:${port}`);
for (const u of lanUrls()) console.log(`  sur le réseau : ${u}`);
console.log(`  données : ${store.path}`);
if ((!dev && !args.includes('--no-window')) || args.includes('--launcher')) {
  openWindow(args.includes('--startup') && store.data.settings.startMinimized);
}

function shutdown() {
  if (quitting) return;
  quitting = true;
  windowProc?.kill();
  broadcast({ t: 'toast', kind: 'info', text: 'Le serveur WingSpeak s’est arrêté' });
  engine.shutdown();
  setTimeout(() => {
    server.stop(true);
    process.exit(0);
  }, 200);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
