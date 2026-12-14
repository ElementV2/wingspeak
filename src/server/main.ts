import fs from 'node:fs';
import path from 'node:path';
import type { Server, ServerWebSocket, Subprocess, WebSocketHandler } from 'bun';
import { NAME_MAX, type ClientMsg, type ClientPresence, type LogLine, type Role, type ServerMsg, type SystemCheck, type SystemState } from '../shared/types.ts';
import { DEV_SERVER_PORT } from '../shared/ports.ts';
import { Engine, LOG_HISTORY, PermissionError, type Actor } from './engine.ts';
import { DEFAULT_SETTINGS, Store, dataDir, parseData } from './store.ts';
import { companionPush, companionRequest } from './companion.ts';
import { Updater } from './updater.ts';
import { autostartEnabled, setAutostart } from './autostart.ts';
import { listInterfaces, onNetwork, resolveNic, sameHost } from './network.ts';
import { PinGuard } from './pin.ts';
import { parseClientMsg } from './messages.ts';
import { errorText } from '../shared/text.ts';
import { WINDOW_TITLE, openBrowser } from './desktop.ts';
import { focusWindow, keepAwake, messageBox } from './win32.ts';
import { RESULT_PLACEHOLDER, evaluate, fixScript, readSystem, runFixes, type CheckContext, type RawSystem } from './winsetup.ts';
import { acquireInstanceLock, instanceLockName, releaseInstanceLock, waitForInstance } from './instance.ts';
import pkg from '../../package.json';

const VERSION: string = pkg.version;
const args = process.argv.slice(2);
const dev = args.includes('--dev');
const windowMode = args[0] === '--window' && !!args[1];
/** Set once the server runs: until then any error is fatal (see fatalStart). */
let started = false;
/** The log file, once it is open (null while developing: the terminal has it all). */
let logFile: string | null = null;

// A bug in one handler must never stop the intercom in the middle of a show: it is written to the
// log and the server keeps running (Bun would otherwise exit). While starting, though, it would
// leave a process with no server, holding the single-instance lock: it stops, and says why.
process.on('uncaughtException', (e) => (started || windowMode ? console.error('Erreur non prévue :', e) : fatalStart(e)));
process.on('unhandledRejection', (e) => (started || windowMode ? console.error('Promesse rejetée :', e) : fatalStart(e)));

/**
 * WingSpeak cannot start. The .exe has no console: without a message box the user would only see
 * nothing happen. The reason goes to the log and on screen, with where the log is.
 */
function fatalStart(e: unknown, what = 'WingSpeak n’a pas pu démarrer.'): never {
  console.error(what, e);
  if (!dev && process.platform === 'win32') {
    releaseInstanceLock(); // a double click meanwhile may start normally
    const where = logFile ? `\n\nDétails dans le journal :\n${logFile}` : '';
    try {
      // Synchronous on purpose: the process must not go on while the box waits for OK.
      // Its title differs from WINDOW_TITLE: a second WingSpeak must not take it for the launcher.
      messageBox(`${what}\n\n${errorText(e)}${where}`, 'WingSpeak — erreur', 'error');
    } catch {
      /* no message box either: the log has it */
    }
  }
  process.exit(1);
}

// `WingSpeak.exe --window <url>`: this process is only the launcher window (see window.ts).
if (windowMode) {
  const serverPid = Number(args.find((a) => a.startsWith('--server-pid='))?.split('=')[1]) || null;
  try {
    const { runWindow } = await import('./window.ts');
    await runWindow(args[1]!, { hidden: args.includes('--hidden'), trayMinimize: !args.includes('--no-tray-minimize'), serverPid });
  } catch (e) {
    // WebView2 missing or broken: the server quits with its window, the user must know why.
    fatalStart(e, 'La fenêtre de WingSpeak n’a pas pu s’ouvrir.');
  }
}

const portArg = Number(args.find((a) => a.startsWith('--port='))?.split('=')[1]) || null;
const compiled = /~BUN|\$bunfs/.test(Bun.main);
/** Proves a connection comes from our own launcher window: it gets the régie without a code. */
const launcherToken = dev ? 'dev' : crypto.randomUUID(); // fixed while developing, to preview it
/** Free ports tried after the chosen one when another application has it. */
const PORT_TRIES = 20;
/** Past this size the log file starts again (a show can run for days); the previous one is kept beside. */
const LOG_FILE_MAX = 1_000_000;
/** The largest message a browser may send (the biggest real one, a person update, is well under 1 KB). */
const WS_MAX_MESSAGE = 64 * 1024;
/** Wrong régie codes make their address wait (browsers and Stream Deck alike). */
const pinGuard = new PinGuard();

// ───────────── one WingSpeak at a time, then the log (both before anything else) ─────────────

const dir = dataDir(dev);
const lockName = instanceLockName(dir);
let lock = acquireInstanceLock(lockName);
if (lock === 'busy') {
  // Already running (double click on the .exe), or still starting, or quitting: show its window and
  // stop here, before touching its log, its data, its console or its update folder.
  if (!(await waitForInstance(lockName, showRunningInstance))) {
    if (dev) console.log(`WingSpeak tourne déjà pour ${dir}`);
    process.exit(0);
  }
  lock = 'acquired';
}

/** Brings the running instance's launcher window to the front; true when it answered. */
async function showRunningInstance(): Promise<boolean> {
  if (dev) return false;
  if (focusWindow(WINDOW_TITLE)) return true;
  // Hidden in the notification area is found above; no window at all (--no-window, closed): asks it.
  const p = portArg ?? storedPort();
  try {
    const r = await fetch(`http://127.0.0.1:${p}/api/window`, { method: 'POST', signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

/** The port in wingspeak.json, read without the Store (which may write): it belongs to the other one. */
function storedPort(): number {
  try {
    return parseData(fs.readFileSync(path.join(dir, 'wingspeak.json'), 'utf8'))?.settings.port ?? DEFAULT_SETTINGS.port;
  } catch {
    return DEFAULT_SETTINGS.port;
  }
}

// ───────────── log file (the installed .exe has no console window) ─────────────

if (!dev) logFile = startLog(dir);
if (lock === 'unavailable' && process.platform === 'win32') console.error('Verrou d’instance indisponible : un second WingSpeak ne serait pas détecté à coup sûr');

function startLog(folder: string): string | null {
  const file = path.join(folder, 'wingspeak.log');
  let size = 0;
  let ok = false;
  const start = () => {
    try {
      // The lines that led to a problem are worth keeping: the full log goes aside, not away.
      if (fs.existsSync(file)) fs.renameSync(file, `${file}.1`);
    } catch {
      /* locked: started again in place */
    }
    try {
      const head = `WingSpeak ${VERSION} — ${new Date().toISOString()}\n`;
      fs.writeFileSync(file, head);
      size = head.length;
      ok = true;
    } catch {
      /* read-only folder: no log */
    }
  };
  try {
    fs.mkdirSync(folder, { recursive: true }); // first start: the Store has not made it yet
  } catch {
    /* the Store will say why */
  }
  start();
  const write = (...a: unknown[]) => {
    const line = a.map((x) => (x instanceof Error ? x.stack : String(x))).join(' ') + '\n';
    if (size + line.length > LOG_FILE_MAX) start();
    try {
      fs.appendFileSync(file, line);
      size += line.length;
    } catch {
      /* ignore */
    }
  };
  console.log = write;
  console.error = write;
  return ok ? file : null;
}

const store = new Store(dir);

interface WsData {
  id: string;
  /** The device's address: wrong régie codes are counted per address. */
  ip: string;
}
interface Client extends ClientPresence {
  ws: ServerWebSocket<WsData>;
  hello: boolean;
  wantsLog: boolean;
  /** What the browser said in its hello: its role is worked out again when the régie code changes. */
  pin: string;
  participant: boolean;
}

const clients = new Map<string, Client>();
// Set below, once this process has its port: nothing else may happen before (see the end of the file).
let engine: Engine;
let updater: Updater;

// ───────────── the HTTP + WebSocket server ─────────────

function fetchHandler(req: Request, srv: Server<WsData>): Response | undefined {
  const url = new URL(req.url);
  if (url.pathname === '/ws') {
    // A page from another site open on this PC must not drive the console.
    const origin = req.headers.get('origin');
    if (!dev && origin !== null && !sameHost(origin, req.headers.get('host'))) return new Response('Interdit', { status: 403 });
    const ip = srv.requestIP(req)?.address ?? '?';
    if (srv.upgrade(req, { data: { id: crypto.randomUUID().slice(0, 8), ip } })) return;
    return new Response('WebSocket attendu', { status: 400 });
  }
  if (url.pathname === '/api/health') return Response.json({ app: 'WingSpeak', version: VERSION, console: engine?.driver.info });
  const companion = engine && companionRequest(engine, req, url, srv.requestIP(req)?.address ?? '?', pinGuard);
  if (companion) return companion;
  if (url.pathname === '/api/window' && req.method === 'POST') {
    // A second double click on WingSpeak.exe: show the window of the one already running.
    if (!isLoopback(srv.requestIP(req)?.address)) return new Response('Interdit', { status: 403 });
    openWindow();
    return Response.json({ ok: true });
  }
  return serveStatic(url.pathname);
}

const websocket: WebSocketHandler<WsData> = {
  idleTimeout: 60,
  maxPayloadLength: WS_MAX_MESSAGE,
  open(ws) {
    clients.set(ws.data.id, {
      ws, id: ws.data.id, name: '', role: 'participant', personId: null, dragging: null,
      hello: false, wantsLog: false, launcher: false, pin: '', participant: false,
    });
  },
  message(ws, raw) {
    const c = clients.get(ws.data.id);
    if (!c) return;
    const msg = parseClientMsg(raw);
    if (!msg) return; // not a message of ours: ignored
    try {
      onMessage(c, msg);
    } catch (e) {
      engine.log('error', `Message « ${msg.t} » : ${errorText(e)}`);
    }
  },
  close(ws) {
    clients.delete(ws.data.id);
    queue('presence');
  },
};

function listen(p: number): Server<WsData> {
  return Bun.serve<WsData>({ port: p, hostname: '0.0.0.0', fetch: fetchHandler, websocket });
}

/**
 * WingSpeak itself already answers on this port (and not some other application)? Since the
 * instance lock, only another data folder's WingSpeak or a version from before the lock.
 */
async function wingspeakAt(p: number): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${p}/api/health`, { signal: AbortSignal.timeout(1500) });
    return ((await r.json()) as { app?: string }).app === 'WingSpeak';
  } catch {
    return false;
  }
}

/**
 * Takes the chosen port, or the next free one when another application (vMix…) has it.
 * Null when it is WingSpeak that is already running there.
 */
async function claimPort(wanted: number): Promise<{ server: Server<WsData>; port: number } | null> {
  try {
    return { server: listen(wanted), port: wanted };
  } catch {
    if (await wingspeakAt(wanted)) return null;
  }
  for (let p = wanted + 1; p <= wanted + PORT_TRIES; p++) {
    try {
      return { server: listen(p), port: p };
    } catch {
      /* taken too */
    }
  }
  throw new Error(`Aucun port libre entre ${wanted} et ${wanted + PORT_TRIES}`);
}

const wantedPort = dev ? DEV_SERVER_PORT : portArg ?? store.data.settings.port;
const claimed = await claimPort(wantedPort);
if (!claimed) {
  // A WingSpeak the lock does not cover (older version, other data folder) has the port: show it.
  const shown = !dev && focusWindow(WINDOW_TITLE);
  if (!dev && !shown) await fetch(`http://127.0.0.1:${wantedPort}/api/window`, { method: 'POST' }).catch(() => undefined);
  process.exit(0);
}
let server = claimed.server;
let port = claimed.port;
/** The port the user chose, when another application had it (shown in the launcher). */
let portTaken: number | null = port !== wantedPort ? wantedPort : null;
// Remembered, so participants keep the same address next time (not for a port given on the command line).
if (portTaken !== null && !dev && !portArg) {
  store.data.settings.port = port;
  store.save();
}

if (portTaken !== null) console.log(`Port ${portTaken} occupé par une autre application : WingSpeak utilise ${port}`);

// The Run key is the truth (the user may have turned it off in Windows' startup apps).
if (compiled) store.data.settings.autostart = autostartEnabled();

// ───────────── messages to the browsers ─────────────

/** Addresses to give to the people joining: the chosen card's, or every card's. */
function lanUrls(): string[] {
  const nic = resolveNic(store.data.settings.nic);
  return (nic ? [nic] : listInterfaces()).map((n) => `http://${n.address}:${port}`);
}

function networkMsg(): ServerMsg {
  return { t: 'network', interfaces: listInterfaces(), urls: lanUrls(), port, portTaken };
}

// ───────────── Windows: firewall, network card, sleep ─────────────

let system: SystemState = { supported: process.platform === 'win32', checking: false, fixing: false, checks: [], error: null };
/** What the last check read: the fixes are built from it. */
let systemRaw: RawSystem | null = null;
let systemAgain = false;

const SLEEP_CHECK: SystemCheck = {
  id: 'sleep', ok: true, fixable: false, label: 'Mise en veille',
  detail: 'Empêchée par WingSpeak tant qu’une console est en ligne (l’écran peut toujours s’éteindre).',
};

/** The console's network card: the one chosen, or the one on the console's network. */
function consoleNic(): string {
  const s = store.data.settings;
  if (s.nic) return s.nic;
  const ip = s.ip.trim();
  if (s.consoleKind === 'sim' || !ip) return '';
  return listInterfaces().find((n) => onNetwork(n, ip))?.name ?? '';
}

function systemContext(): CheckContext {
  return { port, exe: compiled ? process.execPath : '', nic: consoleNic() };
}

function setSystem(patch: Partial<SystemState>) {
  system = { ...system, ...patch };
  broadcast({ t: 'system', state: system }, (c) => c.role === 'regie');
}

/** Reads what Windows needs (at start, after a change of port, card or console, on demand). */
async function checkSystem() {
  if (!system.supported) return;
  if (system.checking || system.fixing) {
    systemAgain = true;
    return;
  }
  setSystem({ checking: true });
  const ctx = systemContext();
  const raw = await readSystem(ctx);
  systemRaw = raw;
  const checks: SystemCheck[] = raw
    ? evaluate(raw, ctx)
    : [{ id: 'read', ok: null, fixable: false, label: 'Vérifications Windows', detail: 'PowerShell n’a pas pu lire le pare-feu et la carte réseau.' }];
  setSystem({ checking: false, checks: [...checks, SLEEP_CHECK] });
  const bad = checks.filter((c) => c.ok === false);
  if (bad.length) engine.log('error', `Windows : ${bad.map((c) => c.label).join(' · ')} (à corriger dans la fenêtre WingSpeak)`);
  if (systemAgain) {
    systemAgain = false;
    void checkSystem();
  }
}

/** Fixes everything fixable at once, as administrator (Windows asks the person at the PC). */
async function fixSystem() {
  if (!system.supported || system.fixing || system.checking || !systemRaw) return;
  const ctx = systemContext();
  const script = fixScript(system.checks, ctx, systemRaw, RESULT_PLACEHOLDER);
  setSystem({ fixing: true, error: null });
  const r = await runFixes(script);
  const failed = r.done.filter((d) => d.startsWith('err:'));
  const NAMES: Record<string, string> = {
    firewall: `port ${ctx.port} ouvert dans le pare-feu`, firewallBlock: 'règles bloquant WingSpeak désactivées',
    nicPower: 'mise en veille de la carte réseau désactivée', nicSaving: 'économie d’énergie Ethernet désactivée', nicRestart: 'carte réseau redémarrée',
  };
  for (const d of r.done) {
    const [kind, id = '', ...rest] = d.split(':');
    if (kind === 'ok') engine.log('info', `Windows : ${NAMES[id] ?? id}`);
    else engine.log('error', `Windows : ${NAMES[id] ?? id} : échec (${rest.join(':').trim()})`);
  }
  if (r.error) engine.log('error', `Windows : ${r.error}`);
  setSystem({ fixing: false, error: r.error ?? (failed.length ? 'Une partie des corrections a échoué : voir le Journal' : null) });
  void checkSystem();
}

function send(c: Client, msg: ServerMsg) {
  c.ws.send(JSON.stringify(msg));
}

function broadcast(msg: ServerMsg, filter: (c: Client) => boolean = () => true) {
  const text = JSON.stringify(msg);
  for (const c of clients.values()) if (c.hello && filter(c)) c.ws.send(text);
}

// Bursts of changes (a slider dragged, a console poll) go out as one message per kind every 50 ms.
const QUEUE_MS = 50;
const queued = new Set<'state' | 'console' | 'presence'>();
function queue(kind: 'state' | 'console' | 'presence') {
  if (!queued.size) setTimeout(flushQueued, QUEUE_MS);
  queued.add(kind);
}
function flushQueued() {
  for (const k of queued) {
    if (k === 'state') {
      // Someone deleted (or a layout loaded): a browser that was them, or was moving them, is nobody now.
      for (const c of clients.values()) {
        if (c.personId !== null && !engine.hasPerson(c.personId)) c.personId = null;
        if (c.dragging !== null && !engine.hasPerson(c.dragging)) c.dragging = null;
      }
      queued.add('presence');
      broadcast({ t: 'state', state: engine.appState() });
      companionPush(engine);
    }
    else if (k === 'console') {
      broadcast({ t: 'console', ...engine.consoleView() });
      companionPush(engine); // a deafen is a bus muted on the console
    }
    else broadcast({ t: 'presence', clients: presence() });
  }
  queued.clear();
}

function presence(): ClientPresence[] {
  return [...clients.values()].filter((c) => c.hello)
    .map(({ id, name, role, personId, dragging, launcher }) => ({ id, name, role, personId, dragging, launcher }));
}

function roleOf(c: Client): Role {
  return c.launcher ? 'regie' : c.participant ? 'participant' : engine.roleFor(c.pin);
}

/**
 * The role a hello asks for. A code is compared only through the guard: past a few wrong codes, the
 * device must wait before trying again (and even the right code is refused meanwhile).
 */
function helloRole(c: Client): Role {
  const want = engine.data.settings.pin;
  if (c.launcher || c.participant || !want) return roleOf(c);
  if (!c.pin) return 'participant';
  const r = pinGuard.check(c.ws.data.ip, c.pin, want);
  if (r === 'locked') {
    const s = Math.ceil(pinGuard.waitFor(c.ws.data.ip) / 1000);
    send(c, { t: 'toast', kind: 'error', text: `Trop de codes faux : réessayez dans ${s} s` });
  }
  return r === 'ok' ? 'regie' : 'participant';
}

/** Everything a browser needs after its hello (or after its role changed). */
function welcome(c: Client) {
  send(c, { t: 'welcome', clientId: c.id, role: c.role, version: VERSION });
  send(c, { t: 'state', state: engine.appState() });
  send(c, { t: 'console', ...engine.consoleView() });
  if (c.role === 'regie') send(c, { t: 'scan', running: engine.scanning, results: engine.scanResults });
  if (c.role === 'regie') send(c, { t: 'system', state: system });
  send(c, { t: 'update', info: updater.info });
  send(c, networkMsg());
  queue('presence');
}

/** The régie code changed: who is régie is worked out again for everyone already connected. */
function recomputeRoles() {
  for (const c of clients.values()) {
    if (!c.hello) continue;
    const role = roleOf(c);
    if (role === c.role) continue;
    c.role = role;
    if (role !== 'regie') c.wantsLog = false;
    welcome(c);
  }
}

function onMessage(c: Client, msg: ClientMsg) {
  if (msg.t === 'hello') {
    c.hello = true;
    c.launcher = !!msg.launcher && msg.launcher === launcherToken;
    c.name = c.launcher ? 'Lanceur' : String(msg.name || 'Invité').slice(0, NAME_MAX);
    c.pin = typeof msg.pin === 'string' ? msg.pin : '';
    c.participant = !!msg.participant;
    c.role = helloRole(c);
    c.personId = !c.launcher && engine.hasPerson(msg.personId) ? msg.personId : null;
    // A wrong régie code answers a second later: guessing it by trying every code takes forever.
    if (c.pin && c.role !== 'regie' && !c.participant) setTimeout(() => clients.has(c.id) && welcome(c), 1000);
    else welcome(c);
    return;
  }
  if (!c.hello) return;
  switch (msg.t) {
    case 'claim':
      c.personId = engine.hasPerson(msg.personId) ? msg.personId : null;
      queue('presence');
      return;
    case 'drag':
      c.dragging = engine.hasPerson(msg.personId) ? msg.personId : null;
      queue('presence');
      return;
    case 'log.subscribe':
      c.wantsLog = !!msg.on && c.role === 'regie';
      if (c.wantsLog) send(c, { t: 'log', lines: engine.history.slice(-LOG_HISTORY), reset: true });
      return;
    case 'open.browser':
      if (c.role === 'regie') openBrowser(dev ? 'http://localhost:5173' : `http://localhost:${port}`);
      return;
    case 'system.check':
      if (c.role === 'regie') void checkSystem();
      return;
    case 'system.fix':
      // Windows asks for the administrator's consent on this PC: only from its own window.
      if (c.launcher) void fixSystem();
      else send(c, { t: 'toast', kind: 'error', text: 'À faire depuis la fenêtre WingSpeak du PC régie' });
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
  if (msg.t === 'settings.update' && msg.patch && 'port' in msg.patch && !c.launcher) {
    // Changing the port from a browser would cut that very browser off: the launcher only.
    send(c, { t: 'toast', kind: 'error', text: 'Le port se règle dans la fenêtre WingSpeak du PC régie' });
    return;
  }
  const before = { ...store.data.settings };
  try {
    const result = engine.handle(msg, { role: c.role, personId: c.personId, clientId: c.id });
    if (result?.prepareConfirm) send(c, { t: 'prepare.confirm', ...result.prepareConfirm });
    if (msg.t === 'person.create' && msg.self && result?.createdId) {
      // This browser is now that person.
      c.personId = result.createdId;
      send(c, { t: 'created', personId: result.createdId });
      queue('presence');
    }
  } catch (e) {
    const text = errorText(e);
    send(c, { t: 'toast', kind: 'error', text });
    if (!(e instanceof PermissionError)) engine.log('error', text);
    return;
  }
  if (msg.t !== 'settings.update') return;
  const s = store.data.settings;
  if (s.autoUpdate !== before.autoUpdate) updater.setAutomatic(s.autoUpdate);
  if (s.nic !== before.nic) broadcast(networkMsg());
  if ((['nic', 'ip', 'consoleKind', 'port'] as const).some((k) => s[k] !== before[k])) setTimeout(() => void checkSystem(), 300);
  if (s.pin !== before.pin) recomputeRoles();
  if (s.port !== before.port) movePort(s.port, c);
  if (s.autostart !== before.autostart && (!compiled || !setAutostart(s.autostart, process.execPath))) {
    s.autostart = before.autostart;
    queue('state');
    send(c, { t: 'toast', kind: 'error', text: compiled ? 'Impossible de modifier le démarrage avec Windows' : 'Seulement avec WingSpeak installé' });
  }
}

/** The port chosen in the launcher: the server moves there, and so does the launcher window. */
function movePort(next: number, c: Client) {
  let moved: Server<WsData>;
  try {
    moved = listen(next);
  } catch {
    store.data.settings.port = port;
    store.save();
    queue('state');
    send(c, { t: 'toast', kind: 'error', text: `Le port ${next} est déjà utilisé par une autre application` });
    return;
  }
  const old = server;
  server = moved;
  port = next;
  portTaken = null;
  broadcast({ t: 'toast', kind: 'info', text: `WingSpeak passe sur le port ${next} : les participants doivent rouvrir la nouvelle adresse` });
  broadcast(networkMsg());
  engine.log('info', `Port changé : ${next}`);
  // The launcher's page lives on the old port: it opens again on the new one.
  const win = windowProc;
  windowProc = null;
  win?.kill();
  if (!dev) openWindow();
  setTimeout(() => old.stop(true), 500);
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
  const headers: Record<string, string> = { 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' };
  // The Companion module: saved as a file, to import in Companion.
  if (pathname.endsWith('.tgz')) headers['Content-Disposition'] = `attachment; filename="wingspeak-companion-${VERSION}.tgz"`;
  return new Response(Bun.file(file), { headers });
}

// ───────────── launcher window ─────────────

let windowProc: Subprocess | null = null;
let quitting = false;

/** Opens the launcher window, or brings it to the front if it is already open. */
function openWindow(hidden = false) {
  if (process.platform !== 'win32') return;
  if (windowProc && windowProc.exitCode === null) {
    focusWindow(WINDOW_TITLE);
    return;
  }
  // While developing, the page comes from Vite (which forwards /ws to this server).
  const origin = dev ? 'http://127.0.0.1:5173' : `http://127.0.0.1:${port}`;
  const url = `${origin}/?launcher=${launcherToken}`;
  const flags = [...(hidden ? ['--hidden'] : []), ...(store.data.settings.trayMinimize ? [] : ['--no-tray-minimize'])];
  // The window watches this process: if the server dies, it says so instead of showing a dead page.
  flags.push(`--server-pid=${process.pid}`);
  const cmd = compiled ? [process.execPath, '--window', url, ...flags] : [process.execPath, Bun.main, '--window', url, ...flags];
  // Detached: otherwise Windows kills it with this process (Bun's job object), silently; detached,
  // it outlives a server that dies and tells the user. A normal quit still closes it (shutdown).
  const proc = Bun.spawn(cmd, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', detached: true });
  windowProc = proc;
  void proc.exited.then(() => {
    if (windowProc !== proc) return; // replaced (the port moved): not a request to quit
    windowProc = null;
    // Closing the launcher quits WingSpeak (the console keeps its settings). Not while developing.
    if (!quitting && !dev) shutdown();
  });
}

function isLoopback(ip: string | undefined) {
  return !!ip && (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1');
}

// ───────────── start ─────────────

engine = new Engine(store, {
  state: () => queue('state'),
  console: () => {
    queue('console');
    const info = engine?.driver?.info;
    keepAwake(!!info && info.kind !== 'sim' && info.status === 'online');
  },
  log: (lines: LogLine[]) => {
    for (const l of lines) if (l.dir === 'error' || l.dir === 'info') console.log(`[${l.dir}] ${l.text}`);
    broadcast({ t: 'log', lines }, (c) => c.wantsLog && c.role === 'regie');
  },
  scan: (running, results) => broadcast({ t: 'scan', running, results }, (c) => c.role === 'regie'),
  toast: (kind, text, to?: Actor) => {
    const msg: ServerMsg = { t: 'toast', kind, text };
    if (!to?.clientId) broadcast(msg);
    else {
      const c = clients.get(to.clientId);
      if (c) send(c, msg);
    }
  },
});

updater = new Updater(
  VERSION,
  store.data.skippedVersion ?? null,
  (info) => broadcast({ t: 'update', info }),
  () => setTimeout(shutdown, 800), // the installer replaces our files once we are gone
);
updater.setAutomatic(store.data.settings.autoUpdate);

console.log(`WingSpeak ${VERSION} — http://localhost:${port}`);
for (const u of lanUrls()) console.log(`  sur le réseau : ${u}`);
console.log(`  données : ${store.path}`);
if ((!dev && !args.includes('--no-window')) || args.includes('--launcher')) {
  openWindow(args.includes('--startup') && store.data.settings.startMinimized);
}
started = true;
void checkSystem();

function shutdown() {
  if (quitting) return;
  quitting = true;
  windowProc?.kill();
  broadcast({ t: 'toast', kind: 'info', text: 'Le serveur WingSpeak s’est arrêté' });
  try {
    engine.shutdown();
  } catch (e) {
    console.error('Arrêt :', e);
  } finally {
    setTimeout(() => {
      server.stop(true);
      process.exit(0);
    }, 200);
  }
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
