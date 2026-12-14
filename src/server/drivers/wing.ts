import { MIN_DB, clampDb, type Strip, type StripKind } from '../../shared/types.ts';
import { WING_COLORS } from '../../shared/colors.ts';
import { f, i, numArg, s, strArg, type OscArg, type OscMessage } from '../osc.ts';
import { makeStrip, type DriverHost, type DriverOptions } from './driver.ts';
import { parseWingId } from './identity.ts';
import type { ConsoleLink } from '../udp.ts';
import { OscDriver } from './oscdriver.ts';
import { NativeLink, type NativeTiming } from './wingnative.ts';
import { parseDb, parseNodeDump, parseNumber } from './wingnode.ts';

// WING, WING Compact, WING Rack. Two ways to talk to it, the same paths and values either way:
// - native TCP 2222 (wingnative.ts), the default: writes, reads, and every change pushed by the
//   console the moment it happens, without the single OSC subscription (left to Companion);
// - OSC on UDP 2223 when TCP cannot be had (16 clients already, port blocked): node dumps are polled
//   every few seconds, or with "Retour instantané" the OSC subscription is taken. TCP is tried
//   again every 30 s and taken back as soon as it works.
// Paths are 1-based without padding: /ch/1/send/3/on, /ch/1/send/MX2/lvl (dB), /bus/4/busmono.

const COUNTS: Record<StripKind, number> = { ch: 40, aux: 8, bus: 16, mtx: 8 };
const LABEL: Record<StripKind, string> = { ch: 'Ch', aux: 'Aux', bus: 'Bus', mtx: 'Mtx' };
/** While on OSC for want of TCP, TCP is tried again this often. */
const NATIVE_RETRY_MS = 30_000;
/** Over TCP the console pushes every change: the full reads are only a safety net. */
const NATIVE_SENDS_MS = 30_000;
const NATIVE_PROPS_MS = 60_000;

export interface WingOptions extends DriverOptions {
  /** Tests: the fake console's TCP and UDP identity ports, and shorter timings. */
  native?: NativeTiming & { port?: number; udpPort?: number; retryMs?: number };
}

/** Replies to a GET are ,sff (text, raw 0..1, value) or ,sfi; events are a single ,f or ,i: the value is the last one. */
function argNum(args: OscArg[]): number | undefined {
  const k = args.length - 1;
  const text = strArg(args, k);
  return text === undefined ? numArg(args, k) : parseNumber(text);
}

export class WingDriver extends OscDriver {
  private lastSends = 0;
  private lastProps = 0;
  private lastSub = 0;
  private dumps = new Set<string>();
  /** The link in use, or wanted when the driver (re)connects. */
  private mode: 'tcp' | 'osc';
  /** A TCP link being set up while OSC serves (taken over once ready). */
  private candidate: NativeLink | null = null;
  private nextNativeTry = 0;
  /** The last reason TCP was given up, said once in the journal (not again at each attempt). */
  private lastDown = '';
  /** TCP connected and read, but its writes did not take: OSC for the rest of this connection. */
  private nativeRefused = false;

  constructor(host: DriverHost, private wopts: WingOptions) {
    super(host, 'wing', wopts, {
      // The WING answers /? on /* (the address of its other replies too: "OK", errors), /? accepted as well.
      name: 'WING', port: 2223, ping: '/?', answers: ['/*', '/?'], identify: (m) => parseWingId(strArg(m.args) ?? ''),
      // Ready as soon as every send node answered; the deadline only counts when one never does
      // (over TCP the first full read is a few thousand small requests).
      burst: 64, gapMs: 1, readyAfterMs: 8000,
    });
    const make = (kind: StripKind): Strip[] =>
      Array.from({ length: COUNTS[kind] }, (_, k) => makeStrip(kind, k + 1, `${LABEL[kind]} ${k + 1}`, { stereo: kind === 'bus' || kind === 'mtx' }));
    this.topology = { sources: [...make('ch'), ...make('aux')], mixes: [...make('bus'), ...make('mtx')] };
    this.mode = this.wantsNative ? 'tcp' : 'osc';
  }

  private get wantsNative() {
    return this.wopts.wingNative !== false && !this.nativeRefused;
  }

  /**
   * Over TCP, a write that never takes may be this console not taking native writes the way they are
   * sent: OSC, whose writes are proven, for the rest of this connection (until the next restart of
   * the driver: reconnect, settings). Over OSC nothing changes: the console itself refuses the value.
   */
  protected writeRefused() {
    if (this.mode !== 'tcp' || this.nativeRefused) return;
    this.nativeRefused = true;
    this.fallBack('une valeur écrite en TCP ne prend pas');
  }

  stop() {
    this.candidate?.close();
    this.candidate = null;
    super.stop();
  }

  /** At start and at each reconnection: TCP if the settings want it (OSC follows by itself if it fails). */
  protected makeLink(first: boolean): ConsoleLink {
    this.candidate?.close();
    this.candidate = null;
    this.mode = this.wantsNative ? 'tcp' : 'osc';
    this.setInfo({ link: this.mode });
    if (this.mode === 'osc') return this.oscLink(first);
    if (first) this.host.log('info', `WING : connexion à ${this.opts.ip}:${this.wopts.native?.port ?? 2222} (TCP natif)`);
    const link: NativeLink = this.nativeLink({
      onMessage: (m) => this.link === link && this.receive(m),
      onReady: () => {
        if (this.link !== link) return;
        this.lastDown = '';
        this.host.log('info', `WING : liaison TCP native établie (${link.size} paramètres)`);
      },
      onDown: (reason) => this.link === link && this.fallBack(reason),
    });
    return link;
  }

  private nativeLink(cb: ConstructorParameters<typeof NativeLink>[1]) {
    const n = this.wopts.native;
    return new NativeLink(this.opts.ip, cb, { ...n, localAddress: this.opts.localAddress?.() });
  }

  /** The TCP link is being set up (reading the console's tree): it is not replaced meanwhile. */
  protected linkBusy() {
    return this.mode === 'tcp' && this.link instanceof NativeLink && !this.link.isReady;
  }

  /** TCP failed or ended: OSC at once, without a gap, and TCP tried again later. */
  private fallBack(reason: string) {
    if (this.stopped) return;
    if (reason !== this.lastDown) this.host.log('error', `WING : liaison TCP native indisponible (${reason}) : repli en OSC`);
    this.lastDown = reason;
    this.mode = 'osc';
    this.nextNativeTry = Date.now() + (this.wopts.native?.retryMs ?? NATIVE_RETRY_MS);
    this.setInfo({ link: 'osc' });
    this.swapLink(this.oscLink(false));
  }

  /** On OSC while TCP is wanted: a TCP link is set up on the side, and replaces OSC once it works. */
  private tryNative(now: number) {
    if (this.candidate || !this.wantsNative || now < this.nextNativeTry) return;
    const link: NativeLink = this.nativeLink({
      onMessage: (m) => this.link === link && this.receive(m),
      onReady: () => {
        if (this.candidate !== link) return;
        this.candidate = null;
        this.mode = 'tcp';
        this.lastDown = '';
        this.setInfo({ link: 'tcp' });
        this.host.log('info', `WING : liaison TCP native rétablie (${link.size} paramètres)`);
        this.swapLink(link);
      },
      onDown: (reason) => {
        if (this.link === link) return this.fallBack(reason);
        if (this.candidate !== link) return;
        this.candidate = null;
        this.nextNativeTry = Date.now() + (this.wopts.native?.retryMs ?? NATIVE_RETRY_MS);
        this.lastDown = reason;
      },
    });
    this.candidate = link;
  }

  protected poll(now: number) {
    if (this.mode === 'tcp') {
      if (now - this.lastSends >= NATIVE_SENDS_MS) {
        this.lastSends = now;
        this.readSends();
      }
      if (now - this.lastProps >= NATIVE_PROPS_MS) {
        this.lastProps = now;
        this.readProps();
      }
      return;
    }
    this.tryNative(now);
    const sub = this.opts.wingSubscribe;
    if (sub && now - this.lastSub >= 7000) {
      this.lastSub = now;
      this.link?.now('/*S');
    }
    if (now - this.lastSends >= (sub ? 15000 : 3000)) {
      this.lastSends = now;
      this.readSends();
    }
    if (now - this.lastProps >= (sub ? 30000 : 6000)) {
      this.lastProps = now;
      this.readProps();
    }
  }

  protected refresh() {
    this.lastSends = this.lastProps = Date.now();
    this.dumps.clear();
    this.readProps();
    this.readSends();
    // Ready once every send node answered, or at the deadline whatever happened.
    this.armReady();
  }

  private base(st: Strip) {
    return `/${st.kind}/${st.index}`;
  }

  private readSends() {
    for (const src of this.topology.sources) this.link?.read(`${this.base(src)}/send`, [s('*')]);
  }

  private readProps() {
    for (const st of [...this.topology.sources, ...this.topology.mixes]) {
      const b = this.base(st);
      this.link?.read(`${b}/name`);
      this.link?.read(`${b}/col`);
      this.link?.read(`${b}/mute`);
      if (st.kind === 'bus' || st.kind === 'mtx') {
        this.link?.read(`${b}/busmono`);
        this.link?.read(`${b}/fdr`);
      } else this.link?.read(`${b}/in/set/$mode`);
    }
  }

  protected handle(m: OscMessage) {
    const a = m.address;
    if (a === '/?') return;
    if (a === '/*' || a.endsWith('*')) {
      const msg = strArg(m.args);
      if (msg && msg !== 'OK') this.host.log('error', `WING : ${a} ${msg}`);
      return;
    }
    let r = /^\/(ch|aux)\/(\d+)\/send$/.exec(a);
    if (r && m.args[0]?.type === 's') {
      const src = `${r[1]}:${r[2]}`;
      this.dumps.add(src);
      for (const [path, value] of parseNodeDump(m.args[0].value)) {
        if (path.length !== 2) continue;
        if (path[1] === 'on') this.storeSend(src, mixId(path[0]!), { on: value === '1' });
        else if (path[1] === 'lvl') this.storeSend(src, mixId(path[0]!), { db: parseDb(value) });
      }
      if (!this.info.ready && this.dumps.size >= this.topology.sources.length) this.setInfo({ ready: true });
      return;
    }
    r = /^\/(ch|aux)\/(\d+)\/send\/(MX\d+|\d+)\/(on|lvl)$/.exec(a);
    if (r) {
      const v = argNum(m.args);
      if (v === undefined) return;
      this.storeSend(`${r[1]}:${r[2]}`, mixId(r[3]!), r[4] === 'on' ? { on: v >= 0.5 } : { db: v });
      return;
    }
    r = /^\/(ch|aux|bus|mtx)\/(\d+)\/(name|col|mute|busmono|fdr|in\/set\/\$mode)$/.exec(a);
    if (r) {
      const id = `${r[1]}:${r[2]}`;
      const st = r[1] === 'ch' || r[1] === 'aux' ? this.source(id) : this.mix(id);
      switch (r[3]) {
        case 'name': this.patchStrip(st, { name: strArg(m.args) ?? '' }); break;
        case 'col': { const n = colourNumber(m.args); if (n !== undefined) this.patchStrip(st, { color: WING_COLORS[n] ?? null }); break; }
        case 'mute': { const n = argNum(m.args); if (n !== undefined) this.patchStrip(st, { muted: n >= 0.5 }); break; }
        case 'busmono': { const n = argNum(m.args); if (n !== undefined) this.patchStrip(st, { stereo: n < 0.5 }); break; }
        // Only an ear's fader is shown (its volume); a channel fader moved at the desk is nobody's business here.
        case 'fdr': { const n = argNum(m.args); if (n !== undefined && st?.kind !== 'ch' && st?.kind !== 'aux') this.patchStrip(st, { faderDb: n }); break; }
        default: { const v = strArg(m.args); if (v) this.patchStrip(st, { stereo: v !== 'M' }); }
      }
    }
  }

  private sendPath(src: Strip, mix: Strip) {
    return `${this.base(src)}/send/${mix.kind === 'mtx' ? 'MX' + mix.index : mix.index}`;
  }

  setSend(src: Strip, mix: Strip, on: boolean, db: number) {
    const p = this.sendPath(src, mix);
    const v = wingLevel(db);
    this.write(`${p}/lvl`, [f(v)]);
    this.write(`${p}/on`, [i(on ? 1 : 0)]);
    this.noteWritten(src.id, mix.id, on, v);
    this.verifyLater([`${p}/lvl`, `${p}/on`]);
  }

  setMixMute(mix: Strip, muted: boolean) {
    this.write(`${this.base(mix)}/mute`, [i(muted ? 1 : 0)]);
    this.patchStrip(mix, { muted });
  }

  setMixFader(mix: Strip, db: number) {
    const v = wingLevel(db);
    this.write(`${this.base(mix)}/fdr`, [f(v)]);
    this.patchStrip(mix, { faderDb: v });
  }

  prepareSend(src: Strip, mix: Strip) {
    this.write(`${this.sendPath(src, mix)}/mode`, [s('PRE')]);
  }

  /** The WING reads every level at or under −90 dB back as −oo: those are all the same level. */
  sameLevel(a: number, b: number): boolean {
    return (a <= WING_FLOOR_DB && b <= WING_FLOOR_DB) || Math.abs(a - b) <= 0.5;
  }
}

/** At or under this, a WING level is −oo. */
const WING_FLOOR_DB = -90;

/** A level as the WING will report it back: −oo (MIN_DB) at or under −90 dB. */
export function wingLevel(db: number): number {
  const v = clampDb(db);
  return v <= WING_FLOOR_DB ? MIN_DB : v;
}

/**
 * A strip colour as the console shows it, 1..12. A Get answers its text first ("3"); the int (in a
 * Get's last argument or an event's only one) counts from 0 — probed on a WING Compact, FW 3.1.1.
 */
function colourNumber(args: OscArg[]): number | undefined {
  if (args.length > 1) {
    const text = strArg(args, 0);
    if (text !== undefined) return parseNumber(text);
  }
  const n = numArg(args, args.length - 1);
  return n === undefined ? undefined : Math.round(n) + 1;
}

/** A send's mix as named under /ch/N/send: "3" is bus 3, "MX2" matrix 2. */
function mixId(node: string) {
  return node.startsWith('MX') ? `mtx:${node.slice(2)}` : `bus:${node}`;
}
