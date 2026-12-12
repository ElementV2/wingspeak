import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine, MAX_ROOMS } from '../src/server/engine.ts';
import { Store, cleanSettings, parseData } from '../src/server/store.ts';
import { companionRequest } from '../src/server/companion.ts';
import { parseClientMsg } from '../src/server/messages.ts';
import { PIN_LOCK_MS, PIN_TRIES, PinGuard, samePin } from '../src/server/pin.ts';
import { sameHost } from '../src/server/network.ts';
import { decode, encode, f, i } from '../src/server/osc.ts';
import { dbToX32, dbToX32Send, sendStep, x32ToDb } from '../src/server/drivers/x32law.ts';
import { wingLevel } from '../src/server/drivers/wing.ts';
import type { SimDriver } from '../src/server/drivers/sim.ts';

// What production must survive: hostile or broken input, a crash at the wrong moment, a console's
// rounding. One test per defect found in the release audit.

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wingspeak-hardening-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const regie = { role: 'regie' as const, personId: null };

async function setup() {
  const store = new Store(fs.mkdtempSync(path.join(dir, 's-')));
  const engine = new Engine(store, { state() {}, console() {}, log() {}, scan() {}, toast() {} });
  await wait(700); // simulator online and ready
  return { store, engine, sim: engine.driver as SimDriver };
}

describe('browser messages', () => {
  test('anything but an object with a type is ignored, never thrown', () => {
    for (const raw of ['null', '5', '"x"', '[]', '[1]', '{}', '{"t":3}', 'not json', '', '{"t":null}']) {
      expect(parseClientMsg(raw)).toBeNull();
    }
    expect(parseClientMsg('{"t":"drag","personId":null}')).toEqual({ t: 'drag', personId: null });
    expect(parseClientMsg(new TextEncoder().encode('{"t":"console.scan"}'))).toEqual({ t: 'console.scan' });
  });

  test('origin check: same host only, a malformed origin is another site', () => {
    expect(sameHost('http://192.168.1.10:7300', '192.168.1.10:7300')).toBe(true);
    expect(sameHost('http://evil.example', '192.168.1.10:7300')).toBe(false);
    expect(sameHost('null', '192.168.1.10:7300')).toBe(false);
    expect(sameHost('http://192.168.1.10:7300', null)).toBe(false);
  });
});

describe('régie code', () => {
  test('constant-time comparison', () => {
    expect(samePin('1234', '1234')).toBe(true);
    expect(samePin('1235', '1234')).toBe(false);
    expect(samePin('', '1234')).toBe(false);
    expect(samePin('12345', '1234')).toBe(false);
  });

  test('wrong codes make an address wait, longer each time; the right one is refused meanwhile', () => {
    let t = 0;
    const g = new PinGuard(() => t);
    for (let k = 0; k < PIN_TRIES - 1; k++) expect(g.check('a', '0000', '4321')).toBe('wrong');
    expect(g.waitFor('a')).toBe(0);
    expect(g.check('a', '0001', '4321')).toBe('wrong'); // the PIN_TRIES-th: now it waits
    expect(g.waitFor('a')).toBe(PIN_LOCK_MS);
    expect(g.check('a', '4321', '4321')).toBe('locked');
    // Another device is not affected.
    expect(g.check('b', '4321', '4321')).toBe('ok');
    t += PIN_LOCK_MS;
    expect(g.check('a', '0002', '4321')).toBe('wrong');
    expect(g.waitFor('a')).toBe(PIN_LOCK_MS * 2); // doubled
    t += PIN_LOCK_MS * 2;
    expect(g.check('a', '4321', '4321')).toBe('ok');
    expect(g.check('a', '0003', '4321')).toBe('wrong'); // forgiven after the right code
    expect(g.waitFor('a')).toBe(0);
  });

  test('brute force over the Stream Deck API is locked out too', async () => {
    const { engine, store } = await setup();
    store.data.settings.pin = '4321';
    const guard = new PinGuard();
    const call = (pin: string) => {
      const url = new URL(`http://x/api/companion/state?pin=${pin}`);
      return companionRequest(engine, new Request(url), url, '10.0.0.9', guard)!.status;
    };
    for (let k = 0; k < PIN_TRIES; k++) expect(call(String(k).padStart(4, '0'))).toBe(401);
    expect(call('4321')).toBe(429);
    engine.shutdown();
  });

  test('Stream Deck API: a page of another site is refused, a malformed address is a 400', async () => {
    const { engine } = await setup();
    const url = new URL('http://192.168.1.10:7300/api/companion/state');
    const req = new Request(url, { headers: { origin: 'http://evil.example', host: '192.168.1.10:7300' } });
    expect(companionRequest(engine, req, url)!.status).toBe(403);
    const bad = new URL('http://x/api/companion/mute/%E0%A4%A/on');
    expect(companionRequest(engine, new Request(bad, { method: 'POST' }), bad)!.status).toBe(400);
    const proto = new URL('http://x/api/companion/mute/__proto__/on');
    expect(companionRequest(engine, new Request(proto, { method: 'POST' }), proto)!.status).toBe(404);
    engine.shutdown();
  });
});

describe('engine', () => {
  test('"__proto__" and "constructor" are nobody: no prototype is ever changed', async () => {
    const { engine, store } = await setup();
    for (const id of ['__proto__', 'constructor', 'toString']) {
      expect(engine.hasPerson(id)).toBe(false);
      expect(() => engine.handle({ t: 'person.update', id, patch: { name: 'pwn' } }, regie)).toThrow();
      expect(() => engine.handle({ t: 'person.move', id, roomId: null }, regie)).toThrow();
      expect(() => engine.handle({ t: 'person.delete', id }, regie)).toThrow();
    }
    expect(({} as { name?: string }).name).toBeUndefined();
    expect(store.data.lobby).toEqual([]);
    engine.shutdown();
  });

  test('groups and people are capped; a bad index moves nothing', async () => {
    const { engine, store } = await setup();
    for (let k = 0; k < MAX_ROOMS; k++) engine.handle({ t: 'room.create', name: `G${k}` }, regie);
    expect(() => engine.handle({ t: 'room.create', name: 'one more' }, regie)).toThrow();
    const first = store.data.rooms[0]!.id;
    engine.handle({ t: 'room.move', id: first, index: Number.NaN }, regie);
    engine.handle({ t: 'room.move', id: first, index: '3' as unknown as number }, regie);
    expect(store.data.rooms[0]!.id).toBe(first);
    engine.shutdown();
  });

  test('a deafen never stays behind on a bus (ear given away, person deleted, layout loaded)', async () => {
    const { engine, store, sim } = await setup();
    const create = (name: string, mic: string, ear: string) => {
      engine.handle({ t: 'person.create', name, mic, ear }, regie);
      return Object.values(store.data.persons).find((p) => p.name === name)!;
    };
    const a = create('A', 'ch:1', 'bus:1');
    const deaf = (id: string, ear: string) => engine.handle({ t: 'mix.mute', id: ear, muted: true }, { role: 'participant', personId: id });

    // 1. A, deaf on bus 1, moves to bus 2: bus 1 is open again, A's mic back as it was.
    deaf(a.id, 'bus:1');
    expect(sim.mix('bus:1')!.muted).toBe(true);
    expect(store.data.persons[a.id]!.micMuted).toBe(true);
    engine.handle({ t: 'person.update', id: a.id, patch: { ear: 'bus:2' } }, regie);
    expect(sim.mix('bus:1')!.muted).toBe(false);
    expect(store.data.persons[a.id]!.micMuted).toBe(false);
    expect(store.data.persons[a.id]!.micBeforeDeaf).toBeUndefined();

    // 2. B takes the ear of deaf A: B is not deaf with an open mic.
    deaf(a.id, 'bus:2');
    const b = create('B', 'ch:2', 'bus:2');
    expect(sim.mix('bus:2')!.muted).toBe(false);
    expect(store.data.persons[a.id]!.ear).toBeNull();
    expect(store.data.persons[a.id]!.micMuted).toBe(false);

    // 3. Deleting someone deaf opens their bus.
    deaf(b.id, 'bus:2');
    engine.handle({ t: 'person.delete', id: b.id }, regie);
    expect(sim.mix('bus:2')!.muted).toBe(false);

    // 4. A layout saved while someone was deaf comes back with nobody deaf and the mic as before.
    const c = create('C', 'ch:3', 'bus:3');
    deaf(c.id, 'bus:3');
    engine.handle({ t: 'preset.save', name: 'Sourd' }, regie);
    engine.handle({ t: 'preset.load', id: store.data.presets[0]!.id }, regie);
    expect(sim.mix('bus:3')!.muted).toBe(false);
    const c2 = store.data.persons[c.id]!;
    expect(c2.micMuted).toBe(false);
    expect(c2.micBeforeDeaf).toBeUndefined();
    engine.shutdown();
  });

  test('two mics linked into one strip: the shared send is written once per pass, "on" winning', async () => {
    const { engine, store, sim } = await setup();
    engine.handle({ t: 'room.create', name: 'Plateau' }, regie);
    const room = store.data.rooms[0]!.id;
    engine.handle({ t: 'person.create', name: 'Ecoute', ear: 'bus:4', roomId: room }, regie);
    engine.handle({ t: 'person.create', name: 'Dedans', mic: 'ch:5', roomId: room }, regie);
    engine.handle({ t: 'person.create', name: 'Dehors', mic: 'ch:6', roomId: null }, regie);
    await wait(20);
    // The simulator has no links: on a desk where 5-6 are linked both ids resolve to one strip.
    const linked = sim.source('ch:5')!;
    const original = sim.source.bind(sim);
    sim.source = (id: string) => (id === 'ch:6' ? linked : original(id));
    let writes = 0;
    const setSend = sim.setSend.bind(sim);
    sim.setSend = (s, m, on, db) => { if (m.id === 'bus:4') writes++; setSend(s, m, on, db); };
    engine.reconcile();
    engine.reconcile();
    expect(sim.getSend(linked, sim.mix('bus:4')!).on).toBe(true);
    expect(writes).toBeLessThanOrEqual(1);
    engine.shutdown();
  });
});

describe('data file', () => {
  test('parts of the wrong shape are dropped instead of crashing the start', () => {
    expect(parseData('not json')).toBeNull();
    expect(parseData('null')).toBeNull();
    expect(parseData('[]')).toBeNull();
    const d = parseData(JSON.stringify({
      persons: { a: { id: 'a', name: 'A' }, b: { id: 'x', name: 'mauvais id' }, c: null, d: { id: 'd', name: 'D' } },
      rooms: [{ id: 'r', name: 'R', members: ['a', 'ghost', 'a'] }, { id: 7 }, null],
      lobby: 'nope',
      presets: [{ id: 'p' }],
      settings: { ip: 'console.local', port: 80, pin: '12' },
      formerNames: { z: 'Z', y: 3 },
    }))!;
    expect(Object.keys(d.persons)).toEqual(['a', 'd']);
    expect(d.rooms).toEqual([{ id: 'r', name: 'R', color: 0, members: ['a'] }]);
    expect(d.lobby).toEqual(['d']); // nobody is lost: D was in no group
    expect(d.presets).toEqual([]);
    expect(d.settings.ip).toBe('');
    expect(d.settings.port).toBe(7300);
    expect(d.settings.pin).toBe('12');
    expect(d.formerNames).toEqual({ z: 'Z' });
  });

  test('a save leaves a .bak; a damaged file is set aside and the .bak takes over', () => {
    const d = fs.mkdtempSync(path.join(dir, 'store-'));
    const s1 = new Store(d);
    s1.data.rooms.push({ id: 'r1', name: 'Premier', color: 0, members: [] });
    s1.flush();
    s1.data.rooms.push({ id: 'r2', name: 'Second', color: 0, members: [] });
    s1.flush();
    expect(fs.existsSync(path.join(d, 'wingspeak.json.bak'))).toBe(true);
    // A power cut left half a file.
    fs.writeFileSync(path.join(d, 'wingspeak.json'), '{"rooms": [');
    const s2 = new Store(d);
    expect(s2.data.rooms.map((r) => r.name)).toEqual(['Premier']);
    expect(fs.readdirSync(d).some((f) => f.startsWith('wingspeak.json.illisible-'))).toBe(true);
    // Between the two renames of a save: no file, only the .bak.
    fs.rmSync(path.join(d, 'wingspeak.json'), { force: true });
    expect(new Store(d).data.rooms.map((r) => r.name)).toEqual(['Premier']);
  });

  test('the console address must be an IPv4 address', () => {
    expect(cleanSettings({ ip: '192.168.1.50' })).toEqual({ ip: '192.168.1.50' });
    expect(cleanSettings({ ip: '' })).toEqual({ ip: '' });
    expect(cleanSettings({ ip: 'wing.local' })).toEqual({});
    expect(cleanSettings({ ip: '300.1.1.1' })).toEqual({});
  });
});

describe('console levels', () => {
  test('X32 law at its edges', () => {
    for (const bad of [Number.NaN, Number.NEGATIVE_INFINITY, -144, -90, -90.5]) expect(dbToX32(bad)).toBe(0);
    expect(dbToX32(10)).toBe(1);
    expect(dbToX32(10.5)).toBe(1);
    expect(dbToX32(Number.POSITIVE_INFINITY)).toBe(1);
    expect(Math.abs(dbToX32(-60) - 0.0625)).toBeLessThanOrEqual(1 / 1023);
    expect(Math.abs(dbToX32(-30) - 0.25)).toBeLessThanOrEqual(1 / 1023);
    expect(Math.abs(dbToX32(-10) - 0.5)).toBeLessThanOrEqual(1 / 1023);
    expect(x32ToDb(-1)).toBe(-144);
    expect(x32ToDb(Number.NaN)).toBe(-144);
    expect(x32ToDb(1.5)).toBe(10);
    // Monotonic over the whole fader.
    let last = -Infinity;
    for (let k = 1; k <= 1023; k++) {
      const db = x32ToDb(k / 1023);
      expect(db).toBeGreaterThan(last);
      last = db;
    }
  });

  test('send levels have 161 positions; a level is the same as its read-back', () => {
    expect(sendStep(-144)).toBe(0);
    expect(sendStep(10)).toBe(160);
    expect(sendStep(-89)).toBe(0); // so low it is −∞ on a send
    for (let k = 0; k <= 160; k++) {
      const back = x32ToDb(k / 160); // what the console answers
      expect(sendStep(back)).toBe(k);
      expect(dbToX32Send(back)).toBe(k / 160);
    }
    // One position apart is a different level (it was taken for the same one).
    expect(sendStep(x32ToDb(80 / 160))).not.toBe(sendStep(x32ToDb(81 / 160)));
  });

  test('WING: every level at or under −90 dB is −oo', () => {
    expect(wingLevel(-95)).toBe(-144);
    expect(wingLevel(-90)).toBe(-144);
    expect(wingLevel(-89.9)).toBeCloseTo(-89.9);
    expect(wingLevel(20)).toBe(10);
  });
});

describe('OSC', () => {
  test('tags without data (T F N I) are skipped, the arguments after them still read', () => {
    const plain = encode('/abc', [i(7)]);
    // Same message with ",Ti": the T adds a tag and no byte.
    const tags = new TextEncoder().encode(',Ti\0');
    const out = new Uint8Array(8 + 4 + 4);
    out.set(plain.subarray(0, 8), 0);
    out.set(tags, 8);
    out.set(plain.subarray(12, 16), 12);
    expect(decode(out)).toEqual({ address: '/abc', args: [i(7)] });
  });

  test('malformed packets are null, never an exception', () => {
    const good = encode('/ch/01/mix/01/level', [f(0.5)]);
    for (let n = 0; n < good.length; n++) expect(() => decode(good.subarray(0, n))).not.toThrow();
    expect(decode(new Uint8Array(0))).toBeNull();
    expect(decode(new TextEncoder().encode('#bundle\0'))).toBeNull();
    const blob = new Uint8Array([...new TextEncoder().encode('/b\0\0,b\0\0'), 0xff, 0xff, 0xff, 0xff]);
    expect(decode(blob)).toBeNull(); // negative blob length
  });
});
