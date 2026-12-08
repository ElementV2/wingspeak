import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine, PermissionError } from '../src/server/engine.ts';
import { Store } from '../src/server/store.ts';
import { SimDriver } from '../src/server/drivers/sim.ts';
import { compareVersions, plainNotes } from '../src/server/updater.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wingspeak-test-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const regie = { role: 'regie' as const, personId: null };

async function setup() {
  const store = new Store(fs.mkdtempSync(path.join(dir, 's-')));
  const engine = new Engine(store, {
    state() {}, console() {}, log() {}, scan() {}, toast() {}, quit() {},
  });
  await wait(700); // simulator online and ready
  return { store, engine, sim: engine.driver as SimDriver };
}

test('rooms drive the sends, desk changes are put back', async () => {
  const { engine, sim, store } = await setup();
  const on = (mic: string, ear: string) => sim.getSend(sim.source(mic)!, sim.mix(ear)!).on;

  engine.handle({ t: 'room.create', name: 'Plateau' }, regie);
  engine.handle({ t: 'room.create', name: 'Régie' }, regie);
  const [plateau, reg] = store.data.rooms;
  engine.handle({ t: 'person.create', name: 'A', mic: 'ch:1', ear: 'bus:1', roomId: plateau!.id }, regie);
  engine.handle({ t: 'person.create', name: 'B', mic: 'ch:2', ear: 'bus:2', roomId: plateau!.id }, regie);
  engine.handle({ t: 'person.create', name: 'C', mic: 'ch:3', ear: 'bus:3', roomId: reg!.id }, regie);
  await wait(20);
  expect(on('ch:1', 'bus:2')).toBe(true);
  expect(on('ch:2', 'bus:1')).toBe(true);
  expect(on('ch:1', 'bus:3')).toBe(false);
  expect(on('ch:1', 'bus:1')).toBe(true); // hear self is on by default

  // C joins the plateau
  const c = Object.values(store.data.persons).find((p) => p.name === 'C')!;
  engine.handle({ t: 'person.move', id: c.id, roomId: plateau!.id, index: 0 }, regie);
  await wait(20);
  expect(on('ch:3', 'bus:1')).toBe(true);
  expect(on('ch:1', 'bus:3')).toBe(true);

  // Someone switches a managed send off on the desk: it comes back.
  sim.deskChange('ch:1', 'bus:2', false);
  await wait(300);
  expect(on('ch:1', 'bus:2')).toBe(true);

  // Unassigning B's ear switches what fed it off.
  const b = Object.values(store.data.persons).find((p) => p.name === 'B')!;
  engine.handle({ t: 'person.update', id: b.id, patch: { ear: null } }, regie);
  await wait(20);
  expect(on('ch:1', 'bus:2')).toBe(false);

  // A strip belongs to one person: giving ch:1 to C takes it from A.
  engine.handle({ t: 'person.update', id: c.id, patch: { mic: 'ch:1' } }, regie);
  const a = Object.values(store.data.persons).find((p) => p.name === 'A')!;
  expect(store.data.persons[a.id]!.mic).toBeNull();
  engine.shutdown();
});

test('participants only change themselves', async () => {
  const { engine, store } = await setup();
  engine.handle({ t: 'room.create' }, regie);
  engine.handle({ t: 'person.create', name: 'Moi', mic: 'ch:1', ear: 'bus:1' }, regie);
  engine.handle({ t: 'person.create', name: 'Autre', mic: 'ch:2', ear: 'bus:2' }, regie);
  const [me, other] = Object.values(store.data.persons);
  const actor = { role: 'participant' as const, personId: me!.id };
  engine.handle({ t: 'person.update', id: me!.id, patch: { micMuted: true } }, actor);
  expect(store.data.persons[me!.id]!.micMuted).toBe(true);
  engine.handle({ t: 'person.move', id: me!.id, roomId: store.data.rooms[0]!.id, index: 0 }, actor);
  expect(store.data.rooms[0]!.members).toContain(me!.id);
  expect(() => engine.handle({ t: 'person.update', id: other!.id, patch: { micMuted: true } }, actor)).toThrow(PermissionError);
  // Their own strips: a free one is fine, someone else's is not.
  engine.handle({ t: 'person.update', id: me!.id, patch: { mic: 'ch:5' } }, actor);
  expect(store.data.persons[me!.id]!.mic).toBe('ch:5');
  expect(() => engine.handle({ t: 'person.update', id: me!.id, patch: { ear: 'bus:2' } }, actor)).toThrow(PermissionError);
  expect(() => engine.handle({ t: 'person.update', id: me!.id, patch: { broadcast: true } }, actor)).toThrow(PermissionError);
  // Their level in the others' ears is set by the régie only; their own mix is theirs.
  expect(() => engine.handle({ t: 'person.update', id: me!.id, patch: { micDb: 6 } }, actor)).toThrow(PermissionError);
  engine.handle({ t: 'listen.set', listener: me!.id, speaker: other!.id, db: -9 }, actor);
  expect(store.data.persons[me!.id]!.listen).toEqual({ [other!.id]: -9 });
  expect(() => engine.handle({ t: 'listen.set', listener: other!.id, speaker: me!.id, db: -9 }, actor)).toThrow(PermissionError);
  // Like Discord: they open a group and are in it; deleting groups stays with the régie.
  engine.handle({ t: 'room.create', name: 'Caméras', join: true }, actor);
  const cams = store.data.rooms.find((r) => r.name === 'Caméras')!;
  expect(cams.members).toEqual([me!.id]);
  engine.handle({ t: 'room.update', id: cams.id, patch: { name: 'Cadreurs' } }, actor);
  expect(cams.name).toBe('Cadreurs');
  expect(() => engine.handle({ t: 'room.delete', id: cams.id }, actor)).toThrow(PermissionError);
  expect(() => engine.handle({ t: 'mix.fader', id: 'bus:2', db: 0 }, actor)).toThrow(PermissionError);
  engine.handle({ t: 'mix.fader', id: 'bus:1', db: -6 }, actor);
  expect(engine.driver.mix('bus:1')!.faderDb).toBe(-6);
  engine.shutdown();
});

test('anyone can set themselves up with a free mic and ear', async () => {
  const { engine, store } = await setup();
  engine.handle({ t: 'person.create', name: 'Cadreur 1', mic: 'ch:1', ear: 'bus:1' }, regie);
  const guest = { role: 'participant' as const, personId: null };
  expect(() => engine.handle({ t: 'person.create', name: 'Intrus', mic: 'ch:1', ear: 'bus:9', self: true }, guest)).toThrow(PermissionError);
  expect(() => engine.handle({ t: 'person.create', name: 'Sans self', mic: 'ch:2' }, guest)).toThrow(PermissionError);
  const r = engine.handle({ t: 'person.create', name: 'Cadreur 2', mic: 'ch:2', ear: 'bus:2', self: true }, guest);
  expect(r && r.createdId).toBeTruthy();
  const me = store.data.persons[(r as { createdId: string }).createdId]!;
  expect([me.name, me.mic, me.ear]).toEqual(['Cadreur 2', 'ch:2', 'bus:2']);
  expect(store.data.lobby).toContain(me.id);
  engine.shutdown();
});

test('presets save and restore the layout', async () => {
  const { engine, store } = await setup();
  engine.handle({ t: 'room.create', name: 'Un' }, regie);
  engine.handle({ t: 'preset.save', name: 'Show' }, regie);
  engine.handle({ t: 'room.delete', id: store.data.rooms[0]!.id }, regie);
  expect(store.data.rooms.length).toBe(0);
  engine.handle({ t: 'preset.load', id: store.data.presets[0]!.id }, regie);
  expect(store.data.rooms.map((r) => r.name)).toEqual(['Un']);
  engine.shutdown();
});

test('version comparison and release notes', () => {
  expect(compareVersions('0.2.0', '0.1.9')).toBeGreaterThan(0);
  expect(compareVersions('v1.0.0', '1.0.0')).toBe(0);
  expect(compareVersions('1.0.10', '1.0.9')).toBeGreaterThan(0);
  expect(compareVersions('0.1.0', '0.1.1')).toBeLessThan(0);
  expect(plainNotes('## Nouveau\n- **Gras** et [lien](http://x)\n\n\n* `code`')).toBe('Nouveau\n• Gras et lien\n\n• code');
});
