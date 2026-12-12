// The real WING and X32 drivers against fake consoles on localhost that answer the way the
// protocol documents say, to check paths, value formats, stereo pairs and parsing end to end.
import { afterEach, expect, test } from 'bun:test';
import dgram from 'node:dgram';
import { decode, describe, encode, f, i, s, type OscArg } from '../src/server/osc.ts';
import { WingDriver } from '../src/server/drivers/wing.ts';
import { X32Driver } from '../src/server/drivers/x32.ts';
import { XAirDriver } from '../src/server/drivers/xair.ts';
import type { Driver, DriverHost } from '../src/server/drivers/driver.ts';
import { WING_COLORS } from '../src/shared/colors.ts';

const host: DriverHost = { changed() {}, log() {} };
const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((c) => c()));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await wait(20);
  }
}

interface Fake {
  port: number;
  writes: string[];
  push(address: string, args: OscArg[]): void;
}

function fakeConsole(answer: (address: string, args: OscArg[]) => [string, OscArg[]] | null | 'set'): Promise<Fake> {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const writes: string[] = [];
    let client: dgram.RemoteInfo | null = null;
    sock.on('message', (data, r) => {
      client = r;
      const m = decode(new Uint8Array(data));
      if (!m) return;
      const out = answer(m.address, m.args);
      if (out === 'set') writes.push(describe(m));
      else if (out) sock.send(encode(out[0], out[1]), r.port, r.address);
    });
    sock.bind(0, '127.0.0.1', () => {
      cleanup.push(() => sock.close());
      resolve({
        port: (sock.address() as { port: number }).port,
        writes,
        push: (address, args) => client && sock.send(encode(address, args), client.port, client.address),
      });
    });
  });
}

function start(d: Driver) {
  d.start();
  cleanup.push(() => d.stop());
  return d;
}

test('WING: identity, names, mono/stereo, node dumps and writes', async () => {
  const fake = await fakeConsole((a, args) => {
    if (a === '/?') return ['/*', [s('WING,127.0.0.1,Studio,wing-compact,S123,3.0.6')]]; // the WING answers on /*
    let r = /^\/(ch|aux)\/(\d+)\/send$/.exec(a);
    if (r && args[0]?.value === '*') {
      const parts: string[] = [];
      for (let b = 1; b <= 16; b++) {
        const on = r[1] === 'ch' && r[2] === '1' && b === 2 ? 1 : 0;
        parts.push(`${b > 1 ? '.' : ''}${b}.on=${on},lvl=${on ? '-6.0' : '-oo'},pon=0,mode=PRE,plink=0,pan=0`);
      }
      for (let m = 1; m <= 8; m++) parts.push(`.MX${m}.on=0,lvl=-oo,pon=0,mode=PRE,plink=0,pan=0`);
      return [a, [s(parts.join(','))]];
    }
    if (args.length) return 'set';
    r = /^\/(ch|aux|bus|mtx)\/(\d+)\/(.+)$/.exec(a);
    if (!r) return null;
    const [, kind, n, leaf] = r;
    switch (leaf) {
      case 'name': return [a, [s(kind === 'ch' && n === '1' ? 'Réal' : '')]];
      case 'col': return [a, [s('3'), f(0.25), i(2)]]; // the int counts from 0, the text from 1
      case 'mute': return [a, [s('0'), f(0), i(0)]];
      case 'busmono': return [a, [s(n === '2' ? '1' : '0'), f(n === '2' ? 1 : 0), i(n === '2' ? 1 : 0)]];
      case 'fdr': return [a, [s('-3.0'), f(0.675), f(-3)]];
      case 'in/set/$mode': return [a, [s(n === '16' ? 'ST' : 'M')]];
    }
    return null;
  });
  const d = start(new WingDriver(host, { ip: '127.0.0.1', wingSubscribe: false, port: fake.port, localAddress: () => '127.0.0.1' }));
  await until(() => d.info.ready);
  expect(d.info.model).toBe('WING Compact');
  expect(d.info.firmware).toBe('3.0.6');
  await until(() => d.source('ch:1')!.name === 'Réal');
  expect(d.source('ch:1')!.color).toBe(WING_COLORS[3]!);
  expect(d.source('ch:16')!.stereo).toBe(true);
  expect(d.mix('bus:2')!.stereo).toBe(false);
  expect(d.mix('bus:1')!.stereo).toBe(true);
  expect(d.mix('bus:1')!.faderDb).toBe(-3);
  expect(d.getSend(d.source('ch:1')!, d.mix('bus:2')!)).toEqual({ on: true, db: -6 });
  expect(d.getSend(d.source('ch:1')!, d.mix('mtx:1')!)).toEqual({ on: false, db: -144 });

  d.setSend(d.source('ch:3')!, d.mix('mtx:2')!, true, -3);
  d.setSend(d.source('aux:1')!, d.mix('bus:5')!, false, 0);
  d.setMixMute(d.mix('bus:4')!, true);
  d.setMixFader(d.mix('bus:4')!, -10);
  d.prepareSend(d.source('ch:3')!, d.mix('bus:7')!);
  await until(() => fake.writes.length >= 7);
  expect(fake.writes).toEqual([
    '/ch/3/send/MX2/lvl -3',
    '/ch/3/send/MX2/on 1',
    '/aux/1/send/5/lvl 0',
    '/aux/1/send/5/on 0',
    '/bus/4/mute 1',
    '/bus/4/fdr -10',
    '/ch/3/send/7/mode "PRE"',
  ]);

  // An event from the desk (subscription format: a single typed value)
  fake.push('/ch/2/send/1/on', [i(1)]);
  await until(() => d.getSend(d.source('ch:2')!, d.mix('bus:1')!).on === true);
  // A colour event is the int alone, counted from 0: 0 is the first colour, not "no colour".
  fake.push('/ch/2/col', [i(0)]);
  await until(() => d.source('ch:2')!.color === WING_COLORS[1]);
  // Another client's OK on /* is not taken for the identity.
  fake.push('/*', [s('OK')]);
  await wait(50);
  expect(d.info.model).toBe('WING Compact');
});

test('X32: identity, linked pairs, level law, writes and /xremote pushes', async () => {
  const state = new Map<string, OscArg>([
    ['/config/chlink/1-2', i(1)],
    ['/config/buslink/3-4', i(1)],
    ['/ch/01/config/name', s('Réal')],
    ['/ch/01/config/color', i(4)],
    ['/bus/03/config/name', s('Ear Réal')],
    ['/ch/05/mix/03/on', i(1)],
    ['/ch/05/mix/03/level', f(0.75)],
  ]);
  const fake = await fakeConsole((a, args) => {
    if (a === '/xinfo') return ['/xinfo', [s('127.0.0.1'), s('X32-Test'), s('X32C'), s('4.06')]];
    if (a === '/xremote') return null;
    if (args.length) {
      state.set(a, args[0]!);
      return 'set';
    }
    const known = state.get(a);
    if (known) return [a, [known]];
    if (a.endsWith('/name')) return [a, [s('')]];
    if (a.endsWith('/color') || /link/.test(a)) return [a, [i(0)]];
    if (a.endsWith('/mix/on')) return [a, [i(1)]];
    if (/\/mix\/\d\d\/on$/.test(a)) return [a, [i(0)]];
    if (a.endsWith('/level')) return [a, [f(0)]];
    if (a.endsWith('/fader')) return [a, [f(0.75)]];
    return null;
  });
  const d = start(new X32Driver(host, { ip: '127.0.0.1', wingSubscribe: false, port: fake.port, localAddress: () => '127.0.0.1' }));
  await until(() => d.info.ready);
  expect(d.info.model).toBe('X32 Compact');
  await until(() => d.source('ch:1')?.stereo === true && d.mix('bus:3')?.stereo === true);
  const ch1 = d.source('ch:1')!;
  expect(ch1.label).toBe('Ch 1-2');
  expect(ch1.members).toEqual([1, 2]);
  expect(ch1.name).toBe('Réal');
  // The second strip of a linked pair is the pair: someone whose mic was "ch:2" keeps being routed.
  expect(d.source('ch:2')?.id).toBe('ch:1');
  expect(d.topology.sources.some((st) => st.id === 'ch:2')).toBe(false);
  expect(d.mix('bus:3')!.label).toBe('Bus 3-4');
  expect(d.mix('bus:4')?.id).toBe('bus:3');
  expect(d.mix('bus:1')!.faderDb).toBeCloseTo(0);
  expect(d.topology.mixes.length).toBe(15);
  const s5 = d.getSend(d.source('ch:5')!, d.mix('bus:3')!);
  expect(s5.on).toBe(true);
  expect(s5.db).toBeCloseTo(0);

  fake.writes.length = 0;
  d.setSend(ch1, d.mix('bus:3')!, true, 0);
  d.setSend(d.source('aux:1')!, d.mix('bus:16')!, false, 0);
  d.setMixMute(d.mix('bus:3')!, true);
  await until(() => fake.writes.length >= 8);
  expect(fake.writes).toEqual([
    '/ch/01/mix/03/level 0.75',
    '/ch/01/mix/03/on 1',
    '/ch/02/mix/03/level 0.75',
    '/ch/02/mix/03/on 1',
    '/auxin/01/mix/16/level 0.75',
    '/auxin/01/mix/16/on 0',
    '/bus/03/mix/on 0',
    '/bus/04/mix/on 0',
  ]);

  // A change made on the desk, pushed because of /xremote
  fake.push('/ch/07/mix/01/on', [i(1)]);
  await until(() => d.getSend(d.source('ch:7')!, d.mix('bus:1')!).on === true);
  // Linking buses on the desk merges them into one mix
  fake.push('/config/buslink/1-2', [i(1)]);
  await until(() => d.mix('bus:1')?.stereo === true && d.mix('bus:2')?.id === 'bus:1');

  // Unlinking channels 1-2 at the desk: channel 2 is on its own, the sends the app had switched on for it go off.
  fake.writes.length = 0;
  fake.push('/config/chlink/1-2', [i(0)]);
  await until(() => fake.writes.includes('/ch/02/mix/03/on 0'));
  expect(fake.writes).not.toContain('/ch/01/mix/03/on 0');
  await until(() => d.source('ch:2')?.id === 'ch:2');

  // A channel fader moved at the desk is not ours: the topology stays the same object.
  const topo = d.topology;
  fake.push('/ch/05/mix/fader', [f(0.3)]);
  await wait(100);
  expect(d.topology).toBe(topo);
}, 15000);

test('a stopped driver tells nobody anything', async () => {
  let calls = 0;
  const fake = await fakeConsole((a) => (a === '/xinfo' ? ['/xinfo', [s('127.0.0.1'), s('X'), s('X32'), s('4')]] : null));
  const d = new X32Driver({ changed() { calls++; }, log() {} }, { ip: '127.0.0.1', wingSubscribe: false, port: fake.port, localAddress: () => '127.0.0.1' });
  d.start();
  await until(() => d.info.status === 'online');
  d.stop();
  const after = calls;
  await wait(200);
  expect(calls).toBe(after);
});

/** An X32 that keeps what it is told, answers what it is asked, and can lose packets on purpose. */
async function lossyX32() {
  const state = new Map<string, OscArg>();
  const ctl = { drop: (_a: string) => false, silent: false };
  const fake = await fakeConsole((a, args) => {
    if (ctl.silent) return null;
    if (a === '/xinfo') return ['/xinfo', [s('127.0.0.1'), s('X32-Test'), s('X32'), s('4.06')]];
    if (a === '/xremote') return null;
    if (args.length) {
      if (ctl.drop(a)) return null; // lost on the way
      state.set(a, args[0]!);
      return 'set';
    }
    const known = state.get(a);
    if (known) return [a, [known]];
    if (a.endsWith('/name')) return [a, [s('')]];
    if (a.endsWith('/color') || /link/.test(a)) return [a, [i(0)]];
    if (a.endsWith('/mix/on')) return [a, [i(1)]];
    if (/\/mix\/\d\d\/on$/.test(a)) return [a, [i(0)]];
    if (a.endsWith('/level')) return [a, [f(0)]];
    if (a.endsWith('/fader')) return [a, [f(0.75)]];
    return null;
  });
  return { fake, state, ctl };
}

test('X32: a lost write is noticed within a second and written again; a refused one stops after 3 tries', async () => {
  const { fake, state, ctl } = await lossyX32();
  const changes: string[] = [];
  const errors: string[] = [];
  let d: X32Driver;
  // Like the engine: whatever did not land is written again.
  const h: DriverHost = {
    changed(w) {
      changes.push(w);
      if (w === 'unapplied') d.setSend(d.source('ch:1')!, d.mix('bus:5')!, true, 0);
    },
    log(dir, text) { if (dir === 'error') errors.push(text); },
  };
  d = start(new X32Driver(h, { ip: '127.0.0.1', wingSubscribe: false, port: fake.port, localAddress: () => '127.0.0.1' })) as X32Driver;
  await until(() => d.info.ready);

  // The first "on" is lost: the read-back says off, it is written again and lands.
  let lost = 1;
  ctl.drop = (a) => a === '/ch/01/mix/05/on' && lost-- > 0;
  d.setSend(d.source('ch:1')!, d.mix('bus:5')!, true, 0);
  await until(() => state.get('/ch/01/mix/05/on')?.value === 1, 3000);
  expect(changes).toContain('unapplied');
  expect(d.getSend(d.source('ch:1')!, d.mix('bus:5')!).on).toBe(true);
  expect(errors).toEqual([]);

  // A console that never takes it: 3 tries, one clear error, then no more retries.
  ctl.drop = (a) => a === '/ch/02/mix/06/on';
  h.changed = (w) => {
    changes.push(w);
    if (w === 'unapplied') d.setSend(d.source('ch:2')!, d.mix('bus:6')!, true, 0);
  };
  changes.length = 0;
  d.setSend(d.source('ch:2')!, d.mix('bus:6')!, true, 0);
  await until(() => errors.length > 0, 5000);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain('3 essais');
  const tries = fake.writes.length;
  await wait(1200);
  expect(changes.filter((c) => c === 'unapplied')).toHaveLength(2); // tries 2 and 3
  expect(fake.writes.length).toBe(tries); // nothing written since
}, 20000);

test('X32: after the console was away, what it really has is read again, not what we wrote meanwhile', async () => {
  const { fake, state, ctl } = await lossyX32();
  const d = start(new X32Driver(host, { ip: '127.0.0.1', wingSubscribe: false, port: fake.port, localAddress: () => '127.0.0.1' }));
  await until(() => d.info.ready);
  // The desk goes away; we write a send that never reaches it.
  ctl.silent = true;
  await until(() => d.info.status === 'lost', 10000);
  d.setSend(d.source('ch:3')!, d.mix('bus:7')!, true, 0);
  expect(d.getSend(d.source('ch:3')!, d.mix('bus:7')!).on).toBe(true);
  await wait(200); // gone out while nobody listened
  // It comes back without that send: the app knows it is off, so the engine will write it.
  ctl.silent = false;
  await until(() => d.info.status === 'online' && d.info.ready, 10000);
  expect(state.get('/ch/03/mix/07/on')).toBeUndefined();
  expect(d.getSend(d.source('ch:3')!, d.mix('bus:7')!).on).toBe(false);
}, 30000);

test('X Air: model size, unpadded buses, links, sends without on/off, per-send tap', async () => {
  // An XR16 (16 channels, 4 buses) that keeps what it is told.
  const state = new Map<string, OscArg>([
    ['/config/chlink/1-2', i(1)], ['/config/buslink/3-4', i(1)],
    ['/ch/01/config/name', s('Réal')], ['/bus/3/config/name', s('Ear Réal')], ['/rtn/aux/config/name', s('USB')],
    ['/ch/05/mix/03/level', f(0.75)],
  ]);
  const fake = await fakeConsole((a, args) => {
    if (a === '/xinfo') return ['/xinfo', [s('127.0.0.1'), s('XR16-AB-CD-EF'), s('XR16'), s('1.22')]];
    if (a === '/xremote') return null;
    if (args.length) {
      state.set(a, args[0]!);
      return 'set';
    }
    const known = state.get(a);
    if (known) return [a, [known]];
    if (a.endsWith('/name')) return [a, [s('')]];
    if (a.endsWith('/color') || /link/.test(a)) return [a, [i(0)]];
    if (a.endsWith('/mix/on')) return [a, [i(1)]];
    if (a.endsWith('/level')) return [a, [f(0)]];
    if (a.endsWith('/fader')) return [a, [f(0.75)]];
    return null;
  });
  const d = start(new XAirDriver(host, { ip: '127.0.0.1', wingSubscribe: false, port: fake.port, localAddress: () => '127.0.0.1' }));
  await until(() => d.info.ready);
  expect(d.info.model).toBe('XR16');
  await until(() => d.source('ch:1')?.stereo === true && d.mix('bus:3')?.stereo === true);
  expect(d.source('ch:1')!.label).toBe('Ch 1-2');
  expect(d.source('ch:1')!.name).toBe('Réal');
  expect(d.source('ch:2')?.id).toBe('ch:1');
  expect(d.topology.sources).toHaveLength(16); // 1-2, 3 … 16, and the USB
  expect(d.source('aux:1')).toMatchObject({ label: 'Aux / USB', name: 'USB', stereo: true });
  expect(d.topology.mixes.map((m) => m.label)).toEqual(['Bus 1', 'Bus 2', 'Bus 3-4']); // an XR16 has 4 buses
  expect(d.mix('bus:3')!.name).toBe('Ear Réal');
  expect(d.mix('bus:1')!.faderDb).toBeCloseTo(0);

  // A send above −∞ is on, one at −∞ off.
  const ch5 = d.source('ch:5')!, ch7 = d.source('ch:7')!, aux = d.source('aux:1')!;
  const bus1 = d.mix('bus:1')!, bus2 = d.mix('bus:2')!, bus3 = d.mix('bus:3')!;
  expect(d.getSend(ch5, bus3).on).toBe(true);
  expect(d.getSend(ch5, bus3).db).toBeCloseTo(0);
  expect(d.getSend(ch7, bus1).on).toBe(false);

  fake.writes.length = 0;
  d.setSend(d.source('ch:1')!, bus3, true, 0);
  d.setSend(aux, bus1, false, -6);
  d.setMixMute(bus3, true);
  d.prepareSend(ch5, bus2);
  await until(() => fake.writes.length >= 6);
  expect(fake.writes).toEqual([
    '/ch/01/mix/03/level 0.75',
    '/ch/02/mix/03/level 0.75',
    '/rtn/aux/mix/01/level 0',
    '/bus/3/mix/on 0',
    '/bus/4/mix/on 0',
    '/ch/05/mix/02/tap 3',
  ]);

  // Off keeps the level it should have, read back or not: the engine finds nothing to write again.
  await wait(700);
  expect(d.getSend(aux, bus1)).toEqual({ on: false, db: -6 });
  d.setSend(aux, bus1, true, -6);
  await until(() => state.get('/rtn/aux/mix/01/level')?.value !== 0);
  expect(d.getSend(aux, bus1).on).toBe(true);
  expect(d.getSend(aux, bus1).db).toBeCloseTo(-6, 0);
  // On at −∞ (a mic at its lowest) stays on for the app, not "off".
  d.setSend(ch7, bus2, true, -144);
  await wait(700);
  expect(d.getSend(ch7, bus2)).toEqual({ on: true, db: -144 });

  // A send raised at the desk, pushed because of /xremote: on (the engine will put it back).
  fake.push('/ch/09/mix/01/level', [f(0.5)]);
  await until(() => d.getSend(d.source('ch:9')!, bus1).on === true);

  // Unlinking channels 1-2 at the desk: the sends the app had opened for channel 2 go to −∞.
  fake.writes.length = 0;
  fake.push('/config/chlink/1-2', [i(0)]);
  await until(() => fake.writes.includes('/ch/02/mix/03/level 0'));
  expect(fake.writes).not.toContain('/ch/01/mix/03/level 0');
  await until(() => d.source('ch:2')?.id === 'ch:2');
}, 20000);

test('X Air: an XR12 shows its 12 channels and 2 buses even if the firmware answers for more', async () => {
  const fake = await fakeConsole((a) => {
    if (a === '/xinfo') return ['/xinfo', [s('127.0.0.1'), s('XR12'), s('XR12'), s('1.22')]];
    if (a.endsWith('/name')) return [a, [s('')]];
    if (a.endsWith('/color') || /link/.test(a)) return [a, [i(0)]];
    if (a.endsWith('/mix/on')) return [a, [i(1)]];
    if (a.endsWith('/level')) return [a, [f(0)]];
    if (a.endsWith('/fader')) return [a, [f(0.75)]];
    return null;
  });
  const d = start(new XAirDriver(host, { ip: '127.0.0.1', wingSubscribe: false, port: fake.port, localAddress: () => '127.0.0.1' }));
  await until(() => d.info.ready && d.topology.mixes.length === 2);
  expect(d.topology.sources.map((st) => st.id)).toEqual([...Array.from({ length: 12 }, (_, k) => `ch:${k + 1}`), 'aux:1']);
  expect(d.topology.mixes.map((m) => m.id)).toEqual(['bus:1', 'bus:2']);
}, 15000);

test('X32 with "keep aligned": a value the console refuses is not written again and again', async () => {
  const { fake, ctl } = await lossyX32();
  let d: X32Driver;
  // Exactly the engine's loop with « Garder la console alignée »: any change of a send, or a write
  // that did not land, makes it write the wanted value again, unless the driver says it is refused.
  const want = () => [d.source('ch:2')!, d.mix('bus:6')!] as const;
  const h: DriverHost = {
    changed(w) {
      if ((w === 'sends' || w === 'unapplied') && d.info.ready) {
        const [src, mix] = want();
        if (d.getSend(src, mix).on !== true && !d.refuses(src, mix, true, 0)) d.setSend(src, mix, true, 0);
      }
    },
    log() {},
  };
  d = start(new X32Driver(h, { ip: '127.0.0.1', wingSubscribe: false, port: fake.port, localAddress: () => '127.0.0.1' })) as X32Driver;
  await until(() => d.info.ready);
  ctl.drop = (a) => a === '/ch/02/mix/06/on';
  const [src, mix] = want();
  d.setSend(src, mix, true, 0);
  await wait(3000);
  const ons = fake.writes.length;
  await wait(2000);
  expect(fake.writes.length).toBe(ons); // settled: nothing written for 2 s
  expect(d.refuses(src, mix, true, 0)).toBe(true);
  expect(d.refuses(src, mix, false, 0)).toBe(false); // another value is written as usual
}, 20000);

test('X Air: a send opened so low it falls on −∞ stays on, and is not written again', async () => {
  // Sends store 161 positions: what is written is read back rounded.
  const state = new Map<string, OscArg>();
  let unapplied = 0;
  const fake = await fakeConsole((a, args) => {
    if (a === '/xinfo') return ['/xinfo', [s('127.0.0.1'), s('XR18'), s('XR18'), s('1.22')]];
    if (a === '/xremote') return null;
    if (args.length) {
      const v = args[0]!;
      state.set(a, a.endsWith('/level') && v.type === 'f' ? f(Math.round(v.value * 160) / 160) : v);
      return 'set';
    }
    const known = state.get(a);
    if (known) return [a, [known]];
    if (a.endsWith('/name')) return [a, [s('')]];
    if (a.endsWith('/color') || /link/.test(a)) return [a, [i(0)]];
    if (a.endsWith('/mix/on')) return [a, [i(1)]];
    if (a.endsWith('/level')) return [a, [f(0)]];
    if (a.endsWith('/fader')) return [a, [f(0.75)]];
    return null;
  });
  const h: DriverHost = { changed(w) { if (w === 'unapplied') unapplied++; }, log() {} };
  const d = start(new XAirDriver(h, { ip: '127.0.0.1', wingSubscribe: false, port: fake.port, localAddress: () => '127.0.0.1' }));
  await until(() => d.info.ready);
  const src = d.source('ch:3')!, mix = d.mix('bus:2')!;
  d.setSend(src, mix, true, -89);
  expect(d.getSend(src, mix).on).toBe(true);
  await wait(900); // read back
  expect(d.getSend(src, mix).on).toBe(true);
  expect(unapplied).toBe(0);
  // −12 dB and the next position up are two different levels, both written exactly.
  d.setSend(src, mix, true, -12);
  await wait(900);
  expect(unapplied).toBe(0);
  expect(d.sameLevel(d.getSend(src, mix).db!, -12)).toBe(true);
}, 20000);
