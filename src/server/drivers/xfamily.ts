import type { Strip } from '../../shared/types.ts';
import { x32Color } from '../../shared/colors.ts';
import { f, i, numArg, strArg, type OscMessage } from '../osc.ts';
import { makeStrip, sendKey, type DriverHost, type DriverOptions, type SendState } from './driver.ts';
import { parseXinfo } from './identity.ts';
import { OscDriver } from './oscdriver.ts';
import { dbToX32, sendStep, x32ToDb } from './x32law.ts';

// What the X32/M32 and the X Air/MR share: the same OSC dialect (/xinfo, /xremote, 0..1 values on the
// X32 law), strips read as name, colour, mute and bus fader, stereo pairs made of two physical strips
// linked under /config/…link/1-2, and the sends of a source under <source>/mix/<bus, two digits>/….
// Each console only says where its strips live, how many it has and how a send is written.

export const pad = (n: number) => String(n).padStart(2, '0');
/** One physical strip ("ch:3", "bus:7"); a logical stereo strip spans two. */
export const physId = (kind: string, n: number) => `${kind}:${n}`;

export type PhysKind = 'ch' | 'aux' | 'bus';
export type SrcKind = 'ch' | 'aux';

/** How many physical strips of each kind. */
export type Counts = Record<PhysKind, number>;

export interface XFamilyShape {
  /** Name in the journal, and the model shown when /xinfo gives none. */
  name: string;
  fallbackModel: string;
  port: number;
  /** After a refresh, ready at the latest after this long. */
  readyAfterMs: number;
  /** Every strip the console answers for (the X Air firmware answers for its largest model). */
  counts: Counts;
  /** The kinds whose strips pair up under /config/<kind>link/1-2. */
  linked: PhysKind[];
  /** A strip's base path: /ch/01, /auxin/01 or /rtn/aux, /bus/03 or /bus/3. */
  path: (kind: PhysKind, n: number) => string;
  /** What each send has: level and on switch (X32), or a level alone (X Air). */
  sendLeaves: readonly ('on' | 'level')[];
  /** Every send is read again this often (/xremote pushes the changes in between). */
  sendsEveryMs: number;
}

interface Phys {
  name: string;
  color: number;
  on: boolean;     // mix/on: true = not muted
  fader?: number;  // dB, buses only
}

export abstract class XFamilyDriver extends OscDriver {
  private links: Partial<Record<PhysKind, boolean[]>> = {};
  private phys = new Map<string, Phys>(); // "ch:3", "aux:1", "bus:7"
  /** Each physical strip by its base path ("/ch/03" → ch 3). */
  private byPath = new Map<string, { kind: PhysKind; n: number }>();
  private lastRemote = 0;
  private lastProps = 0;
  private lastSends = 0;
  private rebuildQueued = false;
  /**
   * Sends the app switched on for the second channel of a linked pair ("ch:2|7"): if the pair is
   * unlinked at the desk, that channel is on its own and nobody asked for it to be heard.
   */
  private pairedSends = new Set<string>();

  constructor(host: DriverHost, kind: 'x32' | 'xair', opts: DriverOptions, protected shape: XFamilyShape) {
    super(host, kind, opts, {
      name: shape.name, port: shape.port, ping: '/xinfo', answers: ['/xinfo'],
      identify: (m) => parseXinfo(m.args, shape.fallbackModel),
      burst: 8, gapMs: 5, readyAfterMs: shape.readyAfterMs,
    });
    for (const k of shape.linked) this.links[k] = new Array<boolean>(shape.counts[k] / 2).fill(false);
    for (const k of ['ch', 'aux', 'bus'] as PhysKind[]) {
      for (let n = 1; n <= shape.counts[k]; n++) this.byPath.set(shape.path(k, n), { kind: k, n });
    }
    this.rebuild();
  }

  /** The strips the model really has (the X Air firmware answers for more): all of them by default. */
  protected get counts(): Counts {
    return this.shape.counts;
  }

  /** Writes one physical send (source strip `n` to bus `bus`), and notes it written. */
  protected abstract writeSend(kind: SrcKind, n: number, bus: number, on: boolean, db: number): void;
  /** A send the app had switched on goes off, its level kept. */
  protected abstract switchOff(kind: SrcKind, n: number, bus: number): void;
  /** A send as read from the console (one leaf of it), or null when this console does not use that leaf. */
  protected abstract readSend(src: string, bus: string, leaf: 'on' | 'level', v: number): SendState | null;

  protected sendPath(kind: SrcKind, n: number, bus: number) {
    return `${this.shape.path(kind, n)}/mix/${pad(bus)}`;
  }

  protected poll(now: number) {
    if (now - this.lastRemote >= 8000) this.remote(now);
    if (now - this.lastProps >= 60_000) this.readProps();
    if (now - this.lastSends >= this.shape.sendsEveryMs) this.readSends();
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

  private forEach(kinds: PhysKind[], fn: (base: string) => void) {
    for (const k of kinds) {
      for (let n = 1; n <= this.shape.counts[k]; n++) fn(this.shape.path(k, n));
    }
  }

  /** Links, names, colours, mutes, bus faders. */
  private readProps() {
    this.lastProps = Date.now();
    const l = this.link;
    if (!l) return;
    for (const k of this.shape.linked) {
      for (let p = 1; p < this.shape.counts[k]; p += 2) l.read(`/config/${k}link/${p}-${p + 1}`);
    }
    this.forEach(['bus'], (base) => {
      for (const p of ['config/name', 'config/color', 'mix/on', 'mix/fader']) l.read(`${base}/${p}`);
    });
    this.forEach(['ch', 'aux'], (base) => {
      for (const p of ['config/name', 'config/color', 'mix/on']) l.read(`${base}/${p}`);
    });
  }

  /** Every send of every source to every bus. */
  private readSends() {
    this.lastSends = Date.now();
    const l = this.link;
    if (!l) return;
    this.forEach(['ch', 'aux'], (base) => {
      for (let b = 1; b <= this.shape.counts.bus; b++) {
        for (const leaf of this.shape.sendLeaves) l.read(`${base}/mix/${pad(b)}/${leaf}`);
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
    let r = /^\/config\/(ch|aux|bus)link\/(\d+)-\d+$/.exec(a);
    if (r) {
      const kind = r[1] as PhysKind;
      const arr = this.links[kind];
      const v = nv();
      if (!arr || v === undefined) return;
      const k = (Number(r[2]) - 1) / 2;
      if (k >= arr.length || arr[k] === v >= 0.5) return;
      if (arr[k] && kind !== 'bus') this.unpair(kind, Number(r[2]) + 1);
      arr[k] = v >= 0.5;
      this.queueRebuild();
      return;
    }
    r = /^(.*)\/(config\/name|config\/color|mix\/on|mix\/fader)$/.exec(a);
    const strip = r && this.byPath.get(r[1]!);
    if (r && strip) {
      if (r[2] === 'mix/fader' && strip.kind !== 'bus') return; // a channel fader moving: not ours to show
      const p = this.physOf(physId(strip.kind, strip.n));
      const before = JSON.stringify(p);
      if (r[2] === 'config/name') p.name = strArg(m.args) ?? '';
      else if (r[2] === 'config/color') p.color = nv() ?? 0;
      else if (r[2] === 'mix/on') p.on = (nv() ?? 1) >= 0.5;
      else p.fader = x32ToDb(nv() ?? 0);
      if (JSON.stringify(p) !== before) this.queueRebuild();
      return;
    }
    r = /^(.*)\/mix\/(\d\d)\/(on|level)$/.exec(a);
    const from = r && this.byPath.get(r[1]!);
    if (r && from && from.kind !== 'bus') {
      const v = nv();
      const bus = Number(r[2]);
      if (v === undefined || bus < 1 || bus > this.shape.counts.bus) return;
      const src = physId(from.kind, from.n);
      const patch = this.readSend(src, physId('bus', bus), r[3] as 'on' | 'level', v);
      if (!patch) return;
      // Smaller models may leave the sends they do not have unanswered, or answer for more (the same
      // firmware): ready once each of theirs is in.
      const c = this.counts;
      if (from.n <= c[from.kind] && bus <= c.bus) this.answeredSend(a, (c.ch + c.aux) * c.bus * this.shape.sendLeaves.length);
      this.storeSend(src, physId('bus', bus), patch);
    }
  }

  protected queueRebuild() {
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
    const c = this.counts;
    this.topology = {
      sources: [...this.strips('ch', c.ch, 'Ch'), ...this.auxStrips(c.aux)],
      mixes: this.strips('bus', c.bus, 'Bus'),
    };
  }

  /** The aux inputs as sources: paired like channels by default. */
  protected auxStrips(count: number): Strip[] {
    return this.strips('aux', count, 'Aux');
  }

  /** The logical strips of one kind: a linked pair is one stereo strip named after either member. */
  protected strips(kind: PhysKind, count: number, label: string): Strip[] {
    const links = this.links[kind] ?? [];
    const out: Strip[] = [];
    for (let n = 1; n <= count; n++) {
      // A pair whose second member the model does not have is not a pair.
      const pair = links[Math.floor((n - 1) / 2)] && n + (n % 2) <= count;
      if (pair && n % 2 === 0) continue;
      const a = this.phys.get(physId(kind, n));
      const b = pair ? this.phys.get(physId(kind, n + 1)) : undefined;
      out.push(makeStrip(kind, n, pair ? `${label} ${n}-${n + 1}` : `${label} ${n}`, {
        members: pair ? [n, n + 1] : [n], name: a?.name || b?.name || '', color: x32Color(a?.color ?? 0), stereo: !!pair,
        muted: a ? !a.on : false, faderDb: kind === 'bus' ? a?.fader ?? null : null,
      }));
    }
    return out;
  }

  /** A physical strip as last read (name, colour, mute), if it was. */
  protected physical(kind: PhysKind, n: number) {
    return this.phys.get(physId(kind, n));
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
    for (const m of src.members) {
      this.writeSend(src.kind as SrcKind, m, bus, on, db);
      if (m !== src.members[0]) {
        const key = sendKey(physId(src.kind, m), String(bus));
        if (on) this.pairedSends.add(key);
        else this.pairedSends.delete(key);
      }
    }
  }

  setMixMute(mix: Strip, muted: boolean) {
    for (const m of mix.members) {
      this.write(`${this.shape.path('bus', m)}/mix/on`, [i(muted ? 0 : 1)]);
      this.physOf(physId('bus', m)).on = !muted;
    }
    this.queueRebuild();
  }

  setMixFader(mix: Strip, db: number) {
    const level = dbToX32(db);
    for (const m of mix.members) {
      this.write(`${this.shape.path('bus', m)}/mix/fader`, [f(level)]);
      this.physOf(physId('bus', m)).fader = x32ToDb(level); // as the console will report it
    }
    this.queueRebuild();
  }

  /**
   * A send level has 161 positions (an X32 fader 1024): two levels on the same position are the same
   * to the console, and a rounded read-back is not a change at the desk.
   */
  sameLevel(a: number, b: number): boolean {
    return sendStep(a) === sendStep(b);
  }

  /** A channel pair was unlinked at the desk: the second channel's sends the app had switched on go off. */
  private unpair(kind: SrcKind, even: number) {
    for (const key of [...this.pairedSends]) {
      const [src, bus] = key.split('|');
      if (src !== physId(kind, even)) continue;
      this.switchOff(kind, even, Number(bus));
      this.pairedSends.delete(key);
    }
  }
}
