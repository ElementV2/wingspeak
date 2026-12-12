import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine } from '../src/server/engine.ts';
import { Store } from '../src/server/store.ts';
import { companionRequest } from '../src/server/companion.ts';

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
  const engine = new Engine(store, { state() { states++; }, console() {}, log() {}, scan() {}, toast() {} });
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
  await new Promise((r) => setTimeout(r, 700)); // simulator ready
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
