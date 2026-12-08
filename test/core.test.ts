import { describe, expect, test } from 'bun:test';
import { decode, encode, f, i, s } from '../src/server/osc.ts';
import { dbToX32, x32ToDb } from '../src/server/drivers/x32law.ts';
import { parseDb, parseNodeDump } from '../src/server/drivers/wingnode.ts';
import { computeRouting } from '../src/server/routing.ts';
import type { Person, Room } from '../src/shared/types.ts';

const hex = (u: Uint8Array) => Buffer.from(u).toString('hex');

describe('OSC', () => {
  test('encodes like the WING documentation', () => {
    // "/?" with no type tag is 2f3f0000 in the doc; with an empty tag string it is "/?~~,~~~".
    expect(hex(encode('/?'))).toBe('2f3f00002c000000');
    expect(hex(encode('/ch/2/fdr', [f(-3)]))).toBe('2f63682f322f666472000000' + '2c660000' + 'c0400000');
  });

  test('round trips i f s', () => {
    const m = decode(encode('/ch/01/mix/05/on', [i(1), f(0.75), s('Réal')]))!;
    expect(m.address).toBe('/ch/01/mix/05/on');
    expect(m.args[2]).toEqual({ type: 's', value: 'Réal' });
    expect(m.args[0]).toEqual({ type: 'i', value: 1 });
    expect(m.args[1]).toEqual({ type: 'f', value: 0.75 });
  });

  test('decodes a WING ,sff reply from the documentation', () => {
    const raw = Buffer.from('2f63682f312f6664720000002c736666000000002d6f6f0000000000c3100000', 'hex');
    const m = decode(new Uint8Array(raw))!;
    expect(m.address).toBe('/ch/1/fdr');
    expect(m.args[0]).toEqual({ type: 's', value: '-oo' });
    expect(m.args[2]).toEqual({ type: 'f', value: -144 });
  });

  test('rejects garbage', () => {
    expect(decode(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });
});

describe('X32 level law', () => {
  test('known points', () => {
    expect(x32ToDb(0.75)).toBeCloseTo(0);
    expect(x32ToDb(1)).toBeCloseTo(10);
    expect(x32ToDb(0.5)).toBeCloseTo(-10);
    expect(x32ToDb(0.25)).toBeCloseTo(-30);
    expect(x32ToDb(0)).toBe(-144);
  });
  test('round trip within a step', () => {
    for (const db of [-80, -60, -45, -30, -12, -6, 0, 3, 10]) expect(x32ToDb(dbToX32(db))).toBeCloseTo(db, 0);
    expect(dbToX32(-200)).toBe(0);
  });
});

describe('WING node dump', () => {
  test('send node', () => {
    const dump = "1.on=0,lvl=-oo,pon=0,mode=PRE,plink=0,pan=0,.2.on=1,lvl=-3.5,pon=0,mode=PRE,.MX1.on=1,lvl=0.0,pan=0";
    const out = parseNodeDump(dump);
    expect(out).toContainEqual([['1', 'on'], '0']);
    expect(out).toContainEqual([['2', 'on'], '1']);
    expect(out).toContainEqual([['2', 'lvl'], '-3.5']);
    expect(out).toContainEqual([['MX1', 'lvl'], '0.0']);
    expect(parseDb('-oo')).toBe(-144);
  });
  test('channel node with climbs and quotes', () => {
    const dump = "in.set.srcauto=0,altsrc=0,.conn.grp=LCL,in=1,..flt.lc=0,.name='a,b',mute=1,ratio='1:3'";
    const out = parseNodeDump(dump);
    expect(out).toContainEqual([['in', 'set', 'srcauto'], '0']);
    expect(out).toContainEqual([['in', 'conn', 'in'], '1']);
    expect(out).toContainEqual([['flt', 'lc'], '0']);
    expect(out).toContainEqual([['name'], 'a,b']);
    expect(out).toContainEqual([['mute'], '1']);
  });
});

describe('routing rule', () => {
  const person = (id: string, mic: string | null, ear: string | null, extra: Partial<Person> = {}): Person => ({
    id, name: id, color: 0, mic, ear, micMuted: false, hearSelf: false, broadcast: false, micDb: 0, ...extra,
  });
  const persons = {
    a: person('a', 'ch:1', 'bus:1'),
    b: person('b', 'ch:2', 'bus:2', { hearSelf: true }),
    c: person('c', 'ch:3', 'bus:3'),
    d: person('d', 'ch:4', null, { broadcast: true, micDb: -6 }),
    e: person('e', null, 'bus:5'),
  };
  const rooms: Room[] = [
    { id: 'r1', name: 'Plateau', color: 0, members: ['a', 'b'] },
    { id: 'r2', name: 'Régie', color: 1, members: ['c'] },
  ];
  const r = computeRouting(rooms, persons);
  const on = (mic: string, ear: string) => r.get(`${mic}|${ear}`)?.on;

  test('same room hear each other', () => {
    expect(on('ch:1', 'bus:2')).toBe(true);
    expect(on('ch:2', 'bus:1')).toBe(true);
  });
  test('other rooms and the lobby do not', () => {
    expect(on('ch:1', 'bus:3')).toBe(false);
    expect(on('ch:3', 'bus:1')).toBe(false);
    expect(on('ch:1', 'bus:5')).toBe(false); // e is in no room
  });
  test('hear self only when asked', () => {
    expect(on('ch:1', 'bus:1')).toBe(false);
    expect(on('ch:2', 'bus:2')).toBe(true);
  });
  test('broadcast reaches everyone at its level', () => {
    for (const ear of ['bus:1', 'bus:2', 'bus:3', 'bus:5']) expect(on('ch:4', ear)).toBe(true);
    expect(r.get('ch:4|bus:1')?.db).toBe(-6);
  });
  test('one hears oneself at the self level, the others at the mic level', () => {
    const m = computeRouting(rooms, { ...persons, b: { ...persons.b, micDb: -3, selfDb: -12 } });
    expect(m.get('ch:2|bus:2')?.db).toBe(-12);
    expect(m.get('ch:2|bus:1')?.db).toBe(-3);
  });
  test('each listener sets the others in their own ear', () => {
    const m = computeRouting(rooms, { ...persons, a: { ...persons.a, listen: { b: -6 } }, b: { ...persons.b, listen: { a: -120 } } });
    expect(m.get('ch:2|bus:1')).toMatchObject({ on: true, db: -6 }); // a hears b 6 dB lower
    expect(m.get('ch:1|bus:2')?.on).toBe(false); // b muted a for themselves
    expect(m.get('ch:1|bus:3')?.on).toBe(false); // unrelated pairs untouched
  });
  test('muted mic is off everywhere', () => {
    const m = computeRouting(rooms, { ...persons, a: { ...persons.a, micMuted: true } });
    expect(m.get('ch:1|bus:2')?.on).toBe(false);
  });
});
