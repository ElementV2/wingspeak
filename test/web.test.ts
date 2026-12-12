import { describe, expect, test } from 'bun:test';
import { fold, isIPv4, matches, plural } from '../src/shared/text.ts';
import type { Person, Strip } from '../src/shared/types.ts';
import { byName, consoleModel, consoleStatus, fmtDb, initials } from '../src/web/src/format.ts';
import { buildStripIndex, personOptions, routeLabel, routeSummary, routeText, stripOptions } from '../src/web/src/strips.ts';

// What the interface shows, without a browser: the pure functions behind every screen.

const strip = (id: string, label: string, name = ''): Strip => ({
  id, kind: id.startsWith('ch') ? 'ch' : 'bus', index: Number(id.split(':')[1]), members: [Number(id.split(':')[1])],
  label, name, color: null, stereo: false, muted: false, faderDb: 0,
});
const person = (id: string, name: string, mic: string | null = null, ear: string | null = null): Person => ({
  id, name, color: 0, mic, ear, micMuted: false, hearSelf: false, broadcast: false, micDb: 0,
});

describe('text helpers', () => {
  test('plural', () => {
    expect(plural(0, 'envoi')).toBe('0 envoi');
    expect(plural(1, 'envoi')).toBe('1 envoi');
    expect(plural(2, 'groupe')).toBe('2 groupes');
  });

  test('fold ignores accents, case and spaces around', () => {
    expect(fold('  Réal ')).toBe('real');
    expect(fold('ÉCOUTE Cadreur')).toBe('ecoute cadreur');
    expect(fold('Ça')).toBe('ca');
  });

  test('matches: empty query matches all, any of the texts may match', () => {
    expect(matches('', 'x')).toBe(true);
    expect(matches('   ', 'x')).toBe(true);
    expect(matches('real', 'Ear Réal')).toBe(true);
    expect(matches('BUS 3', 'Ear', 'Bus 3')).toBe(true);
    expect(matches('zzz', 'Ear', 'Bus 3')).toBe(false);
  });

  test('isIPv4', () => {
    for (const ok of ['192.168.1.50', '0.0.0.0', '255.255.255.255', ' 10.0.0.1 ']) expect(isIPv4(ok)).toBe(true);
    for (const bad of ['', '192.168.1', '192.168.1.5O', '256.1.1.1', '1.2.3.4.5', '01.2.3.4', '1..3.4', 'wing.local', '-1.2.3.4']) {
      expect(isIPv4(bad)).toBe(false);
    }
  });
});

describe('formatting', () => {
  test('fmtDb', () => {
    expect(fmtDb(null)).toBe('—');
    expect(fmtDb(undefined)).toBe('—');
    expect(fmtDb(Number.NaN)).toBe('—');
    expect(fmtDb(-144)).toBe('−∞ dB');
    expect(fmtDb(-90)).toBe('−∞ dB');
    expect(fmtDb(0)).toBe('0,0 dB');
    expect(fmtDb(0.04)).toBe('0,0 dB');
    expect(fmtDb(-0.04)).toBe('0,0 dB');
    expect(fmtDb(3)).toBe('+3,0 dB');
    expect(fmtDb(-12.5)).toBe('−12,5 dB');
    expect(fmtDb(10)).toBe('+10,0 dB');
  });

  test('initials', () => {
    expect(initials('')).toBe('?');
    expect(initials('   ')).toBe('?');
    expect(initials('Réal')).toBe('RÉ');
    expect(initials('jean paul martin')).toBe('JM');
    expect(initials('Cadreur 2')).toBe('C2');
    // An emoji is one character, never half of one.
    expect(initials('🎤 Voix')).toBe('🎤V');
    expect(initials('🎤')).toBe('🎤');
  });

  test('names sort as one reads them', () => {
    const names = ['Cadreur 10', 'cadreur 2', 'Éric', 'Anne'];
    expect(names.sort(byName.compare)).toEqual(['Anne', 'cadreur 2', 'Cadreur 10', 'Éric']);
  });

  test('console model and status', () => {
    expect(consoleModel({ model: '', kind: 'wing' })).toBe('WING');
    expect(consoleModel({ model: '', kind: 'x32' })).toBe('X32 / M32');
    expect(consoleModel({ model: '', kind: 'xair' })).toBe('XR / MR');
    expect(consoleModel({ model: '', kind: 'sim' })).toBe('Simulateur');
    expect(consoleModel({ model: 'WING Compact', kind: 'wing' })).toBe('WING Compact');
    expect(consoleStatus({ status: 'online', ready: true, error: null })).toEqual({ dot: 'green', text: 'En ligne' });
    expect(consoleStatus({ status: 'online', ready: false, error: null }).text).toBe('Lecture de la console…');
    expect(consoleStatus({ status: 'connecting', ready: false, error: null }).dot).toContain('yellow');
    expect(consoleStatus({ status: 'lost', ready: true, error: null }).dot).toContain('red');
    expect(consoleStatus({ status: 'off', ready: false, error: 'Adresse IP manquante' }).text).toBe('Adresse IP manquante');
    expect(consoleStatus({ status: 'off', ready: false, error: null }).text).toBe('Non connectée');
  });
});

describe('strips as the interface reads them', () => {
  const sources = [strip('ch:1', 'Ch 1', 'Réal'), strip('ch:2', 'Ch 2'), strip('ch:3', 'Ch 3', 'Invité')];
  const mixes = [strip('bus:1', 'Bus 1', 'Ear Réal'), strip('bus:2', 'Bus 2')];
  const persons = {
    a: person('a', 'Réal', 'ch:1', 'bus:1'),
    b: person('b', 'Anne', 'ch:2', null),
  };
  const index = buildStripIndex(sources, mixes, persons);

  test('index by id, with the owner of each strip', () => {
    expect(index.sources.get('ch:2')?.label).toBe('Ch 2');
    expect(index.mixes.get('bus:1')?.name).toBe('Ear Réal');
    expect(index.owner.get('ch:1')?.id).toBe('a');
    expect(index.owner.get('bus:1')?.id).toBe('a');
    expect(index.owner.has('ch:3')).toBe(false);
  });

  test('options: the empty choice first, then who has each strip or its console name', () => {
    const opts = stripOptions({ kind: 'mic', index, self: 'b', none: 'Aucun', lockTaken: true });
    expect(opts[0]).toEqual({ value: '', label: 'Aucun' });
    expect(opts.map((o) => o.value)).toEqual(['', 'ch:1', 'ch:2', 'ch:3']);
    // Someone else's strip: their name, and locked when taking is not allowed.
    expect(opts[1]).toMatchObject({ label: 'Ch 1', detail: 'Réal', disabled: true });
    // My own strip: never locked, and no name of mine next to it.
    expect(opts[2]).toMatchObject({ label: 'Ch 2', detail: undefined, disabled: false });
    // A free strip: its console name.
    expect(opts[3]).toMatchObject({ detail: 'Invité', disabled: false });
    // The régie may take a strip from someone.
    expect(stripOptions({ kind: 'mic', index, none: '', lockTaken: false })[1]!.disabled).toBe(false);
  });

  test('route labels', () => {
    expect(routeLabel('mic', null, undefined)).toBe('Aucun micro');
    expect(routeLabel('ear', null, undefined)).toBe('Aucune écoute');
    expect(routeLabel('mic', 'ch:1', index.sources.get('ch:1'))).toBe('Ch 1');
    expect(routeLabel('ear', 'bus:9', undefined)).toBe('bus:9 introuvable');
    expect(routeText('mic', 'ch:1', index.sources.get('ch:1'))).toBe('Micro : Ch 1');
    expect(routeText('ear', null, undefined)).toBe('Aucune écoute');
    expect(routeSummary(persons.b, index)).toBe('Ch 2 · Aucune écoute');
  });

  test('"who am I" lists everyone by name, with their strips', () => {
    expect(personOptions(persons, index)).toEqual([
      { value: 'b', label: 'Anne', detail: 'Ch 2 · Aucune écoute' },
      { value: 'a', label: 'Réal', detail: 'Ch 1 · Bus 1' },
    ]);
  });
});
