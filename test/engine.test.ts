import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine, PermissionError } from '../src/server/engine.ts';
import { Store } from '../src/server/store.ts';
import { SimDriver } from '../src/server/drivers/sim.ts';
import { compareVersions, plainNotes } from '../src/server/updater.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wingspeak-test-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const regie = { role: 'regie' as const, personId: null };

async function setup() {
  const store = new Store(fs.mkdtempSync(path.join(dir, 's-')));
  const engine = new Engine(store, {
    state() {}, console() {}, log() {}, scan() {}, toast() {},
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
  engine.handle({ t: 'person.move', id: c.id, roomId: plateau!.id }, regie);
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

test('my volume for someone in another group is set on the console ahead, send off, and journaled', async () => {
  const store = new Store(fs.mkdtempSync(path.join(dir, 's-')));
  const lines: string[] = [];
  const engine = new Engine(store, {
    state() {}, console() {}, log(l) { lines.push(...l.map((x) => x.text)); }, scan() {}, toast() {},
  });
  await wait(700);
  const sim = engine.driver as SimDriver;
  engine.handle({ t: 'room.create', name: 'Plateau' }, regie);
  engine.handle({ t: 'room.create', name: 'Technique' }, regie);
  const [plateau, tech] = store.data.rooms;
  engine.handle({ t: 'person.create', name: 'Réal', mic: 'ch:1', ear: 'bus:1', roomId: plateau!.id }, regie);
  engine.handle({ t: 'person.create', name: 'Lumière', mic: 'ch:8', ear: 'bus:8', roomId: tech!.id }, regie);
  const real = Object.values(store.data.persons).find((p) => p.name === 'Réal')!;
  const lum = Object.values(store.data.persons).find((p) => p.name === 'Lumière')!;
  await wait(200);
  lines.length = 0;
  engine.handle({ t: 'listen.set', listener: real.id, speaker: lum.id, db: -6 }, { role: 'participant', personId: real.id });
  await wait(200);
  const send = sim.getSend(sim.source('ch:8')!, sim.mix('bus:1')!);
  expect(send.on).toBe(false);
  expect(send.db).toBeCloseTo(-6, 1);
  expect(lines.some((l) => l.includes('Bus 1') && l.includes('-6.0 dB'))).toBe(true);
  // Once together, it is heard at that level.
  engine.handle({ t: 'person.move', id: lum.id, roomId: plateau!.id }, regie);
  await wait(20);
  expect(sim.getSend(sim.source('ch:8')!, sim.mix('bus:1')!)).toEqual({ on: true, db: -6 });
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
  engine.handle({ t: 'person.move', id: me!.id, roomId: store.data.rooms[0]!.id }, actor);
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

test('deafen rules (Discord): one set of rules for the person, the régie and any device', async () => {
  const { engine, store, sim } = await setup();
  engine.handle({ t: 'room.create', name: 'Plateau' }, regie);
  const room = store.data.rooms[0]!;
  engine.handle({ t: 'person.create', name: 'A', mic: 'ch:1', ear: 'bus:1', roomId: room.id }, regie);
  engine.handle({ t: 'person.create', name: 'B', mic: 'ch:2', ear: 'bus:2', roomId: room.id }, regie);
  engine.handle({ t: 'person.create', name: 'Sans micro', ear: 'bus:5', roomId: room.id }, regie);
  const [a, b, nomic] = Object.values(store.data.persons);
  const asA = { role: 'participant' as const, personId: a!.id };
  const asB = { role: 'participant' as const, personId: b!.id };
  const mic = () => store.data.persons[a!.id]!.micMuted;
  const ear = () => sim.mix('bus:1')!.muted;
  const state = () => `${mic() ? 'micro coupé' : 'micro ouvert'}, ${ear() ? 'écoute coupée' : 'écoute ouverte'}`;
  const deafen = (muted: boolean, who = asA as typeof asA | typeof regie) => engine.handle({ t: 'mix.mute', id: 'bus:1', muted }, who);
  const setMic = (muted: boolean, who = asA as typeof asA | typeof regie) => engine.handle({ t: 'person.update', id: a!.id, patch: { micMuted: muted } }, who);
  const send = (src: string, mix: string) => sim.getSend(sim.source(src)!, sim.mix(mix)!).on;

  // 1. cutting the ear cuts the mic; giving it back gives both back
  deafen(true);
  expect(state()).toBe('micro coupé, écoute coupée');
  await wait(20);
  expect(send('ch:1', 'bus:2')).toBe(false); // nobody hears A any more
  deafen(false);
  expect(state()).toBe('micro ouvert, écoute ouverte');
  await wait(20);
  expect(send('ch:1', 'bus:2')).toBe(true);

  // 2. a mic muted before stays muted after
  setMic(true);
  deafen(true);
  deafen(false);
  expect(state()).toBe('micro coupé, écoute ouverte');
  setMic(false);

  // 3. opening the mic while deafened gives the ear back (the bug: from the régie menu)
  deafen(true);
  setMic(false, regie);
  expect(state()).toBe('micro ouvert, écoute ouverte');

  // 4. same from the person themself
  deafen(true);
  setMic(false);
  expect(state()).toBe('micro ouvert, écoute ouverte');

  // 5. cut by the régie, given back by the person (and the other way round): same rules
  deafen(true, regie);
  deafen(false);
  expect(state()).toBe('micro ouvert, écoute ouverte');
  deafen(true);
  deafen(false, regie);
  expect(state()).toBe('micro ouvert, écoute ouverte');

  // 6. cutting twice does not forget how the mic was
  deafen(true);
  deafen(true);
  deafen(false);
  expect(state()).toBe('micro ouvert, écoute ouverte');

  // 7. muting the mic again while deafened changes nothing; giving the ear back restores it
  deafen(true);
  setMic(true);
  deafen(false);
  expect(state()).toBe('micro ouvert, écoute ouverte');

  // 8. someone without a mic: only the ear
  engine.handle({ t: 'mix.mute', id: 'bus:5', muted: true }, regie);
  expect(sim.mix('bus:5')!.muted).toBe(true);
  expect(store.data.persons[nomic!.id]!.micMuted).toBe(false);
  engine.handle({ t: 'mix.mute', id: 'bus:5', muted: false }, regie);
  expect(sim.mix('bus:5')!.muted).toBe(false);

  // 9. a participant cannot cut someone else, nor unmute them
  expect(() => engine.handle({ t: 'mix.mute', id: 'bus:1', muted: true }, asB)).toThrow(PermissionError);
  expect(() => engine.handle({ t: 'person.update', id: a!.id, patch: { micMuted: true } }, asB)).toThrow(PermissionError);

  // 10. a mix nobody owns is a plain mute
  engine.handle({ t: 'mix.mute', id: 'bus:9', muted: true }, regie);
  expect(sim.mix('bus:9')!.muted).toBe(true);
  expect(Object.values(store.data.persons).every((p) => p.micBeforeDeaf === undefined)).toBe(true);
  engine.shutdown();
});

test('"Parle à tous": every ear in every group, except where cut', async () => {
  const { engine, sim, store } = await setup();
  const on = (mic: string, ear: string) => sim.getSend(sim.source(mic)!, sim.mix(ear)!).on;
  const muted = (ear: string) => sim.mix(ear)!.muted;
  engine.handle({ t: 'room.create', name: 'Régie' }, regie);
  engine.handle({ t: 'room.create', name: 'Plateau' }, regie);
  const [salle, plateau] = store.data.rooms;
  const make = (name: string, mic: string | null, ear: string | null, roomId: string | null) => {
    engine.handle({ t: 'person.create', name, mic, ear, roomId }, regie);
    return Object.values(store.data.persons).find((p) => p.name === name)!;
  };
  const real = make('Réal', 'ch:1', 'bus:1', salle!.id);
  const cam1 = make('Cam 1', 'ch:2', 'bus:2', plateau!.id);
  const cam2 = make('Cam 2', 'ch:3', 'bus:3', plateau!.id);
  const seul = make('Seul', 'ch:4', 'bus:4', null); // in no group
  const prod = make('Prod', 'ch:5', 'bus:5', salle!.id);
  engine.handle({ t: 'person.update', id: real.id, patch: { broadcast: true } }, regie);
  await wait(20);

  // Heard in every group; not by the person in no group ("Hors groupe" hears nothing).
  for (const ear of ['bus:2', 'bus:3', 'bus:5']) expect(on('ch:1', ear)).toBe(true);
  expect(on('ch:1', 'bus:4')).toBe(false);
  // Talking to all does not mean hearing all: the réal hears their own group only.
  expect(on('ch:5', 'bus:1')).toBe(true);
  expect(on('ch:2', 'bus:1')).toBe(false);
  expect(on('ch:4', 'bus:1')).toBe(false);
  // The others still only hear their own group.
  expect(on('ch:2', 'bus:3')).toBe(true);
  expect(on('ch:2', 'bus:5')).toBe(false);

  // Cam 1 cuts their headphones: their bus is muted, they hear nobody, the réal included.
  const asCam1 = { role: 'participant' as const, personId: cam1.id };
  engine.handle({ t: 'mix.mute', id: 'bus:2', muted: true }, asCam1);
  await wait(20);
  expect(muted('bus:2')).toBe(true);
  expect(store.data.persons[cam1.id]!.micMuted).toBe(true); // and their mic, as on Discord
  expect(on('ch:2', 'bus:3')).toBe(false);
  expect(muted('bus:3')).toBe(false); // nobody else is affected
  expect(on('ch:1', 'bus:3')).toBe(true);
  engine.handle({ t: 'mix.mute', id: 'bus:2', muted: false }, asCam1);
  await wait(20);
  expect(muted('bus:2')).toBe(false);
  expect(on('ch:1', 'bus:2')).toBe(true);

  // Cam 2 mutes the réal for themselves only.
  engine.handle({ t: 'listen.set', listener: cam2.id, speaker: real.id, db: -144 }, { role: 'participant', personId: cam2.id });
  await wait(20);
  expect(on('ch:1', 'bus:3')).toBe(false);
  expect(on('ch:1', 'bus:2')).toBe(true);
  engine.handle({ t: 'listen.set', listener: cam2.id, speaker: real.id, db: null }, { role: 'participant', personId: cam2.id });
  await wait(20);
  expect(on('ch:1', 'bus:3')).toBe(true);

  // The réal cuts their mic, then their headphones: silent everywhere.
  engine.handle({ t: 'person.update', id: real.id, patch: { micMuted: true } }, regie);
  await wait(20);
  for (const ear of ['bus:2', 'bus:3', 'bus:4', 'bus:5']) expect(on('ch:1', ear)).toBe(false);
  engine.handle({ t: 'person.update', id: real.id, patch: { micMuted: false } }, regie);
  engine.handle({ t: 'mix.mute', id: 'bus:1', muted: true }, regie);
  await wait(20);
  for (const ear of ['bus:2', 'bus:3', 'bus:4', 'bus:5']) expect(on('ch:1', ear)).toBe(false);
  engine.handle({ t: 'mix.mute', id: 'bus:1', muted: false }, regie);
  await wait(20);
  for (const ear of ['bus:2', 'bus:3', 'bus:5']) expect(on('ch:1', ear)).toBe(true);

  // Leaving a group changes nothing for a broadcaster; turning it off brings back the group rule.
  engine.handle({ t: 'person.move', id: real.id, roomId: null }, regie);
  await wait(20);
  expect(on('ch:1', 'bus:2')).toBe(true);
  expect(on('ch:4', 'bus:1')).toBe(false); // "Hors groupe" is not a group: its people do not hear each other
  expect(on('ch:5', 'bus:1')).toBe(false); // nor their former group

  // Back in the group and no longer talking to all: the group rule only.
  engine.handle({ t: 'person.move', id: real.id, roomId: salle!.id }, regie);
  engine.handle({ t: 'person.update', id: real.id, patch: { broadcast: false } }, regie);
  await wait(20);
  expect(on('ch:1', 'bus:5')).toBe(true);
  for (const ear of ['bus:2', 'bus:3', 'bus:4']) expect(on('ch:1', ear)).toBe(false);

  // Only the régie decides who talks to all.
  expect(() => engine.handle({ t: 'person.update', id: seul.id, patch: { broadcast: true } }, { role: 'participant', personId: seul.id }))
    .toThrow(PermissionError);
  void prod;
  engine.shutdown();
});

test('opening the mic while deaf opens it, even if it was muted before the deafen', async () => {
  const { engine, sim, store } = await setup();
  engine.handle({ t: 'person.create', name: 'A', mic: 'ch:1', ear: 'bus:1' }, regie);
  const a = Object.values(store.data.persons)[0]!;
  engine.handle({ t: 'person.update', id: a.id, patch: { micMuted: true } }, regie);
  engine.handle({ t: 'mix.mute', id: 'bus:1', muted: true }, regie); // deafen: mic was already muted
  engine.handle({ t: 'person.update', id: a.id, patch: { micMuted: false } }, regie);
  expect(sim.mix('bus:1')!.muted).toBe(false);
  expect(store.data.persons[a.id]!.micMuted).toBe(false);
  engine.shutdown();
});

test('bad requests change nothing', async () => {
  const { engine, store } = await setup();
  const before = Object.keys(store.data.persons).length;
  // A group deleted in the meantime: no half-created person left behind.
  expect(() => engine.handle({ t: 'person.create', name: 'X', mic: 'ch:3', roomId: 'nope' }, regie)).toThrow();
  expect(Object.keys(store.data.persons).length).toBe(before);
  // A mic that is not on the console, a bus as a mic.
  expect(() => engine.handle({ t: 'person.create', name: 'Y', mic: 'ch:999' }, regie)).toThrow();
  expect(() => engine.handle({ t: 'person.create', name: 'Z', mic: 'bus:1' }, regie)).toThrow();
  // Settings of the wrong type or unknown are dropped, the rest applies.
  engine.handle({ t: 'settings.update', patch: { ip: null, consoleKind: 'nope', junk: 1, enforce: false } as never }, regie);
  expect(store.data.settings.ip).toBe('');
  expect(store.data.settings.consoleKind).toBe('sim');
  expect('junk' in store.data.settings).toBe(false);
  expect(store.data.settings.enforce).toBe(false);
  // A patch cannot rename the id, nor smuggle a field.
  engine.handle({ t: 'person.create', name: 'P', mic: 'ch:4' }, regie);
  const p = Object.values(store.data.persons).find((x) => x.name === 'P')!;
  engine.handle({ t: 'person.update', id: p.id, patch: { micMuted: 'oui', color: 3 } as never }, regie);
  expect(store.data.persons[p.id]!.micMuted).toBe(false);
  expect(store.data.persons[p.id]!.color).toBe(3);
  expect(() => engine.handle({ t: 'person.update', id: p.id, patch: { id: 'x' } as never }, regie)).toThrow();
  engine.shutdown();
});

test('pre-fader asks first when an X32 pair would change a bus nobody uses', async () => {
  const { engine, store } = await setup();
  engine.handle({ t: 'settings.update', patch: { simModel: 'x32' } }, regie);
  await wait(700);
  engine.handle({ t: 'person.create', name: 'A', mic: 'ch:1', ear: 'bus:3' }, regie);
  // Bus 4 shares bus 3's tap and is nobody's ear: asked, nothing written yet.
  const ask = engine.handle({ t: 'console.prepare' }, regie);
  expect(ask?.prepareConfirm?.neighbours).toEqual(['Bus 4 (Ear Cadreur 3)']);
  // Once bus 4 is someone's ear too, nothing to ask.
  engine.handle({ t: 'person.create', name: 'B', mic: 'ch:2', ear: 'bus:4' }, regie);
  expect(engine.handle({ t: 'console.prepare' }, regie)).toBeUndefined();
  // Confirmed: applied even with a neighbour.
  const c = Object.values(store.data.persons).find((p) => p.name === 'B')!;
  engine.handle({ t: 'person.update', id: c.id, patch: { ear: null } }, regie);
  expect(engine.handle({ t: 'console.prepare', confirm: true }, regie)).toBeUndefined();
  // On a WING there is no shared tap: never asked.
  engine.handle({ t: 'settings.update', patch: { simModel: 'wing' } }, regie);
  await wait(700);
  expect(engine.handle({ t: 'console.prepare' }, regie)).toBeUndefined();
  engine.shutdown();
});

test.if(process.platform === 'win32')('the installer is started even while the antivirus still holds it a moment', async () => {
  const { launchInstaller } = await import('../src/server/updater.ts');
  const exe = path.join(dir, 'Setup-test.exe');
  fs.copyFileSync(path.join(process.env.SystemRoot ?? 'C:\Windows', 'System32', 'whoami.exe'), exe);
  // Held open for writing, as a scanner does right after the download.
  const fd = fs.openSync(exe, 'r+');
  setTimeout(() => fs.closeSync(fd), 1200);
  const t0 = Date.now();
  await launchInstaller(exe, [], 20, 200);
  const waited = Date.now() - t0;
  expect(waited).toBeGreaterThan(900); // it really was locked, and waited for it
  expect(waited).toBeLessThan(6000);
  // A file that is not there is an error at once, not 20 tries.
  const t1 = Date.now();
  await expect(launchInstaller(path.join(dir, 'missing.exe'), [], 20, 200)).rejects.toThrow();
  expect(Date.now() - t1).toBeLessThan(1000);
  await wait(500); // whoami has finished: the folder can go
}, 15000);

test.if(process.platform === 'win32')('a downloaded update gets launched (no EBUSY left from the download itself)', async () => {
  const { Updater } = await import('../src/server/updater.ts');
  const bytes = fs.readFileSync(path.join(process.env.SystemRoot ?? 'C:\Windows', 'System32', 'whoami.exe'));
  const sha = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  const server = Bun.serve({ port: 0, fetch: () => new Response(bytes) });
  let started = 0;
  const u = new Updater('0.0.1', null, () => {}, () => { started = Date.now(); });
  // As after a check that found a newer release (installed copy, asset known).
  Object.assign(u, { asset: { url: `http://127.0.0.1:${server.port}/Setup.exe`, size: bytes.length, sha256: sha } });
  u.info = { ...u.info, stage: 'available', latest: '9.9.9', canInstall: true };
  const t0 = Date.now();
  await u.install();
  server.stop(true);
  expect(u.info.error).toBeNull();
  expect(started).toBeGreaterThan(0);
  // Bun's own file writer left it unrunnable right after (EBUSY, every time);
  // now it starts at once, or after a retry or two when the antivirus scans it under load.
  expect(started - t0).toBeLessThan(3000);
  await wait(500);
}, 15000);
