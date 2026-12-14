import dgram from 'node:dgram';
import net from 'node:net';
import { errorText } from '../../shared/text.ts';
import { f, i, s, type OscArg, type OscMessage } from '../osc.ts';
import type { ConsoleLink } from '../udp.ts';

// The WING's native protocol, TCP 2222 (P.-G. Maillot, "WING remote protocols" V3.0.5, pp. 82-85,
// 90, 100, and the libwing crate). Unlike OSC it needs no subscription: an open connection receives
// every change the console makes, and up to 16 clients can be connected at once. The OSC
// subscription (one per console) stays free for Companion.
//
// The byte stream is split in channels by an escape byte: DF D1 selects the audio engine. A literal
// DF is sent as DF DE. On that channel, tokens (one byte, then their data):
//   00-3F int 0..63 · 40-7F node index · 80-BF string of 1..64 bytes · C0-CF node name of 1..16
//   D0 "" · D1 n string of n+1 · D2 w index · D3 int16 · D4 int32 · D5 float32 · D6 raw float 0..1
//   D7 id (the node every following value belongs to) · D8 click · D9 step · DA root · DB up
//   DC data request · DD definition request · DE end of a request's answer · DF len definition
// Every parameter has a 32-bit id the console assigns: they are read from its tree at each
// connection (definition requests) rather than taken from a table made on another firmware.
// This link speaks the same language as the OSC one (addresses and OSC arguments), so the WING
// driver does not care which one is in use.

export const NATIVE_PORT = 2222;
const ESC = 0xdf;
/** Selects channel ChID 1, the audio engine (and control requests). */
const SELECT_AUDIO = [ESC, 0xd1];
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8');

// ───────────── framing ─────────────

/** Undoes the escaping of the console's stream, keeping only what comes on the audio engine channel. */
export class Unescaper {
  private esc = false;
  /** -1 until the console names a channel: data before that is taken as the audio engine's. */
  private channel = -1;

  push(chunk: Uint8Array): number[] {
    const out: number[] = [];
    const data = (b: number) => {
      if (this.channel === -1 || this.channel === 1) out.push(b);
    };
    for (const b of chunk) {
      if (!this.esc) {
        if (b === ESC) this.esc = true;
        else data(b);
        continue;
      }
      // After an escape byte: another one is a literal DF followed by a new escape.
      if (b === ESC) data(ESC);
      else if (b === 0xde) {
        data(ESC);
        this.esc = false;
      } else if (b >= 0xd0 && b <= 0xdd) {
        this.channel = b - 0xd0;
        this.esc = false;
      } else {
        // DF then anything else: DF was data (a definition token), and so is this byte.
        data(ESC);
        data(b);
        this.esc = false;
      }
    }
    return out;
  }
}

/** What the client sends: every literal DF becomes DF DE (never mistaken for a channel change). */
export function escapeBytes(bytes: number[]): Uint8Array {
  const out: number[] = [];
  for (const b of bytes) {
    out.push(b);
    if (b === ESC) out.push(0xde);
  }
  return Uint8Array.from(out);
}

const u32 = (id: number) => [(id >>> 24) & 255, (id >>> 16) & 255, (id >>> 8) & 255, id & 255];

/** The definitions of a node's children (id 0: the root). */
export function definitionRequest(id: number): number[] {
  return id === 0 ? [0xda, 0xdd] : [0xd7, ...u32(id), 0xdd];
}

/** The value of a parameter. */
export function dataRequest(id: number): number[] {
  return [0xd7, ...u32(id), 0xdc];
}

/** Sets a parameter: an int, a float (dB for a level) or a string (an enum's item, a name). */
export function setRequest(id: number, arg: OscArg): number[] | null {
  const out = [0xd7, ...u32(id)];
  if (arg.type === 'f') {
    const b = new DataView(new ArrayBuffer(4));
    b.setFloat32(0, arg.value);
    out.push(0xd5, ...new Uint8Array(b.buffer));
  } else if (arg.type === 'i') {
    const v = Math.round(arg.value);
    if (v >= 0 && v <= 0x3f) out.push(v);
    else if (v >= -32768 && v <= 32767) out.push(0xd3, (v >> 8) & 255, v & 255);
    else out.push(0xd4, ...u32(v >>> 0));
  } else if (arg.type === 's') {
    const b = [...enc.encode(arg.value)];
    if (b.length > 256) return null;
    if (!b.length) out.push(0xd0);
    else if (b.length <= 64) out.push(0x7f + b.length, ...b);
    else out.push(0xd1, b.length - 1, ...b);
  } else return null;
  return out;
}

// ───────────── tokens ─────────────

export interface NodeDef {
  parent: number;
  id: number;
  index: number;
  name: string;
  longName: string;
  /** 0 node, 1 lin float, 2 log float, 3 fader level, 4 int, 5 string enum, 6 float enum, 7 string. */
  type: number;
  readOnly: boolean;
  /** A string enum's items, in the order of their int value. */
  items?: string[];
}

export type NativeValue = { kind: 'int'; v: number } | { kind: 'float'; v: number } | { kind: 'raw'; v: number } | { kind: 'str'; v: string };

export type Token =
  | { t: 'value'; id: number; value: NativeValue }
  | { t: 'end' }
  | { t: 'def'; def: NodeDef };

/** A definition's bytes: parent, id, index, name, long name, flags, then the type's own data. */
export function parseDefinition(b: Uint8Array): NodeDef | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 0;
  const need = (n: number) => o + n <= b.length;
  const str = (): string | null => {
    if (!need(1)) return null;
    const n = b[o++]!;
    if (!need(n)) return null;
    const t = dec.decode(b.subarray(o, o + n));
    o += n;
    return t;
  };
  if (!need(10)) return null;
  const parent = v.getUint32(0);
  const id = v.getUint32(4);
  const index = v.getUint16(8);
  o = 10;
  const name = str();
  const longName = str();
  if (name === null || longName === null || !need(2)) return null;
  const flags = v.getUint16(o);
  o += 2;
  const def: NodeDef = { parent, id, index, name, longName, type: (flags >> 4) & 15, readOnly: !!(flags & 0x200) };
  if (def.type === 5 && need(2)) {
    const count = v.getUint16(o);
    o += 2;
    const items: string[] = [];
    for (let k = 0; k < count; k++) {
      const item = str();
      const long = str();
      if (item === null || long === null) break;
      items.push(item);
    }
    def.items = items;
  }
  return def;
}

/** Reads tokens out of the unescaped stream as it arrives (a token may be split across chunks). */
export class TokenReader {
  private buf: number[] = [];
  /** The node the values that follow belong to (the last D7). */
  private current = 0;

  push(bytes: number[]): Token[] {
    for (const b of bytes) this.buf.push(b);
    const out: Token[] = [];
    let o = 0;
    const b = this.buf;
    const view = (n: number) => new DataView(Uint8Array.from(b.slice(o + 1, o + 1 + n)).buffer);
    const text = (from: number, n: number) => dec.decode(Uint8Array.from(b.slice(from, from + n)));
    while (o < b.length) {
      const t = b[o]!;
      const left = b.length - o - 1;
      let size = 1;
      if (t <= 0x3f) out.push({ t: 'value', id: this.current, value: { kind: 'int', v: t } });
      else if (t <= 0x7f) { /* a node index: navigation, nothing to read */ }
      else if (t <= 0xcf) {
        const n = t <= 0xbf ? t - 0x80 + 1 : t - 0xc0 + 1;
        if (left < n) break;
        out.push({ t: 'value', id: this.current, value: { kind: 'str', v: text(o + 1, n) } });
        size += n;
      } else if (t === 0xd0) out.push({ t: 'value', id: this.current, value: { kind: 'str', v: '' } });
      else if (t === 0xd1) {
        if (left < 1) break;
        const n = b[o + 1]! + 1;
        if (left < 1 + n) break;
        out.push({ t: 'value', id: this.current, value: { kind: 'str', v: text(o + 2, n) } });
        size += 1 + n;
      } else if (t === 0xd2) {
        if (left < 2) break;
        size += 2;
      } else if (t === 0xd3) {
        if (left < 2) break;
        out.push({ t: 'value', id: this.current, value: { kind: 'int', v: view(2).getInt16(0) } });
        size += 2;
      } else if (t === 0xd4 || t === 0xd5 || t === 0xd6 || t === 0xd7) {
        if (left < 4) break;
        const d = view(4);
        if (t === 0xd4) out.push({ t: 'value', id: this.current, value: { kind: 'int', v: d.getInt32(0) } });
        else if (t === 0xd5) out.push({ t: 'value', id: this.current, value: { kind: 'float', v: d.getFloat32(0) } });
        else if (t === 0xd6) out.push({ t: 'value', id: this.current, value: { kind: 'raw', v: d.getFloat32(0) } });
        else this.current = d.getUint32(0);
        size += 4;
      } else if (t === 0xd9) {
        if (left < 1) break;
        size += 1;
      } else if (t === 0xde) {
        out.push({ t: 'end' });
        // A value after an answer's end without a D7 of its own answers the next request (id 0: unknown).
        this.current = 0;
      }
      else if (t === 0xdf) {
        if (left < 2) break;
        let n = view(2).getUint16(0);
        let head = 2;
        if (n === 0) {
          if (left < 6) break;
          n = new DataView(Uint8Array.from(b.slice(o + 3, o + 7)).buffer).getUint32(0);
          head = 6;
        }
        if (left < head + n) break;
        const def = parseDefinition(Uint8Array.from(b.slice(o + 1 + head, o + 1 + head + n)));
        if (def) out.push({ t: 'def', def });
        size += head + n;
      } else if (t >= 0xe0) throw new Error(`octet inattendu ${t.toString(16)}`);
      // D8 click, DA root, DB up, DC and DD requests: nothing to read.
      o += size;
    }
    this.buf = b.slice(o);
    return out;
  }
}

// ───────────── the link ─────────────

/** Data requests answered without any value before the link gives up (the console does not give them in TCP). */
const EMPTY_ANSWERS_MAX = 24;
const COUNTS: Record<string, number> = { ch: 40, aux: 8, bus: 16, mtx: 8 };

/** What the WING driver needs from the console's tree, below /ch/N, /aux/N, /bus/N, /mtx/N. */
const STRIP_LEAVES = new Set(['name', 'col', 'mute', 'fdr', 'busmono']);
const SEND_LEAVES = new Set(['on', 'lvl', 'mode']);
const KINDS = ['ch', 'aux', 'bus', 'mtx'];

interface Pending {
  kind: 'def' | 'data';
  /** The parameter a data request asks for. */
  id?: number;
  /** A value came back for it. */
  got?: boolean;
  bytes: number[];
  defs?: NodeDef[];
  sentAt?: number;
  done?: (defs: NodeDef[]) => void;
}

export interface NativeTiming {
  /** No connection within this long: the port is not answering. */
  connectMs?: number;
  /** A request unanswered this long: the console stopped answering on this connection. */
  requestMs?: number;
  /** Requests in flight at once. */
  window?: number;
}

export interface NativeCallbacks {
  /** A value from the console, as an OSC message (address and one argument), or an identity on "/*". */
  onMessage(m: OscMessage): void;
  /** The tree is read: the link can be used. */
  onReady(): void;
  /** The connection failed or ended; the link is dead (close() it). */
  onDown(reason: string): void;
}

/**
 * One TCP connection to a WING. Reads the ids it needs, then turns OSC-style writes and reads into
 * native requests and native values (answers and the console's own pushes) into OSC messages.
 */
export class NativeLink implements ConsoleLink {
  private sock: net.Socket;
  private udp: dgram.Socket | null = null;
  private unescaper = new Unescaper();
  private reader = new TokenReader();
  private queue: Pending[] = [];
  private inflight: Pending[] = [];
  private closed = false;
  private ready = false;
  private byPath = new Map<string, NodeDef>();
  private byId = new Map<number, string>();
  /** "WING,ip,name,model,serial,firmware", as the console answers "WING?" on UDP 2222. */
  private identity = '';
  private watchdog: ReturnType<typeof setInterval>;
  private t: Required<NativeTiming>;

  constructor(
    private ip: string,
    private cb: NativeCallbacks,
    opts: NativeTiming & { port?: number; udpPort?: number; localAddress?: string } = {},
  ) {
    this.t = { connectMs: opts.connectMs ?? 3000, requestMs: opts.requestMs ?? 4000, window: opts.window ?? 64 };
    this.sock = net.connect({ host: ip, port: opts.port ?? NATIVE_PORT, localAddress: opts.localAddress || undefined });
    this.sock.setNoDelay(true);
    this.sock.setTimeout(this.t.connectMs, () => this.down('pas de réponse sur le port TCP 2222'));
    this.sock.on('connect', () => {
      this.sock.setTimeout(0);
      this.sock.write(Uint8Array.from(SELECT_AUDIO));
      this.mapTree();
    });
    this.sock.on('data', (chunk: Buffer) => this.receive(chunk));
    this.sock.on('error', (e: NodeJS.ErrnoException) => {
      this.down(e.code === 'ECONNREFUSED' ? 'connexion TCP refusée : console déjà à 16 clients, ou port 2222 fermé' : errorText(e));
    });
    this.sock.on('close', () => this.down('connexion TCP fermée par la console'));
    this.watchdog = setInterval(() => {
      const head = this.inflight[0];
      if (head?.sentAt && Date.now() - head.sentAt > this.t.requestMs) this.down('la console ne répond plus en TCP');
    }, 500);
    this.askIdentity(opts.udpPort ?? NATIVE_PORT, opts.localAddress);
  }

  /** The tree is read: writes and reads go through. */
  get isReady() {
    return this.ready;
  }

  /** Number of parameters found in the console's tree. */
  get size() {
    return this.byPath.size;
  }

  write(address: string, args: OscArg[]) {
    const def = this.byPath.get(address);
    const arg = args[0];
    if (!def || !arg) return;
    const bytes = setRequest(def.id, arg);
    if (bytes) this.send(bytes);
  }

  /**
   * A value, or with "*" a node's whole content (/ch/1/send): its parameters are asked one by one and
   * given back as one node string, like the OSC dump ("/1/on=1,/1/lvl=-6.0,…").
   */
  read(address: string, args: OscArg[] = []) {
    if (!this.ready) return;
    const star = args[0]?.type === 's' && args[0].value === '*';
    if (!star) {
      const def = this.byPath.get(address);
      if (def) this.request({ kind: 'data', id: def.id, bytes: dataRequest(def.id) });
      return;
    }
    const prefix = `${address}/`;
    // A node string carries what is read (on, lvl), not the tap (mode), which is only ever written.
    const leaves = [...this.byPath.entries()].filter(([p]) => p.startsWith(prefix) && !p.endsWith('/mode'));
    if (!leaves.length) return;
    const values = new Map<string, string>();
    let left = leaves.length;
    for (const [path, def] of leaves) {
      this.request({
        kind: 'data', id: def.id, bytes: dataRequest(def.id),
        done: () => {
          const text = this.lastText.get(def.id);
          if (text !== undefined) values.set(path.slice(prefix.length).replaceAll('/', '.'), text);
          if (--left) return;
          const dump = [...values].map(([p, v]) => `/${p}=${v}`).join(',');
          this.cb.onMessage({ address, args: [s(dump)] });
        },
      });
    }
  }

  /** The ping: a small read whose answer brings the identity (and keeps the connection open). */
  now(_address: string) {
    if (!this.ready) return;
    const def = this.byPath.get('/ch/1/name') ?? this.byPath.values().next().value;
    if (!def) return;
    this.request({
      kind: 'data', id: def.id, bytes: dataRequest(def.id),
      done: () => this.cb.onMessage({ address: '/*', args: [s(this.identity || `WING,${this.ip},,,,`)] }),
    });
    if (!this.identity) this.udp?.send(Buffer.from('WING?'), NATIVE_PORT, this.ip);
  }

  clearReads() {
    this.queue = this.queue.filter((p) => p.kind === 'def');
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.watchdog);
    this.sock.destroy();
    try {
      this.udp?.close();
    } catch {
      /* closed */
    }
    this.udp = null;
  }

  // ─── internals ───

  /** The last value of each id, as WING text ("1", "-6.0", "-oo", "PRE"), for node strings. */
  private lastText = new Map<number, string>();
  /** Data requests answered, and those answered with no value. */
  private answers = 0;
  private emptyAnswers = 0;

  private down(reason: string) {
    if (this.closed) return;
    this.close();
    this.cb.onDown(reason);
  }

  private askIdentity(port: number, localAddress?: string) {
    const udp = dgram.createSocket('udp4');
    this.udp = udp;
    udp.on('error', () => {
      /* the identity is a nicety: the TCP link works without it */
    });
    udp.on('message', (data, from) => {
      if (from.address !== this.ip) return;
      const text = data.toString('utf8').replace(/\0+$/, '');
      if (text.startsWith('WING,')) this.identity = text;
    });
    udp.bind(0, localAddress || undefined, () => {
      if (!this.closed) udp.send(Buffer.from('WING?'), port, this.ip);
    });
  }

  private send(bytes: number[]) {
    if (this.closed) return;
    this.sock.write(escapeBytes(bytes));
  }

  private request(p: Pending) {
    this.queue.push(p);
    this.pump();
  }

  private pump() {
    while (!this.closed && this.inflight.length < this.t.window && this.queue.length) {
      const p = this.queue.shift()!;
      p.sentAt = Date.now();
      this.inflight.push(p);
      this.send(p.bytes);
    }
  }

  private receive(chunk: Uint8Array) {
    let tokens: Token[];
    try {
      tokens = this.reader.push(this.unescaper.push(chunk));
    } catch (e) {
      return this.down(`flux TCP illisible : ${errorText(e)}`);
    }
    for (const tok of tokens) {
      if (tok.t === 'def') this.inflight[0]?.defs?.push(tok.def);
      else if (tok.t === 'value') this.value(tok.id, tok.value);
      else {
        const p = this.inflight.shift();
        if (p) {
          // A request answered also tells the next one in flight its clock starts now.
          if (this.inflight[0]) this.inflight[0].sentAt = Date.now();
          if (p.kind === 'data') {
            this.answers++;
            if (!p.got) this.emptyAnswers++;
            // Answers, but never a value: this console does not give them like this. OSC will.
            if (this.emptyAnswers >= EMPTY_ANSWERS_MAX && this.emptyAnswers === this.answers) {
              return this.down('la console ne donne aucune valeur en TCP');
            }
          }
          p.done?.(p.defs ?? []);
        }
      }
    }
    this.pump();
  }

  private value(id: number, value: NativeValue) {
    const head = this.inflight[0];
    // A bare value (no D7 since the last answer) is the answer to the data request in flight.
    if (id === 0 && head?.kind === 'data' && head.id !== undefined) id = head.id;
    if (head?.kind === 'data' && head.id === id) head.got = true;
    const path = this.byId.get(id);
    if (!path || value.kind === 'raw') return;
    const def = this.byPath.get(path)!;
    let arg: OscArg;
    let text: string;
    if (value.kind === 'str') {
      arg = s(value.v);
      text = value.v;
    } else if (def.type === 5 && def.items && value.kind === 'int') {
      // A string enum given by its number (M/ST/MS, PRE/POST…): the driver reads the item.
      const item = def.items[value.v] ?? String(value.v);
      arg = s(item);
      text = item;
    } else if (value.kind === 'float') {
      arg = f(value.v);
      text = value.v <= -144 ? '-oo' : value.v.toFixed(1);
    } else {
      arg = i(value.v);
      text = String(value.v);
    }
    this.lastText.set(id, text);
    if (this.ready) this.cb.onMessage({ address: path, args: [arg] });
  }

  /** A node's children, by the name they have in OSC paths. */
  private children(id: number, then: (kids: NodeDef[]) => void) {
    this.request({ kind: 'def', bytes: definitionRequest(id), defs: [], done: (defs) => then(defs.filter((d) => d.parent === id || id === 0)) });
  }

  private add(path: string, def: NodeDef) {
    this.byPath.set(path, def);
    this.byId.set(def.id, path);
  }

  /**
   * Reads the ids of what the driver uses: /ch|aux|bus|mtx/N/{name,col,mute,fdr,busmono},
   * /ch|aux/N/send/M/{on,lvl,mode} and /ch|aux/N/in/set/$mode. About 1,400 small requests, sent
   * a few dozen at a time; ready when the last one is answered.
   */
  private mapTree() {
    let open = 0;
    const step = (id: number, then: (kids: NodeDef[]) => void) => {
      open++;
      this.children(id, (kids) => {
        then(kids);
        if (--open === 0) this.mapped();
      });
    };
    const key = (d: NodeDef) => d.name || String(d.index);
    step(0, (roots) => {
      for (const kind of roots.filter((d) => KINDS.includes(d.name))) {
        step(kind.id, (strips) => {
          for (const strip of strips) {
            const base = `/${kind.name}/${key(strip)}`;
            step(strip.id, (leaves) => {
              for (const leaf of leaves) {
                if (STRIP_LEAVES.has(leaf.name)) this.add(`${base}/${leaf.name}`, leaf);
                else if (leaf.name === 'send' && (kind.name === 'ch' || kind.name === 'aux')) {
                  step(leaf.id, (mixes) => {
                    for (const mix of mixes) {
                      step(mix.id, (params) => {
                        for (const p of params) if (SEND_LEAVES.has(p.name)) this.add(`${base}/send/${key(mix)}/${p.name}`, p);
                      });
                    }
                  });
                } else if (leaf.name === 'in' && (kind.name === 'ch' || kind.name === 'aux')) {
                  step(leaf.id, (ins) => {
                    const set = ins.find((d) => d.name === 'set');
                    if (set) step(set.id, (params) => {
                      const mode = params.find((d) => d.name === '$mode');
                      if (mode) this.add(`${base}/in/set/$mode`, mode);
                    });
                  });
                }
              }
            });
          }
        });
      }
    });
  }

  private mapped() {
    if (this.closed) return;
    const missing = missingPath(this.byPath);
    if (missing) return this.down(`arborescence native inattendue (${missing})`);
    this.ready = true;
    this.cb.onReady();
  }
}

/**
 * Whether the tree read gives exactly the WING's strips, numbered as in OSC: the first and last of
 * each kind with their sends, and no strip 0 (numbers taken from a 0-based index would put every
 * write on the neighbouring channel). Returns the first thing wrong, or null.
 */
export function missingPath(paths: Map<string, unknown>): string | null {
  for (const p of paths.keys()) if (/^\/(ch|aux|bus|mtx)\/0\//.test(p)) return `${p.split('/').slice(0, 3).join('/')} n’existe pas sur une WING`;
  for (const [kind, count] of Object.entries(COUNTS)) {
    for (const n of [1, count]) {
      const need = [`/${kind}/${n}/name`, `/${kind}/${n}/mute`];
      if (kind === 'ch' || kind === 'aux') need.push(`/${kind}/${n}/send/1/on`, `/${kind}/${n}/send/16/lvl`, `/${kind}/${n}/send/MX8/on`, `/${kind}/${n}/send/MX8/lvl`);
      const gone = need.find((p) => !paths.has(p));
      if (gone) return `${gone} introuvable`;
    }
  }
  return null;
}
