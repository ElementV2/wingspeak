import { useSyncExternalStore } from 'react';
import type {
  AppState, ClientMsg, ClientPresence, ConsoleInfo, LogLine, NetInterface, Person, Role, ScanResult, ServerMsg, SystemState, Topology, UpdateInfo,
} from '../../shared/types.ts';

export const APP_VERSION = __APP_VERSION__;

/** Set when this page is the launcher window opened by WingSpeak.exe itself. */
export const LAUNCHER_TOKEN = new URLSearchParams(location.search).get('launcher');

export interface Toast {
  id: number;
  kind: 'info' | 'error';
  text: string;
}

/** A journal line as the page keeps it: with a number that never changes. */
interface JournalLine extends LogLine {
  seq: number;
}
const LOG_KEEP = 600;
let logSeq = 0;

export interface Snap {
  connected: boolean;
  everConnected: boolean;
  clientId: string | null;
  role: Role;
  /** The port the server listens on, and the one it wanted if another application had it. */
  port: number | null;
  portTaken: number | null;
  /** The server asks before pre-fader changes mixes nobody uses here. */
  prepareConfirm: { sends: number; neighbours: string[] } | null;
  urls: string[];
  interfaces: NetInterface[];
  /** What Windows needs (firewall, network card): the régie only. */
  system: SystemState | null;
  state: AppState | null;
  console: { info: ConsoleInfo; topology: Topology } | null;
  presence: ClientPresence[];
  scan: { running: boolean; results: ScanResult[] };
  log: JournalLine[];
  update: UpdateInfo | null;
  toasts: Toast[];
}

export interface Identity {
  name: string;
  pin: string;
  personId: string | null;
  /** Chose the participant view, even where the régie needs no code. */
  participant?: boolean;
}

const ID_KEY = 'wingspeak.identity';

function loadIdentity(): Identity | null {
  try {
    const v = JSON.parse(localStorage.getItem(ID_KEY) || 'null');
    // A stored value from another version, or edited by hand: only well-formed fields are kept.
    return v && typeof v.name === 'string'
      ? { name: v.name, pin: typeof v.pin === 'string' ? v.pin : '', personId: typeof v.personId === 'string' ? v.personId : null, participant: !!v.participant }
      : null;
  } catch {
    return null;
  }
}

let identity: Identity | null = loadIdentity();

let snap: Snap = {
  connected: false,
  everConnected: false,
  clientId: null,
  role: 'participant',
  port: null,
  portTaken: null,
  prepareConfirm: null,
  urls: [],
  interfaces: [],
  system: null,
  state: null,
  console: null,
  presence: [],
  scan: { running: false, results: [] },
  log: [],
  update: null,
  toasts: [],
};

const listeners = new Set<() => void>();
function set(patch: Partial<Snap>) {
  snap = { ...snap, ...patch };
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useSnap<T>(sel: (s: Snap) => T): T {
  return useSyncExternalStore(subscribe, () => sel(snap));
}


// ───────────── socket ─────────────

let ws: WebSocket | null = null;
let retry = 400;
let wantsLog = false;

function connect() {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  const sock = new WebSocket(url);
  ws = sock;
  sock.onopen = () => {
    retry = 400;
    hello();
  };
  sock.onmessage = (e) => {
    // One bad message must not stop the page from taking the next ones.
    let m: ServerMsg;
    try {
      m = JSON.parse(String(e.data)) as ServerMsg;
    } catch {
      return;
    }
    onMessage(m);
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    set({ connected: false });
    setTimeout(connect, retry);
    retry = Math.min(retry * 1.6, 3000);
  };
}

function hello() {
  // Before the person introduced themselves, connect as a guest so the join sheet can list people.
  if (LAUNCHER_TOKEN) {
    rawSend({ t: 'hello', name: 'Lanceur', launcher: LAUNCHER_TOKEN });
  } else {
    const id = identity ?? { name: 'Invité', pin: '', personId: null };
    rawSend({ t: 'hello', name: id.name, pin: id.pin || undefined, personId: id.personId, participant: !!id.participant || undefined });
  }
  if (wantsLog) rawSend({ t: 'log.subscribe', on: true });
}

function rawSend(m: ClientMsg): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(m));
  return true;
}

let toastId = 0;
export function toast(kind: Toast['kind'], text: string) {
  const t = { id: ++toastId, kind, text };
  set({ toasts: [...snap.toasts.slice(-3), t] });
  setTimeout(() => set({ toasts: snap.toasts.filter((x) => x.id !== t.id) }), kind === 'error' ? 5000 : 3000);
}

/** Copies text for the user to paste elsewhere, and says whether it worked. */
export function copyText(text: string, done = 'Copié') {
  // No clipboard API on a page served over plain http to another machine: said, not silently ignored.
  if (!navigator.clipboard) return toast('error', 'Copie impossible ici : sélectionnez le texte et copiez-le');
  navigator.clipboard.writeText(text).then(() => toast('info', done), () => toast('error', 'Copie impossible'));
}

function onMessage(m: ServerMsg) {
  switch (m.t) {
    case 'welcome':
      // A new server version is running (after an update): take its interface.
      if (m.version !== APP_VERSION && !import.meta.env.DEV) {
        location.reload();
        return;
      }
      set({ connected: true, everConnected: true, clientId: m.clientId, role: m.role });
      if (!LAUNCHER_TOKEN && identity?.pin && m.role !== 'regie') {
        // Forgotten at once: sent again at every reconnection, a wrong code would make this device wait.
        toast('error', 'Code régie incorrect');
        patchIdentity({ pin: '' });
      }
      return;
    case 'state': {
      // The person this browser claimed may have been deleted.
      if (identity?.personId && !m.state.persons[identity.personId]) patchIdentity({ personId: null });
      set({ state: m.state });
      return;
    }
    case 'console': {
      // Most console messages only change its state (round trip, ready): the strips stay the same
      // object, so nothing that shows them draws again.
      const prev = snap.console?.topology;
      const topology = prev && JSON.stringify(prev) === JSON.stringify(m.topology) ? prev : m.topology;
      set({ console: { info: m.info, topology } });
      return;
    }
    case 'presence':
      set({ presence: m.clients });
      return;
    case 'scan':
      set({ scan: { running: m.running, results: m.results } });
      return;
    case 'log': {
      // Each line gets a number of its own: the journal keeps its rows when old ones drop off.
      const lines = m.lines.map((l) => ({ ...l, seq: ++logSeq }));
      set({ log: (m.reset ? lines : [...snap.log, ...lines]).slice(-LOG_KEEP) });
      return;
    }
    case 'update':
      set({ update: m.info });
      return;
    case 'toast':
      toast(m.kind, m.text);
      return;
    case 'network':
      set({ interfaces: m.interfaces, urls: m.urls, port: m.port, portTaken: m.portTaken });
      return;
    case 'system':
      set({ system: m.state });
      return;
    case 'prepare.confirm':
      set({ prepareConfirm: { sends: m.sends, neighbours: m.neighbours } });
      return;
    case 'created':
      patchIdentity({ personId: m.personId });
      return;
  }
}

export function start() {
  connect();
}

/** When a click could not reach the server, the last time it was said (once is enough per moment). */
let toldOffline = 0;

/** A change asked by the user: if the server cannot be reached, they are told it did not happen. */
export function send(m: ClientMsg) {
  if (rawSend(m) || m.t === 'drag') return;
  const now = Date.now();
  if (now - toldOffline < 4000) return;
  toldOffline = now;
  toast('error', 'Serveur injoignable : le changement n’a pas été envoyé');
}

// ───────────── actions used from several places ─────────────

type SettingsPatch = Extract<ClientMsg, { t: 'settings.update' }>['patch'];

export function updateSettings(patch: SettingsPatch) {
  send({ t: 'settings.update', patch });
}

export function updatePerson(id: string, patch: Partial<Person>) {
  send({ t: 'person.update', id, patch });
}

/** Into a group (at the end), or out of every group with null. */
export function movePerson(id: string, roomId: string | null) {
  send({ t: 'person.move', id, roomId });
}

/** Pre-fader for the sends in use: asked again with `confirm` once the user accepted the warning. */
export function checkSystem() {
  send({ t: 'system.check' });
}

export function fixSystem() {
  send({ t: 'system.fix' });
}

export function prepareSends(confirm = false) {
  set({ prepareConfirm: null });
  send({ t: 'console.prepare', confirm });
}

export function dismissPrepare() {
  set({ prepareConfirm: null });
}

/** Changes this browser's identity, if it has one. */
export function patchIdentity(patch: Partial<Identity>) {
  if (identity) setIdentity({ ...identity, ...patch });
}

export function setIdentity(id: Identity) {
  const changedAuth = !identity || identity.pin !== id.pin || identity.name !== id.name || !!identity.participant !== !!id.participant;
  const changedPerson = identity?.personId !== id.personId;
  identity = id;
  try {
    localStorage.setItem(ID_KEY, JSON.stringify(id));
  } catch {
    // Private browsing or storage full: the identity holds for this visit only.
  }
  if (changedAuth) hello();
  else if (changedPerson) rawSend({ t: 'claim', personId: id.personId });
  for (const l of listeners) l();
}

export function getIdentity() {
  return identity;
}

export function useIdentity() {
  return useSyncExternalStore(subscribe, () => identity);
}

export function subscribeLog(on: boolean) {
  wantsLog = on;
  if (on) set({ log: [] });
  rawSend({ t: 'log.subscribe', on });
}

