import { MIN_DB, type Strip } from '../../shared/types.ts';
import { x32Color } from '../../shared/colors.ts';
import { f, i, numArg, strArg, type OscMessage } from '../osc.ts';
import { makeStrip, pairedBus, sendKey, type DriverHost, type DriverOptions, type SendState } from './driver.ts';
import { parseXinfo } from './identity.ts';
import { OscDriver } from './oscdriver.ts';
import { dbToX32, dbToX32Send, sendStep, x32ToDb } from './x32law.ts';

// X32 and M32 (full, Compact, Producer, Rack, Core): OSC on UDP 10023, two-digit paths.
//   /ch/01/mix/on          1 = channel on (unmuted)
//   /ch/01/mix/05/on       send 5 on/off,  /ch/01/mix/05/level 0..1 (x32law)
//   /config/buslink/5-6    buses 5 and 6 form one stereo mix, driven by the odd send
//   /config/chlink/1-2     channels 1 and 2 form one stereo source: both are written
// /xremote (renewed every < 10 s) makes the console push changes made elsewhere.
// Channels cannot feed matrices on X32: personal mixes are the 16 buses only.

const pad = (n: number) => String(n).padStart(2, '0');
/** One physical strip ("ch:3", "bus:7"); a logical stereo strip spans two. */
const physId = (kind: string, n: number) => `${kind}:${n}`;

type SrcKind = 'ch' | 'aux';
const SRC_PATH: Record<SrcKind, string> = { ch: 'ch', aux: 'auxin' };
const SRC_COUNT: Record<SrcKind, number> = { ch: 32, aux: 8 };

/** Every physical source's base path: /ch/01 … /ch/32, /auxin/01 … /auxin/08. */
function forEachSource(fn: (base: string) => void) {
  for (const kind of ['ch', 'aux'] as SrcKind[]) {
    for (let n = 1; n <= SRC_COUNT[kind]; n++) fn(`/${SRC_PATH[kind]}/${pad(n)}`);
  }
}

interface Phys {
  name: string;
  color: number;
  on: boolean;     // mix/on: true = not muted
  fader?: number;  // dB, buses only
}

export class X32Driver extends OscDriver {
  private links = { ch: new Array<boolean>(16).fill(false), aux: new Array<boolean>(4).fill(false), bus: new Array<boolean>(8).fill(false) };
  private phys = new Map<string, Phys>(); // "ch:3", "aux:1", "bus:7"
  private lastRemote = 0;
  private lastProps = 0;
  private lastSends = 0;
  private rebuildQueued = false;
  /**
   * Sends the app switched on for the second channel of a linked pair ("ch:2|7"): if the pair is
   * unlinked at the desk, that channel is on its own and nobody asked for it to be heard.
   */
  private pairedSends = new Set<string>();

  constructor(host: DriverHost, opts: DriverOptions) {
    super(host, 'x32', opts, {
      name: 'X32/M32', port: 10023, ping: '/xinfo', answers: ['/xinfo'], identify: (m) => parseXinfo(m.args),
      burst: 8, gapMs: 5, readyAfterMs: 6000,
    });
    this.rebuild();
  }

  protected poll(now: number) {
    if (now - this.lastRemote >= 8000) this.remote(now);
    if (now - this.lastProps >= 60_000) this.readProps();
    if (now - this.lastSends >= 300_000) this.readSends();
  }

  /** Asks the console to push changes made elsewhere for the next 10 s. */
  private remote(now: number) {
    this.lastRemote = now;
    this.link?.now('/xremote');
  }

  protected onOnline(now: number) {
    this.remote(now);
  }

  protected refresh() {
    this.readProps();
    this.readSends();
    this.armReady();
  }

  /** Links, names, colours, mutes, bus faders: 84 queries. */
  private readProps() {
    this.lastProps = Date.now();
    const l = this.link;
    if (!l) return;
    for (let k = 1; k <= 31; k += 2) l.read(`/config/chlink/${k}-${k + 1}`);
    for (let k = 1; k <= 7; k += 2) l.read(`/config/auxlink/${k}-${k + 1}`);
    for (let k = 1; k <= 15; k += 2) l.read(`/config/buslink/${k}-${k + 1}`);
    for (let b = 1; b <= 16; b++) {
      for (const p of ['config/name', 'config/color', 'mix/on', 'mix/fader']) l.read(`/bus/${pad(b)}/${p}`);
    }
    forEachSource((base) => {
      for (const p of ['config/name', 'config/color', 'mix/on']) l.read(`${base}/${p}`);
    });
  }

  /** Every send of every source: 1 280 queries (/xremote pushes the changes in between). */
  private readSends() {
    this.lastSends = Date.now();
    const l = this.link;
    if (!l) return;
    forEachSource((base) => {
      for (let b = 1; b <= 16; b++) {
        l.read(`${base}/mix/${pad(b)}/on`);
        l.read(`${base}/mix/${pad(b)}/level`);
      }
    });
  }

  private physOf(key: string): Phys {
    let p = this.phys.get(key);
    if (!p) this.phys.set(key, (p = { name: '', color: 0, on: true }));
    return p;
  }

  protected handle(m: OscMessage) {
    const a = m.address;
    const nv = () => numArg(m.args);
    let r = /^\/config\/(chlink|auxlink|buslink)\/(\d+)-\d+$/.exec(a);
    if (r) {
      const v = nv();
      if (v === undefined) return;
      const arr = r[1] === 'chlink' ? this.links.ch : r[1] === 'auxlink' ? this.links.aux : this.links.bus;
      const k = (Number(r[2]) - 1) / 2;
      if (arr[k] !== v >= 0.5) {
        if (arr[k] && r[1] !== 'buslink') this.unpair(r[1] === 'chlink' ? 'ch' : 'aux', Number(r[2]) + 1);
        arr[k] = v >= 0.5;
        this.queueRebuild();
      }
      return;
    }
    r = /^\/(ch|auxin|bus)\/(\d\d)\/(config\/name|config\/color|mix\/on|mix\/fader)$/.exec(a);
    if (r) {
      const kind = r[1] === 'auxin' ? 'aux' : r[1]!;
      if (r[3] === 'mix/fader' && kind !== 'bus') return; // a channel fader moving: not ours to show
      const p = this.physOf(physId(kind, Number(r[2])));
      const before = JSON.stringify(p);
      if (r[3] === 'config/name') p.name = strArg(m.args) ?? '';
      else if (r[3] === 'config/color') p.color = nv() ?? 0;
      else if (r[3] === 'mix/on') p.on = (nv() ?? 1) >= 0.5;
      else p.fader = x32ToDb(nv() ?? 0);
      if (JSON.stringify(p) !== before) this.queueRebuild();
      return;
    }
    r = /^\/(ch|auxin)\/(\d\d)\/mix\/(\d\d)\/(on|level)$/.exec(a);
    if (r) {
      const v = nv();
      if (v === undefined) return;
      this.answeredSend(a, 40 * 16 * 2);
      this.storeSend(physId(r[1] === 'auxin' ? 'aux' : 'ch', Number(r[2])), physId('bus', Number(r[3])), r[4] === 'on' ? { on: v >= 0.5 } : { db: x32ToDb(v) });
    }
  }

  private queueRebuild() {
    if (this.rebuildQueued) return;
    this.rebuildQueued = true;
    queueMicrotask(() => {
      this.rebuildQueued = false;
      if (this.stopped) return;
      const before = JSON.stringify(this.topology);
      this.rebuild();
      if (JSON.stringify(this.topology) !== before) this.changed('topology');
    });
  }

  /** Turns physical strips and link flags into the logical sources and mixes the app uses. */
  private rebuild() {
    const strips = (kind: 'ch' | 'aux' | 'bus', count: number, links: boolean[], label: string): Strip[] => {
      const out: Strip[] = [];
      for (let n = 1; n <= count; n++) {
        const pair = links[Math.floor((n - 1) / 2)];
        if (pair && n % 2 === 0) continue;
        const members = pair ? [n, n + 1] : [n];
        const a = this.phys.get(physId(kind, n));
        const b = pair ? this.phys.get(physId(kind, n + 1)) : undefined;
        const name = a?.name || b?.name || '';
        out.push(makeStrip(kind, n, pair ? `${label} ${n}-${n + 1}` : `${label} ${n}`, {
          members, name, color: x32Color(a?.color ?? 0), stereo: !!pair,
          muted: a ? !a.on : false,
          faderDb: kind === 'bus' ? a?.fader ?? null : null,
        }));
      }
      return out;
    };
    this.topology = {
      sources: [...strips('ch', 32, this.links.ch, 'Ch'), ...strips('aux', 8, this.links.aux, 'Aux')],
      mixes: strips('bus', 16, this.links.bus, 'Bus'),
    };
  }

  protected writtenKey(src: Strip, mix: Strip): string {
    return sendKey(physId(src.kind, src.members[0]!), physId('bus', mix.members[0]!));
  }

  getSend(src: Strip, mix: Strip): SendState {
    const bus = mix.members[0]!;
    const states = src.members.map((m) => this.sends.get(sendKey(physId(src.kind, m), physId('bus', bus))));
    const first = states[0] ?? {};
    const on = states.every((st) => st?.on !== undefined) ? states.every((st) => st!.on) : undefined;
    return { on, db: first.db };
  }

  setSend(src: Strip, mix: Strip, on: boolean, db: number) {
    // A linked bus pair is fed by its odd send; a linked channel pair needs both channels written.
    const bus = mix.members[0]!;
    const level = dbToX32Send(db);
    for (const m of src.members) {
      const p = `/${SRC_PATH[src.kind as SrcKind]}/${pad(m)}/mix/${pad(bus)}`;
      this.write(`${p}/level`, [f(level)]);
      this.write(`${p}/on`, [i(on ? 1 : 0)]);
      this.noteWritten(physId(src.kind, m), physId('bus', bus), on, x32ToDb(level));
      this.verifyLater([`${p}/level`, `${p}/on`]);
      if (m !== src.members[0]) {
        const key = sendKey(physId(src.kind, m), String(bus));
        if (on) this.pairedSends.add(key);
        else this.pairedSends.delete(key);
      }
    }
  }

  setMixMute(mix: Strip, muted: boolean) {
    for (const m of mix.members) {
      this.write(`/bus/${pad(m)}/mix/on`, [i(muted ? 0 : 1)]);
      this.physOf(physId('bus', m)).on = !muted;
    }
    this.queueRebuild();
  }

  setMixFader(mix: Strip, db: number) {
    const level = dbToX32(db);
    for (const m of mix.members) {
      this.write(`/bus/${pad(m)}/mix/fader`, [f(level)]);
      this.physOf(physId('bus', m)).fader = x32ToDb(level); // as the console will report it
    }
    this.queueRebuild();
  }

  /**
   * A send level has 161 positions on the X32 (its faders 1024): two levels on the same position are
   * the same to the console, and a rounded read-back is not a change at the desk.
   */
  sameLevel(a: number, b: number): boolean {
    return sendStep(a) === sendStep(b);
  }

  /** A channel pair was unlinked at the desk: the second channel's sends the app had switched on go off. */
  private unpair(kind: SrcKind, even: number) {
    for (const key of [...this.pairedSends]) {
      const [src, bus] = key.split('|');
      if (src !== physId(kind, even)) continue;
      const p = `/${SRC_PATH[kind]}/${pad(even)}/mix/${pad(Number(bus))}`;
      this.write(`${p}/on`, [i(0)]);
      // The level stays what it was: only the switch changes.
      this.noteWritten(src, physId('bus', Number(bus)), false, this.sends.get(sendKey(src!, physId('bus', Number(bus))))?.db ?? MIN_DB);
      this.verifyLater([`${p}/on`]);
      this.pairedSends.delete(key);
    }
  }

  tapNeighbour(mix: Strip): Strip | undefined {
    return pairedBus(this.topology.mixes, mix);
  }

  prepareSend(src: Strip, mix: Strip) {
    // The tap of a send pair lives on the odd send: 0 IN, 1 PREEQ, 2 POSTEQ, 3 PRE, 4 POST, 5 GRP.
    const odd = mix.members[0]! % 2 === 1 ? mix.members[0]! : mix.members[0]! - 1;
    for (const m of src.members) this.write(`/${SRC_PATH[src.kind as SrcKind]}/${pad(m)}/mix/${pad(odd)}/type`, [i(3)]);
  }
}
