import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine } from '../src/server/engine.ts';
import { Store } from '../src/server/store.ts';
import { companionPush, companionRequest } from '../src/server/companion.ts';
import { consoleReady } from './util.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wingspeak-companion-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const regie = { role: 'regie' as const, personId: null };

function call(engine: Engine, method: string, p: string) {
  const url = new URL(`http://x${p}`);
  return companionRequest(engine, new Request(url, { method }), url)!;
}

test('Companion mutes, moves and reads back by name', async () => {
  let states = 0;
  const store = new Store(fs.mkdtempSync(path.join(dir, 's-')));
  const engine = new Engine(store, { state() { states++; }, console() {}, log() {}, scan() {}, toast() {} }, { simStartMs: 0 });
  engine.handle({ t: 'room.create', name: 'Plateau' }, regie);
  engine.handle({ t: 'person.create', name: 'Réal' }, regie);

  expect(companionRequest(engine, new Request('http://x/api/health'), new URL('http://x/api/health'))).toBeNull();

  expect((await call(engine, 'POST', '/api/companion/mute/real/toggle').json()).muted).toBe(true);
  expect(states).toBeGreaterThan(0); // the interface is told
  expect(await call(engine, 'GET', '/api/companion/state').json()).toEqual({ Réal: { muted: true, deaf: false, broadcast: false, room: null } });
  await call(engine, 'POST', '/api/companion/mute/Réal/off');
  await call(engine, 'POST', '/api/companion/room/R%C3%A9al/plateau');
  expect((await call(engine, 'GET', '/api/companion/state').json()).Réal).toEqual({ muted: false, deaf: false, broadcast: false, room: 'Plateau' });
  await call(engine, 'POST', '/api/companion/room/Réal/none');
  expect((await call(engine, 'GET', '/api/companion/state').json()).Réal.room).toBeNull();

  expect(call(engine, 'POST', '/api/companion/mute/Personne/on').status).toBe(404);
  expect(call(engine, 'POST', '/api/companion/room/Réal/Inconnu').status).toBe(404);
  expect(call(engine, 'GET', '/api/companion/mute/Réal/on').status).toBe(405);

  // Deafen (Discord's rules): ear cut on the console, mic with it; given back as it was.
  await consoleReady(engine);
  engine.handle({ t: 'person.create', name: 'Son', mic: 'ch:7', ear: 'bus:7' }, regie);
  expect(call(engine, 'POST', '/api/companion/deaf/Réal/on').status).toBe(400); // no ear
  expect((await call(engine, 'POST', '/api/companion/deaf/son/toggle').json()).deaf).toBe(true);
  let son = (await call(engine, 'GET', '/api/companion/info').json()).persons.find((p: { name: string }) => p.name === 'Son');
  expect([son.deaf, son.muted, son.hasEar]).toEqual([true, true, true]);
  await call(engine, 'POST', '/api/companion/deaf/son/off');
  son = (await call(engine, 'GET', '/api/companion/info').json()).persons.find((p: { name: string }) => p.name === 'Son');
  expect([son.deaf, son.muted]).toEqual([false, false]);
  expect((await call(engine, 'POST', '/api/companion/broadcast/son/toggle').json()).broadcast).toBe(true);
  expect((await call(engine, 'GET', '/api/companion/state').json()).Son.broadcast).toBe(true);

  // A régie code is asked for.
  store.data.settings.pin = '1234';
  expect(call(engine, 'GET', '/api/companion/state').status).toBe(401);
  expect(call(engine, 'GET', '/api/companion/state?pin=1234').status).toBe(200);
  engine.shutdown();
});

/** Reads what a stream has received so far: the number of full states. */
function reader(res: Response) {
  const got = { states: 0, last: null as unknown };
  const r = res.body!.getReader();
  const dec = new TextDecoder();
  (async () => {
    for (;;) {
      const { value, done } = await r.read();
      if (done) return;
      for (const m of dec.decode(value).matchAll(/^data: (.*)$/gm)) {
        got.states++;
        got.last = JSON.parse(m[1]!);
      }
    }
  })().catch(() => {});
  return { got, close: () => r.cancel() };
}
const tick = () => new Promise((r) => setTimeout(r, 20));

test('Companion streams: a state only when it changed, and never skipped for a module that just came', async () => {
  const store = new Store(fs.mkdtempSync(path.join(dir, 's-')));
  const engine = new Engine(store, { state() {}, console() {}, log() {}, scan() {}, toast() {} });
  engine.handle({ t: 'person.create', name: 'Réal' }, regie);
  const muted = (g: { last: unknown }) => (g.last as { persons: { muted: boolean }[] }).persons[0]!.muted;

  const a = reader(call(engine, 'GET', '/api/companion/events'));
  await tick();
  expect(a.got.states).toBe(1); // the state, once, on connecting
  companionPush(engine);
  companionPush(engine);
  await tick();
  expect(a.got.states).toBe(1); // nothing changed: nothing sent

  // A mutes while B is away; B comes back; A unmutes: both must end up unmuted.
  a.close();
  await tick();
  engine.handle({ t: 'person.update', id: Object.keys(store.data.persons)[0]!, patch: { micMuted: true } }, regie);
  companionPush(engine); // nobody listening
  const b = reader(call(engine, 'GET', '/api/companion/events'));
  await tick();
  expect(muted(b.got)).toBe(true);
  engine.handle({ t: 'person.update', id: Object.keys(store.data.persons)[0]!, patch: { micMuted: false } }, regie);
  companionPush(engine);
  await tick();
  expect(b.got.states).toBe(2);
  expect(muted(b.got)).toBe(false);
  b.close();
  engine.shutdown();
});

test('a button made for someone deleted reaches them again once created under that name', async () => {
  const store = new Store(fs.mkdtempSync(path.join(dir, 's-')));
  const engine = new Engine(store, { state() {}, console() {}, log() {}, scan() {}, toast() {} });
  engine.handle({ t: 'person.create', name: 'Cadreur 1' }, regie);
  const oldId = Object.keys(store.data.persons)[0]!;
  engine.handle({ t: 'person.delete', id: oldId }, regie);
  expect(call(engine, 'POST', `/api/companion/mute/${oldId}/on`).status).toBe(404); // nobody yet
  expect((await call(engine, 'GET', '/api/companion/info').json()).formerNames).toEqual({ [oldId]: 'Cadreur 1' });

  engine.handle({ t: 'person.create', name: 'cadreur 1' }, regie); // same name, any case
  const newId = Object.keys(store.data.persons)[0]!;
  expect(newId).not.toBe(oldId);
  expect((await call(engine, 'POST', `/api/companion/mute/${oldId}/on`).json()).muted).toBe(true);
  expect(store.data.persons[newId]!.micMuted).toBe(true);
  // Kept through a restart (it is in the saved data).
  store.flush();
  expect(new Store(path.dirname(store.path)).data.formerNames).toEqual({ [oldId]: 'Cadreur 1' });
  engine.shutdown();
});

test('two people with the same name: by id each one alone, by name nobody is guessed', async () => {
  const store = new Store(fs.mkdtempSync(path.join(dir, 's-')));
  const engine = new Engine(store, { state() {}, console() {}, log() {}, scan() {}, toast() {} });
  engine.handle({ t: 'person.create', name: 'Cadreur 1' }, regie);
  const oldId = Object.keys(store.data.persons)[0]!;
  engine.handle({ t: 'person.delete', id: oldId }, regie);
  engine.handle({ t: 'person.create', name: 'Cadreur 1' }, regie);
  engine.handle({ t: 'person.create', name: 'Cadreur 1' }, regie);
  const [a, b] = Object.keys(store.data.persons);
  const muted = () => [store.data.persons[a!]!.micMuted, store.data.persons[b!]!.micMuted];

  // Each button aims at one id: one person only.
  await call(engine, 'POST', `/api/companion/mute/${a}/on`);
  expect(muted()).toEqual([true, false]);
  // The old id or the bare name could be either of them: refused, nobody touched.
  expect(call(engine, 'POST', `/api/companion/mute/${oldId}/off`).status).toBe(404);
  expect(call(engine, 'POST', '/api/companion/mute/Cadreur 1/off').status).toBe(404);
  expect(muted()).toEqual([true, false]);
  engine.shutdown();
});
