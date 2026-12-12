import { MIN_DB, type ConsoleInfo, type Strip } from '../../shared/types.ts';
import { x32Color } from '../../shared/colors.ts';
import { f, i, numArg, strArg, type OscMessage } from '../osc.ts';
import { makeStrip, sendKey, type DriverHost, type DriverOptions, type SendState } from './driver.ts';
import { parseXinfo } from './identity.ts';
import { OscDriver } from './oscdriver.ts';
import { dbToX32, dbToX32Send, sendStep, x32ToDb } from './x32law.ts';

// X Air (Behringer XR12, XR16, XR18, X18) and Midas MR (MR12, MR18): OSC on UDP 10024, the X32
// dialect with its own paths (as the Companion "Behringer/Midas: XR/MR" module and xair-api use them):
//   /ch/01 … /ch/16           channels, two digits;  /rtn/aux   the stereo USB (XR12/16) or aux in 17-18 (X18/XR18)
//   /bus/1 … /bus/6           buses, ONE digit (XR16: 4 buses, XR12: 2)
//   /ch/01/mix/03/level       send to bus 3, 0..1 on the X32 law (161 steps); /mix/07 … /mix/10 feed the FX
//   /ch/01/mix/on             1 = channel on (unmuted); /bus/1/mix/on, /bus/1/mix/fader
//   /ch/01/mix/03/tap         send tap, one per send: 0 IN, 1 PREEQ, 2 POSTEQ, 3 PRE, 4 POST, 5 GRP
//   /config/chlink/1-2 … 15-16, /config/buslink/1-2, 3-4, 5-6: 1 = linked pair, driven by the odd member
// There is no on/off per send: a send the app switches off goes to −∞ and the driver remembers the level
// it should have, to give it back when the send comes on again.
// /xremote (renewed every < 10 s) makes the console push changes made elsewhere.

const pad = (n: number) => String(n).padStart(2, '0');
const physId = (kind: string, n: number) => `${kind}:${n}`;

/** The X Air firmware is shared by every model and answers for 16 channels and 6 buses: what the model really has. */
const MODELS: [RegExp, { ch: number; bus: number }][] = [
  [/18/, { ch: 16, bus: 6 }],  // XR18, X18, MR18
  [/XR16/i, { ch: 16, bus: 4 }],
  [/12/, { ch: 12, bus: 2 }],  // XR12, MR12
];
const MAX_CH = 16;
const MAX_BUS = 6;

export function xairCounts(model: string): { ch: number; bus: number } {
  return MODELS.find(([re]) => re.test(model))?.[1] ?? { ch: MAX_CH, bus: MAX_BUS };
}

/** A source strip's path: "ch:3" → /ch/03, the stereo aux → /rtn/aux. */
function srcPath(kind: string, n: number) {
  return kind === 'aux' ? '/rtn/aux' : `/ch/${pad(n)}`;
}

interface Phys {
  name: string;
  color: number;
  on: boolean;
  fader?: number;
}

/** What the app last asked of a send: needed because the console only knows a level. */
interface Intent {
  on: boolean;
  db: number;
}

export class XAirDriver extends OscDriver {
  private links = { ch: new Array<boolean>(8).fill(false), bus: new Array<boolean>(3).fill(false) };
  private phys = new Map<string, Phys>();
  private intent = new Map<string, Intent>(); // by sendKey(physical source, physical bus)
  private pairedSends = new Set<string>();
  private lastRemote = 0;
  private lastProps = 0;
  private lastSends = 0;
  private rebuildQueued = false;

  constructor(host: DriverHost, opts: DriverOptions) {
    super(host, 'xair', opts, {
      name: 'X Air', port: 10024, ping: '/xinfo', answers: ['/xinfo'], identify: (m) => parseXinfo(m.args, 'X Air'),
      burst: 8, gapMs: 5, readyAfterMs: 4000,
    });
    this.rebuild();
  }

  /** The model sets how many channels and buses there are: rebuilt when it is known. */
  protected setInfo(patch: Partial<ConsoleInfo>) {
    const model = this.info.model;
    super.setInfo(patch);
    if (this.info.model !== model) this.queueRebuild();
  }

  private get counts() {
    return xairCounts(this.info.model);
  }

  protected poll(now: number) {
    if (now - this.lastRemote >= 8000) this.remote(now);
    if (now - this.lastProps >= 60_000) this.readProps();
    if (now - this.lastSends >= 120_000) this.readSends();
  }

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

  /** Links, names, colours, mutes, bus faders, and where the send tap lives. */
  private readProps() {
    this.lastProps = Date.now();
    const l = this.link;
    if (!l) return;
    for (let k = 1; k <= MAX_CH - 1; k += 2) l.read(`/config/chlink/${k}-${k + 1}`);
    for (let k = 1; k <= MAX_BUS - 1; k += 2) l.read(`/config/buslink/${k}-${k + 1}`);
    for (let b = 1; b <= MAX_BUS; b++) {
      for (const p of ['config/name', 'config/color', 'mix/on', 'mix/fader']) l.read(`/bus/${b}/${p}`);
    }
    for (let n = 1; n <= MAX_CH; n++) {
      for (const p of ['config/name', 'config/color', 'mix/on']) l.read(`/ch/${pad(n)}/${p}`);
    }
    for (const p of ['config/name', 'config/color', 'mix/on']) l.read(`/rtn/aux/${p}`);
  }

  /** Every send of every source to every bus: 102 queries (/xremote pushes the changes in between). */
  private readSends() {
    this.lastSends = Date.now();
    const l = this.link;
    if (!l) return;
    for (let n = 1; n <= MAX_CH + 1; n++) {
      const base = n > MAX_CH ? '/rtn/aux' : `/ch/${pad(n)}`;
      for (let b = 1; b <= MAX_BUS; b++) l.read(`${base}/mix/${pad(b)}/level`);
    }
  }

  private physOf(key: string): Phys {
    let p = this.phys.get(key);
    if (!p) this.phys.set(key, (p = { name: '', color: 0, on: true }));
    return p;
  }

  protected handle(m: OscMessage) {
    const a = m.address;
    const nv = () => numArg(m.args);
    let r = /^\/config\/(chlink|buslink)\/(\d+)-\d+$/.exec(a);
    if (r) {
      const v = nv();
      if (v === undefined) return;
      const arr = r[1] === 'chlink' ? this.links.ch : this.links.bus;
      const k = (Number(r[2]) - 1) / 2;
      if (k >= arr.length || arr[k] === v >= 0.5) return;
      if (arr[k] && r[1] === 'chlink') this.unpair(Number(r[2]) + 1);
      arr[k] = v >= 0.5;
      this.queueRebuild();
      return;
    }
    r = /^\/(?:ch\/(\d\d)|rtn\/aux|bus\/(\d))\/(config\/name|config\/color|mix\/on|mix\/fader)$/.exec(a);
    if (r) {
      const id = r[1] ? physId('ch', Number(r[1])) : r[2] ? physId('bus', Number(r[2])) : physId('aux', 1);
      if (r[3] === 'mix/fader' && !r[2]) return; // a channel fader moving: not ours to show
      const p = this.physOf(id);
      const before = JSON.stringify(p);
      if (r[3] === 'config/name') p.name = strArg(m.args) ?? '';
      else if (r[3] === 'config/color') p.color = nv() ?? 0;
      else if (r[3] === 'mix/on') p.on = (nv() ?? 1) >= 0.5;
      else p.fader = x32ToDb(nv() ?? 0);
      if (JSON.stringify(p) !== before) this.queueRebuild();
      return;
    }
    r = /^\/(?:ch\/(\d\d)|rtn\/aux)\/mix\/(\d\d)\/level$/.exec(a);
    if (r) {
      const v = nv();
      const bus = Number(r[2]);
      if (v === undefined || bus < 1 || bus > MAX_BUS) return;
      const src = r[1] ? physId('ch', Number(r[1])) : physId('aux', 1);
      // Smaller models may leave the sends they do not have unanswered, or answer for more (the same
      // firmware): ready once each of theirs is in.
      const { ch, bus: buses } = this.counts;
      if ((!r[1] || Number(r[1]) <= ch) && bus <= buses) this.answeredSend(a, (ch + 1) * buses);
      this.storeSend(src, physId('bus', bus), this.stateOf(sendKey(src, physId('bus', bus)), x32ToDb(v)));
    }
  }

  /**
   * A send as the app sees it, from the level the console has: above −∞ it is on; at −∞ it is off,
   * at the level the app keeps for it (or on, if the app asked for it on at −∞).
   */
  private stateOf(key: string, db: number): SendState {
    const want = this.intent.get(key);
    if (db > -90) return { on: true, db };
    if (want?.on && !(want.db > -90)) return { on: true, db: want.db };
    return { on: false, db: want?.db ?? MIN_DB };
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

  private rebuild() {
    const { ch, bus } = this.counts;
    const strips = (kind: 'ch' | 'bus', count: number, links: boolean[], label: string): Strip[] => {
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
    };
    const aux = this.phys.get(physId('aux', 1));
    this.topology = {
      sources: [...strips('ch', ch, this.links.ch, 'Ch'), makeStrip('aux', 1, 'Aux / USB', {
        name: aux?.name ?? '', color: x32Color(aux?.color ?? 0), stereo: true, muted: aux ? !aux.on : false,
      })],
      mixes: strips('bus', bus, this.links.bus, 'Bus'),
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
    // On the send's own 161 positions: a level so low it falls on the first one (−∞) stays "on" at −∞,
    // as the console will read it back, instead of looking like a send that refused to open.
    const level = on ? dbToX32Send(db) : 0;
    for (const m of src.members) {
      const s = physId(src.kind, m);
      const key = sendKey(s, physId('bus', bus));
      const p = `${srcPath(src.kind, m)}/mix/${pad(bus)}/level`;
      this.intent.set(key, { on, db: on ? (level > 0 ? x32ToDb(level) : MIN_DB) : db });
      this.write(p, [f(level)]);
      const st = this.stateOf(key, x32ToDb(level));
      this.noteWritten(s, physId('bus', bus), st.on!, st.db!);
      this.verifyLater([p]);
      if (m !== src.members[0]) {
        const k = sendKey(s, String(bus));
        if (on) this.pairedSends.add(k);
        else this.pairedSends.delete(k);
      }
    }
  }

  setMixMute(mix: Strip, muted: boolean) {
    for (const m of mix.members) {
      this.write(`/bus/${m}/mix/on`, [i(muted ? 0 : 1)]);
      this.physOf(physId('bus', m)).on = !muted;
    }
    this.queueRebuild();
  }

  setMixFader(mix: Strip, db: number) {
    const level = dbToX32(db);
    for (const m of mix.members) {
      this.write(`/bus/${m}/mix/fader`, [f(level)]);
      this.physOf(physId('bus', m)).fader = x32ToDb(level);
    }
    this.queueRebuild();
  }

  /** A send level has 161 positions, as on the X32. */
  sameLevel(a: number, b: number): boolean {
    return sendStep(a) === sendStep(b);
  }

  /** A channel pair was unlinked at the desk: the second channel's sends the app had switched on go to −∞. */
  private unpair(even: number) {
    for (const key of [...this.pairedSends]) {
      const [src, bus] = key.split('|');
      if (src !== physId('ch', even)) continue;
      const busId = physId('bus', Number(bus));
      const k = sendKey(src, busId);
      this.intent.set(k, { on: false, db: this.intent.get(k)?.db ?? MIN_DB });
      const p = `/ch/${pad(even)}/mix/${pad(Number(bus))}/level`;
      this.write(p, [f(0)]);
      this.noteWritten(src, busId, false, this.intent.get(k)!.db);
      this.verifyLater([p]);
      this.pairedSends.delete(key);
    }
  }

  /** Each send has its own tap on an X Air (3 = PRE): setting one changes no other mix. */
  prepareSend(src: Strip, mix: Strip) {
    for (const m of src.members) this.write(`${srcPath(src.kind, m)}/mix/${pad(mix.members[0]!)}/tap`, [i(3)]);
  }
}
