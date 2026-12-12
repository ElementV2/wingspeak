// A small HTTP API for Bitfocus Companion (Stream Deck): mute a mic, deafen (ear + mic, as on
// Discord), talk to all, move someone to a group, and read the state back for the button feedback. People and groups are named as in the app.
// Every change goes through Engine.handle, like a click in the interface: every screen follows.

import type { Engine } from './engine.ts';
// Accents, case and spaces around do not matter in a name typed in Companion: names compare folded.
import { errorText, fold } from '../shared/text.ts';
import { PinGuard } from './pin.ts';
import { sameHost } from './network.ts';

/** Words that mean "in no group" in a URL. */
const NO_ROOM = new Set(['none', 'aucun', 'lobby', '-']);

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const fail = (status: number, error: string) => json({ ok: false, error }, status);

/** What Companion stores and reads with jsonpath: `$.Morgan.muted`, `$.Morgan.room`. */
type NamedState = { muted: boolean; deaf: boolean; broadcast: boolean; room: string | null };
export function companionState(engine: Engine): Record<string, NamedState> {
  const { persons, rooms } = engine.data;
  const roomOf = new Map<string, string>();
  for (const r of rooms) for (const m of r.members) roomOf.set(m, r.name);
  const out: Record<string, NamedState> = {};
  for (const p of Object.values(persons)) {
    if (Object.hasOwn(out, p.name)) continue; // two people with one name: the first one answers
    out[p.name] = { muted: p.micMuted, deaf: engine.isDeaf(p), broadcast: p.broadcast, room: roomOf.get(p.id) ?? null };
  }
  return out;
}

/** What the WingSpeak Companion module reads: ids for its lists, names to show. */
export interface CompanionInfo {
  persons: {
    id: string; name: string; room: string | null;
    muted: boolean; deaf: boolean; broadcast: boolean;
    hasMic: boolean; hasEar: boolean;
  }[];
  rooms: { id: string; name: string }[];
  /** Old ids of deleted people and their name: a button made for one finds them again under that name. */
  formerNames: Record<string, string>;
}

export function companionInfo(engine: Engine): CompanionInfo {
  const { persons, rooms, lobby } = engine.data;
  const formerNames = Object.fromEntries(Object.entries(engine.data.formerNames ?? {}).filter(([id]) => !Object.hasOwn(persons, id)));
  const out: CompanionInfo = { persons: [], rooms: rooms.map(({ id, name }) => ({ id, name })), formerNames };
  // In the app's order: groups first, then the people in no group.
  const add = (id: string, room: string | null) => {
    const p = persons[id];
    if (!p) return;
    out.persons.push({
      id, name: p.name, room,
      muted: p.micMuted, deaf: engine.isDeaf(p), broadcast: p.broadcast,
      hasMic: !!p.mic, hasEar: !!p.ear,
    });
  };
  for (const r of rooms) for (const m of r.members) add(m, r.id);
  for (const m of lobby) add(m, null);
  return out;
}

// The module stays connected to /api/companion/events (Server-Sent Events): each change goes out at once.
// Each stream keeps the last state it was sent, so that it gets a state only when its own differs
// (a module that just connected is never skipped because another one had that state already).
const streams = new Map<ReadableStreamDefaultController<Uint8Array>, string>();
const encoder = new TextEncoder();
/** Under Bun's idle timeout, so that a quiet stream is not cut. */
const PING_MS = 5000;

function push(c: ReadableStreamDefaultController<Uint8Array>, text: string) {
  try {
    c.enqueue(encoder.encode(text));
  } catch {
    streams.delete(c); // the module went away
  }
}

const stateText = (engine: Engine) => `data: ${JSON.stringify(companionInfo(engine))}\n\n`;

/**
 * The app or the console changed: every connected module gets the state, when it is different from
 * what that module has (the console reports often: faders, names; a deafen is a bus muted on it).
 */
export function companionPush(engine: Engine) {
  if (!streams.size) return;
  const text = stateText(engine);
  for (const [c, last] of streams) {
    if (last === text) continue;
    streams.set(c, text);
    push(c, text);
  }
}

function events(engine: Engine): Response {
  let ctl: ReadableStreamDefaultController<Uint8Array>;
  let timer: ReturnType<typeof setInterval>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      ctl = c;
      const text = stateText(engine);
      streams.set(c, text);
      push(c, text);
      timer = setInterval(() => (streams.has(c) ? push(c, ': ping\n\n') : clearInterval(timer)), PING_MS);
    },
    cancel() {
      streams.delete(ctl);
      clearInterval(timer);
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } });
}

/** One guard for the whole process: an address that guesses codes here waits as in the browser. */
const defaultGuard = new PinGuard();

/**
 * The answer to /api/companion/…, or null when the path is not ours. `from` is the caller's address:
 * wrong codes from one address make it wait (see pin.ts).
 */
export function companionRequest(engine: Engine, req: Request, url: URL, from = 'local', guard = defaultGuard): Response | null {
  if (url.pathname !== '/api/companion' && !url.pathname.startsWith('/api/companion/')) return null;
  // Companion is a program, not a web page: a page of another site open on a PC of the network
  // (which its browser marks with an Origin) must not drive the intercom.
  const origin = req.headers.get('origin');
  if (origin !== null && !sameHost(origin, req.headers.get('host'))) return fail(403, 'Interdit');
  const pin = engine.data.settings.pin;
  if (pin) {
    const given = req.headers.get('x-wingspeak-pin') ?? url.searchParams.get('pin') ?? '';
    const r = guard.check(from, given, pin);
    if (r === 'locked') return fail(429, 'Trop de codes faux : réessayez plus tard');
    if (r === 'wrong') return fail(401, 'Code régie manquant ou faux (?pin=…)');
  }

  let parts: string[];
  try {
    parts = url.pathname.split('/').slice(3).map((s) => decodeURIComponent(s));
  } catch {
    return fail(400, 'Adresse mal formée');
  }
  const [action, who, what] = parts;
  if (!action || action === 'state' || action === 'info' || action === 'events') {
    if (req.method !== 'GET') return fail(405, 'GET attendu');
    if (action === 'events') return events(engine);
    return json(action === 'info' ? companionInfo(engine) : companionState(engine));
  }
  if (req.method !== 'POST') return fail(405, 'POST attendu');

  const persons = Object.values(engine.data.persons);
  // A name only counts when one person has it: two people called the same are never guessed between.
  const byName = (name: string) => {
    const same = persons.filter((p) => fold(p.name) === fold(name));
    return same.length === 1 ? same[0] : undefined;
  };
  // By id (always unique); by the name of someone deleted under that id (created again since); by name.
  const formerNames = engine.data.formerNames ?? {};
  const former = who && Object.hasOwn(formerNames, who) ? formerNames[who] : undefined;
  const person = who ? (engine.hasPerson(who) ? engine.data.persons[who] : undefined) ?? (former ? byName(former) : undefined) ?? byName(who) : undefined;
  if (!person) return fail(404, `Personne introuvable : ${who ?? ''}`);
  const regie = { role: 'regie' as const, personId: null };

  /** on / off / toggle from the current value; null when the word is something else. */
  const wanted = (now: boolean) => (what === 'on' ? true : what === 'off' ? false : what === 'toggle' ? !now : null);
  try {
    if (action === 'mute') {
      const muted = wanted(person.micMuted);
      if (muted === null) return fail(400, 'Attendu : /mute/<nom>/on, off ou toggle');
      engine.handle({ t: 'person.update', id: person.id, patch: { micMuted: muted } }, regie);
      return json({ ok: true, name: person.name, muted });
    }
    if (action === 'deaf') {
      const deaf = wanted(engine.isDeaf(person));
      if (deaf === null) return fail(400, 'Attendu : /deaf/<nom>/on, off ou toggle');
      if (!person.ear) return fail(400, `${person.name} n’a pas d’écoute`);
      engine.handle({ t: 'mix.mute', id: person.ear, muted: deaf }, regie);
      return json({ ok: true, name: person.name, deaf });
    }
    if (action === 'broadcast') {
      const broadcast = wanted(person.broadcast);
      if (broadcast === null) return fail(400, 'Attendu : /broadcast/<nom>/on, off ou toggle');
      engine.handle({ t: 'person.update', id: person.id, patch: { broadcast } }, regie);
      return json({ ok: true, name: person.name, broadcast });
    }
    if (action === 'room') {
      if (!what) return fail(400, 'Attendu : /room/<nom>/<groupe> (ou none)');
      let roomId: string | null = null;
      if (!NO_ROOM.has(fold(what))) {
        const room = engine.data.rooms.find((r) => r.id === what || fold(r.name) === fold(what));
        if (!room) return fail(404, `Groupe introuvable : ${what}`);
        roomId = room.id;
      }
      engine.handle({ t: 'person.move', id: person.id, roomId }, regie);
      return json({ ok: true, name: person.name, room: roomId && engine.data.rooms.find((r) => r.id === roomId)!.name });
    }
  } catch (e) {
    return fail(400, errorText(e));
  }
  return fail(404, `Commande inconnue : ${action}`);
}
