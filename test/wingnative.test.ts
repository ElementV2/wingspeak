// The WING's native TCP protocol: the codec against the bytes of the protocol document, then the real
// WING driver against a fake console on localhost that speaks it (tree, values, sets, pushes), and
// the fallback to OSC when TCP cannot be had.
import { afterEach, describe, expect, test } from 'bun:test';
import dgram from 'node:dgram';
import net from 'node:net';
import { decode, describe as oscText, encode, s, type OscArg } from '../src/server/osc.ts';
import { WingDriver, type WingOptions } from '../src/server/drivers/wing.ts';
import { TokenReader, Unescaper, dataRequest, definitionRequest, escapeBytes, missingPath, parseDefinition, setRequest } from '../src/server/drivers/wingnative.ts';
import type { DriverHost } from '../src/server/drivers/driver.ts';
import type { LogLine } from '../src/shared/types.ts';
import { FAST, until, wait } from './util.ts';

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((c) => c()));
const hex = (u: Iterable<number>) => Buffer.from([...u]).toString('hex');
const bytes = (h: string) => [...Buffer.from(h, 'hex')];

describe('native codec', () => {
  test('unescapes like the document: DF DE is a literal DF, DF D1 selects the audio engine', () => {
    const u = new Unescaper();
    expect(hex(u.push(Uint8Array.from(bytes('d702dfdeaf0e02'))))).toBe('d702dfaf0e02');
    // Another channel (meters, D3) is not ours; back on D1 it is.
    expect(hex(u.push(Uint8Array.from(bytes('dfd30102dfd10304'))))).toBe('0304');
    // DF followed by an ordinary byte: both are data (a definition token and its length).
    expect(hex(u.push(Uint8Array.from(bytes('df0022'))))).toBe('df0022');
    // Split across two chunks.
    expect(hex(u.push(Uint8Array.from([0xdf])))).toBe('');
    expect(hex(u.push(Uint8Array.from([0xde, 0x05])))).toBe('df05');
  });

  test('escapes every DF the client sends, and builds requests like libwing', () => {
    expect(hex(escapeBytes(bytes('d702dfd10e02')))).toBe('d702dfded10e02');
    expect(hex(definitionRequest(0))).toBe('dadd');
    expect(hex(dataRequest(0xbeefaeab))).toBe('d7beefaeabdc');
    expect(hex(definitionRequest(0xdf17c242))).toBe('d7df17c242dd');
    expect(hex(setRequest(0xbeefaeab, { type: 'i', value: 1 })!)).toBe('d7beefaeab01');
    expect(hex(setRequest(1, { type: 'i', value: 100 })!)).toBe('d700000001d30064');
    expect(hex(setRequest(1, { type: 'f', value: -144 })!)).toBe('d700000001d5c3100000');
    expect(hex(setRequest(1, { type: 's', value: 'PRE' })!)).toBe('d70000000182505245');
    expect(hex(setRequest(1, { type: 's', value: '' })!)).toBe('d700000001d0');
  });

  test('reads the definition of the document (DAW ON), and values split across chunks', () => {
    const def = parseDefinition(Uint8Array.from(bytes('df17c242beefaeab000003246f6e06444157204f4e00400000000000000001')));
    expect(def).toMatchObject({ parent: 0xdf17c242, id: 0xbeefaeab, index: 0, name: '$on', longName: 'DAW ON', type: 4, readOnly: false });
    const r = new TokenReader();
    // The document's subscription event: /ch/1/fdr = −144 dB then /ch/1/mute = 1.
    const all = [...r.push(bytes('d738ae75c2d5c310')), ...r.push(bytes('0000d7f50f69f801de'))];
    expect(all).toEqual([
      { t: 'value', id: 0x38ae75c2, value: { kind: 'float', v: -144 } },
      { t: 'value', id: 0xf50f69f8, value: { kind: 'int', v: 1 } },
      { t: 'end' },
    ]);
    const defs = r.push([0xdf, 0x00, 0x1f, ...bytes('df17c242beefaeab000003246f6e06444157204f4e00400000000000000001'), 0xde]);
    expect(defs[0]).toMatchObject({ t: 'def', def: { name: '$on' } });
    expect(defs[1]).toEqual({ t: 'end' });
  });
});

// ───────────── a fake WING speaking TCP ─────────────

interface FakeNode {
  id: number;
  parent: number;
  index: number;
  name: string;
  type: number; // 0 node, 3 fader, 4 int, 5 string enum, 7 string
  items?: string[];
  value?: number | string;
  kids: FakeNode[];
}

interface FakeNative {
  port: number;
  /** "path value" of each set received, in order. */
  sets: string[];
  /** A change at the desk: pushed to every connected client. */
  push(path: string, value: number | string): void;
  value(path: string): number | string | undefined;
  /** Connections are closed at once (the 16 clients already there), or accepted again. */
  refuse: boolean;
  /** Closes the open connections (the console rebooting, a cable). */
  drop(): void;
  clients: number;
}

interface FakeQuirks {
  /** Answers a data request with the value alone, without repeating the D7 id. */
  bareReplies?: boolean;
  /** Takes no set (a console that would not take native writes as they are sent). */
  ignoreSets?: boolean;
  /** Answers data requests with their end only. */
  noValues?: boolean;
  /** Strips without names, numbered by a 0-based index. */
  zeroIndex?: boolean;
}

function fakeNative(q: FakeQuirks = {}): Promise<FakeNative> {
  // Ids from 0xDF000000 up: each one carries the escape byte, which both sides must get right.
  let nextId = 0xdf000000;
  const byId = new Map<number, FakeNode>();
  const byPath = new Map<string, FakeNode>();
  const node = (parent: FakeNode | null, name: string, type = 0, value?: number | string, items?: string[]): FakeNode => {
    const n: FakeNode = { id: nextId++, parent: parent?.id ?? 0, index: parent ? parent.kids.length : 0, name, type, value, items, kids: [] };
    parent?.kids.push(n);
    byId.set(n.id, n);
    return n;
  };
  const root = node(null, '');
  root.id = 0;
  byId.set(0, root);
  const counts: Record<string, number> = { ch: 40, aux: 8, bus: 16, mtx: 8 };
  for (const kind of ['ch', 'aux', 'bus', 'mtx']) {
    const k = node(root, kind);
    for (let n = 1; n <= counts[kind]!; n++) {
      const st = node(k, q.zeroIndex ? '' : String(n));
      const base = `/${kind}/${n}`;
      const leaf = (name: string, type: number, value: number | string, items?: string[]) => byPath.set(`${base}/${name}`, node(st, name, type, value, items));
      leaf('name', 7, kind === 'ch' && n === 1 ? 'Réal' : '');
      leaf('col', 4, 2);
      leaf('mute', 4, 0);
      leaf('fdr', 3, -3);
      if (kind === 'bus' || kind === 'mtx') leaf('busmono', 4, n === 2 ? 1 : 0);
      if (kind === 'ch' || kind === 'aux') {
        const send = node(st, 'send');
        for (const m of [...Array.from({ length: 16 }, (_, x) => String(x + 1)), ...Array.from({ length: 8 }, (_, x) => `MX${x + 1}`)]) {
          const sn = node(send, m);
          const on = kind === 'ch' && n === 1 && m === '2';
          byPath.set(`${base}/send/${m}/on`, node(sn, 'on', 4, on ? 1 : 0));
          byPath.set(`${base}/send/${m}/lvl`, node(sn, 'lvl', 3, on ? -6 : -144));
          byPath.set(`${base}/send/${m}/mode`, node(sn, 'mode', 5, 0, ['PRE', 'POST', 'GRP']));
          node(sn, 'pan', 1, 0);
        }
        const set = node(node(st, 'in'), 'set');
        byPath.set(`${base}/in/set/$mode`, node(set, '$mode', 5, n === 16 ? 1 : 0, ['M', 'ST', 'MS']));
      }
    }
  }
  const pathOf = new Map([...byPath].map(([p, n]) => [n.id, p]));

  const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const valueTokens = (n: FakeNode): number[] => {
    const v = n.value;
    if (typeof v === 'string') {
      const b = [...Buffer.from(v, 'utf8')];
      return b.length ? [0x7f + b.length, ...b] : [0xd0];
    }
    if (n.type === 3) {
      const d = new DataView(new ArrayBuffer(4));
      d.setFloat32(0, v ?? 0);
      return [0xd5, ...new Uint8Array(d.buffer)];
    }
    return [v ?? 0]; // ints 0..63, enums by their number
  };
  const definition = (n: FakeNode): number[] => {
    const name = [...Buffer.from(n.name)];
    const body = [...u32(n.parent), ...u32(n.id), (n.index >> 8) & 255, n.index & 255, name.length, ...name, name.length, ...name, 0, n.type << 4];
    if (n.type === 5) {
      body.push(0, n.items!.length);
      for (const it of n.items!) body.push(it.length, ...Buffer.from(it), it.length, ...Buffer.from(it));
    } else if (n.type === 4) body.push(...u32(0), ...u32(63));
    return [0xdf, (body.length >> 8) & 255, body.length & 255, ...body];
  };
  // The console's own escaping: a DF in data is sent DF DE (the definition token itself is raw).
  const esc = (b: number[], rawAt = new Set<number>()) => b.flatMap((x, k) => (x === 0xdf && !rawAt.has(k) ? [0xdf, 0xde] : [x]));

  const socks = new Set<net.Socket>();
  const sets: string[] = [];
  const fake: FakeNative = {
    port: 0, sets, refuse: false,
    get clients() {
      return socks.size;
    },
    push(path, value) {
      const n = byPath.get(path)!;
      n.value = value;
      for (const sock of socks) sock.write(Uint8Array.from(esc([0xd7, ...u32(n.id), ...valueTokens(n)])));
    },
    value: (path) => byPath.get(path)?.value,
    drop: () => socks.forEach((sk) => sk.destroy()),
  };

  const server = net.createServer((sock) => {
    if (fake.refuse) return sock.destroy();
    socks.add(sock);
    sock.on('close', () => socks.delete(sock));
    sock.on('error', () => {});
    // The client's stream, unescaped: tokens with ids and values.
    let buf: number[] = [];
    let escNext = false;
    let current = 0;
    sock.on('data', (chunk: Buffer) => {
      for (const b of chunk) {
        if (escNext) {
          escNext = false;
          if (b === 0xde) buf.push(0xdf);
          else if (b >= 0xd0 && b <= 0xdd) { /* channel select */ } else buf.push(0xdf, b);
        } else if (b === 0xdf) escNext = true;
        else buf.push(b);
      }
      let o = 0;
      const out: number[] = [];
      const rawAt = new Set<number>();
      const reply = (b: number[], raw = false) => {
        if (raw) rawAt.add(out.length);
        out.push(...b);
      };
      while (o < buf.length) {
        const t = buf[o]!;
        if (t === 0xd7) {
          if (buf.length - o < 5) break;
          current = ((buf[o + 1]! << 24) | (buf[o + 2]! << 16) | (buf[o + 3]! << 8) | buf[o + 4]!) >>> 0;
          o += 5;
          continue;
        }
        const n = byId.get(current);
        if (t === 0xda) current = 0;
        else if (t === 0xdc) {
          if (n && !q.noValues) reply(q.bareReplies ? valueTokens(n) : [0xd7, ...u32(n.id), ...valueTokens(n)]);
          reply([0xde]);
        } else if (t === 0xdd) {
          for (const kid of n?.kids.length ? n.kids : n ? [n] : []) {
            const d = definition(kid);
            reply(d, true);
          }
          reply([0xde]);
        } else if (t <= 0x3f || t === 0xd5 || (t >= 0x80 && t <= 0xbf) || t === 0xd0) {
          // A set: an int, a float or a string.
          let size = 1;
          let v: number | string = t;
          if (t === 0xd5) {
            if (buf.length - o < 5) break;
            v = Math.round(new DataView(Uint8Array.from(buf.slice(o + 1, o + 5)).buffer).getFloat32(0) * 10) / 10;
            size = 5;
          } else if (t >= 0x80) {
            const len = t - 0x7f;
            if (buf.length - o < 1 + len) break;
            v = Buffer.from(buf.slice(o + 1, o + 1 + len)).toString('utf8');
            size = 1 + len;
          } else if (t === 0xd0) v = '';
          if (n && !q.ignoreSets) {
            n.value = n.items && typeof v === 'string' ? n.items.indexOf(v) : v;
            sets.push(`${pathOf.get(n.id) ?? n.id} ${v}`);
          }
          o += size;
          continue;
        }
        o++;
      }
      buf = buf.slice(o);
      if (out.length) {
        // DF of definitions raw, every other DF escaped (ids are full of them).
        const marks = new Set<number>();
        for (const k of rawAt) marks.add(k);
        sock.write(Uint8Array.from(esc(out, marks)));
      }
    });
  });
  // "WING?" on UDP: the identity, as the console answers it.
  const udp = dgram.createSocket('udp4');
  udp.on('message', (m, r) => {
    if (m.toString() === 'WING?') udp.send(Buffer.from('WING,127.0.0.1,Plateau,wing-rack,S9,3.1.1'), r.port, r.address);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      udp.bind(0, '127.0.0.1', () => {
        fake.port = (server.address() as net.AddressInfo).port;
        (fake as FakeNative & { udpPort: number }).udpPort = (udp.address() as { port: number }).port;
        cleanup.push(() => {
          for (const sk of socks) sk.destroy();
          server.close();
          udp.close();
        });
        resolve(fake);
      });
    });
  });
}

/** An OSC WING that only counts what reaches it (and answers /? and node dumps, for the fallback). */
function fakeOsc(): Promise<{ port: number; received: string[] }> {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const received: string[] = [];
    sock.on('message', (data, r) => {
      const m = decode(new Uint8Array(data));
      if (!m) return;
      received.push(oscText(m));
      const reply = (address: string, args: OscArg[]) => sock.send(encode(address, args), r.port, r.address);
      if (m.address === '/?') reply('/*', [s('WING,127.0.0.1,Plateau,wing-rack,S9,3.1.1')]);
      else if (/^\/(ch|aux)\/\d+\/send$/.test(m.address)) reply(m.address, [s('1.on=0,lvl=-oo')]);
    });
    sock.bind(0, '127.0.0.1', () => {
      cleanup.push(() => sock.close());
      resolve({ port: (sock.address() as { port: number }).port, received });
    });
  });
}

function wing(native: FakeNative & { udpPort?: number }, oscPort: number, log: LogLine[] = []) {
  const host: DriverHost = { changed() {}, log: (dir, text) => log.push({ dir, text } as LogLine) };
  const opts: WingOptions = {
    ip: '127.0.0.1', wingNative: true, wingSubscribe: false, port: oscPort, localAddress: () => '127.0.0.1', ...FAST,
    native: { port: native.port, udpPort: native.udpPort, retryMs: 300, connectMs: 500, requestMs: 1000 },
  };
  const d = new WingDriver(host, opts);
  d.start();
  cleanup.push(() => d.stop());
  return d;
}

describe('WING over native TCP', () => {
  test('reads the tree, the state and the identity, writes over TCP, takes pushes at once, sends no OSC', async () => {
    const native = await fakeNative();
    const osc = await fakeOsc();
    const d = wing(native, osc.port);
    await until(() => d.info.ready);
    expect(d.info.link).toBe('tcp');
    expect(d.info.model).toBe('WING Rack');
    expect(d.info.firmware).toBe('3.1.1');
    expect(d.source('ch:1')!.name).toBe('Réal');
    expect(d.source('ch:16')!.stereo).toBe(true);
    expect(d.mix('bus:2')!.stereo).toBe(false);
    expect(d.mix('bus:1')!.faderDb).toBe(-3);
    expect(d.getSend(d.source('ch:1')!, d.mix('bus:2')!)).toEqual({ on: true, db: -6 });
    expect(d.getSend(d.source('ch:1')!, d.mix('mtx:1')!)).toEqual({ on: false, db: -144 });

    d.setSend(d.source('ch:3')!, d.mix('mtx:2')!, true, -3);
    d.setMixMute(d.mix('bus:4')!, true);
    d.setMixFader(d.mix('bus:4')!, -10);
    d.prepareSend(d.source('ch:3')!, d.mix('bus:7')!);
    await until(() => native.sets.length >= 5);
    expect(native.sets).toEqual([
      '/ch/3/send/MX2/lvl -3',
      '/ch/3/send/MX2/on 1',
      '/bus/4/mute 1',
      '/bus/4/fdr -10',
      '/ch/3/send/7/mode PRE',
    ]);
    expect(native.value('/ch/3/send/7/mode')).toBe(0);

    // A change at the desk arrives without any polling.
    const t0 = Date.now();
    native.push('/ch/2/send/1/on', 1);
    native.push('/ch/2/send/1/lvl', -12);
    await until(() => d.getSend(d.source('ch:2')!, d.mix('bus:1')!).db === -12);
    expect(Date.now() - t0).toBeLessThan(200);
    native.push('/ch/5/name', 'Cadreur');
    native.push('/bus/3/mute', 1);
    await until(() => d.source('ch:5')!.name === 'Cadreur' && d.mix('bus:3')!.muted);

    // Not one OSC packet: the port and its single subscription are Companion's.
    await wait(300);
    expect(osc.received).toEqual([]);
  });

  test('falls back to OSC when TCP is refused, and takes TCP back once it works', async () => {
    const native = await fakeNative();
    native.refuse = true;
    const osc = await fakeOsc();
    const log: LogLine[] = [];
    const d = wing(native, osc.port, log);
    await until(() => d.info.status === 'online' && d.info.link === 'osc');
    expect(log.some((l) => l.dir === 'error' && l.text.includes('repli en OSC'))).toBe(true);
    expect(osc.received.length).toBeGreaterThan(0);

    native.refuse = false;
    await until(() => d.info.link === 'tcp' && d.info.ready);
    expect(log.some((l) => l.text.includes('liaison TCP native rétablie'))).toBe(true);
    expect(native.clients).toBe(1);
    const before = osc.received.length;
    await wait(300);
    expect(osc.received.length).toBe(before);

    // The connection ends while online: OSC at once, the console never seen as lost.
    native.refuse = true;
    native.drop();
    await until(() => d.info.link === 'osc');
    expect(d.info.status).toBe('online');
    expect(log.some((l) => l.text.includes('connexion TCP fermée par la console'))).toBe(true);
    await until(() => d.info.ready);
  });

  test('values answered without their id are still the right ones', async () => {
    const native = await fakeNative({ bareReplies: true });
    const osc = await fakeOsc();
    const d = wing(native, osc.port);
    await until(() => d.info.ready);
    expect(d.info.link).toBe('tcp');
    expect(d.source('ch:1')!.name).toBe('Réal');
    expect(d.getSend(d.source('ch:1')!, d.mix('bus:2')!)).toEqual({ on: true, db: -6 });
    expect(d.getSend(d.source('ch:1')!, d.mix('bus:3')!)).toEqual({ on: false, db: -144 });
    expect(d.mix('bus:1')!.faderDb).toBe(-3);
  });

  test('a tree numbered otherwise, or no values, or writes that never take: OSC, never a wrong channel', async () => {
    expect(missingPath(new Map([['/ch/0/name', 1]]))).toContain('/ch/0');
    for (const quirk of [{ zeroIndex: true }, { noValues: true }] as FakeQuirks[]) {
      const native = await fakeNative(quirk);
      const osc = await fakeOsc();
      const log: LogLine[] = [];
      const d = wing(native, osc.port, log);
      await until(() => d.info.status === 'online' && d.info.link === 'osc');
      expect(native.sets).toEqual([]);
      expect(log.find((l) => l.text.includes('repli en OSC'))!.text).toMatch(quirk.zeroIndex ? /arborescence native inattendue/ : /aucune valeur/);
    }
    const native = await fakeNative({ ignoreSets: true });
    const osc = await fakeOsc();
    const log: LogLine[] = [];
    const d = wing(native, osc.port, log);
    await until(() => d.info.ready && d.info.link === 'tcp');
    // The engine writes a send again while it reads back otherwise: three times, then OSC.
    for (let k = 0; k < 3; k++) {
      d.setSend(d.source('ch:4')!, d.mix('bus:6')!, true, -4);
      await wait(FAST.verifyMs! * 4);
    }
    await until(() => d.info.link === 'osc');
    expect(log.some((l) => l.text.includes('une valeur écrite en TCP ne prend pas'))).toBe(true);
    // And it stays on OSC: no TCP retry for this connection.
    await wait(800);
    expect(d.info.link).toBe('osc');
  });

  test('OSC only when asked', async () => {
    const native = await fakeNative();
    const osc = await fakeOsc();
    const host: DriverHost = { changed() {}, log() {} };
    const d = new WingDriver(host, {
      ip: '127.0.0.1', wingNative: false, wingSubscribe: false, port: osc.port, localAddress: () => '127.0.0.1', ...FAST,
      native: { port: native.port },
    });
    d.start();
    cleanup.push(() => d.stop());
    await until(() => d.info.status === 'online');
    expect(d.info.link).toBe('osc');
    await wait(200);
    expect(native.clients).toBe(0);
  });
});
