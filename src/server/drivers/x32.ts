import type { Strip } from '../../shared/types.ts';
import { x32Color } from '../../shared/colors.ts';
import { f, i, numArg, strArg, type OscMessage } from '../osc.ts';
import { sendKey, type DriverHost, type DriverOptions, type SendState } from './driver.ts';
import { parseXinfo } from './identity.ts';
import { OscDriver } from './oscdriver.ts';
import { dbToX32, x32ToDb } from './x32law.ts';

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
  private lastFull = 0;
  private sendReplies = 0;
  private rebuildQueued = false;

  constructor(host: DriverHost, opts: DriverOptions) {
    super(host, 'x32', opts, { name: 'X32/M32', port: 10023, ping: '/xinfo', burst: 8, gapMs: 5, readyAfterMs: 6000 });
    this.rebuild();
  }

  protected poll(now: number) {
    if (now - this.lastRemote >= 8000) this.remote(now);
    if (now - this.lastFull >= 60000) this.readAll();
  }

  /** Asks the console to push changes made elsewhere for the next 10 s. */
  private remote(now: number) {
    this.lastRemote = now;
    this.link?.now('/xremote');
  }

  protected onOnline(now: number) {
    this.remote(now);
  }

  refresh() {
    this.sendReplies = 0;
    this.readAll();
    this.armReady();
  }

  private readAll() {
    this.lastFull = Date.now();
    const l = this.link;
    if (!l) return;
    for (let k = 1; k <= 31; k += 2) l.read(`/config/chlink/${k}-${k + 1}`);
    for (let k = 1; k <= 7; k += 2) l.read(`/config/auxlink/${k}-${k + 1}`);
    for (let k = 1; k <= 15; k += 2) l.read(`/config/buslink/${k}-${k + 1}`);
    for (let b = 1; b <= 16; b++) {
      for (const p of ['config/name', 'config/color', 'mix/on', 'mix/fader']) l.read(`/bus/${pad(b)}/${p}`);
    }
    for (const kind of ['ch', 'aux'] as SrcKind[]) {
      for (let n = 1; n <= SRC_COUNT[kind]; n++) {
        const base = `/${SRC_PATH[kind]}/${pad(n)}`;
        l.read(`${base}/config/name`);
        l.read(`${base}/config/color`);
        l.read(`${base}/mix/on`);
        for (let b = 1; b <= 16; b++) {
          l.read(`${base}/mix/${pad(b)}/on`);
          l.read(`${base}/mix/${pad(b)}/level`);
        }
      }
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
    if (a === '/xinfo') {
      const id = parseXinfo(m.args);
      this.setInfo({ ...id, ip: id.ip || this.opts.ip });
      return;
    }
    let r = /^\/config\/(chlink|auxlink|buslink)\/(\d+)-\d+$/.exec(a);
    if (r) {
      const v = nv();
      if (v === undefined) return;
      const arr = r[1] === 'chlink' ? this.links.ch : r[1] === 'auxlink' ? this.links.aux : this.links.bus;
      const k = (Number(r[2]) - 1) / 2;
      if (arr[k] !== v >= 0.5) {
        arr[k] = v >= 0.5;
        this.queueRebuild();
      }
      return;
    }
    r = /^\/(ch|auxin|bus)\/(\d\d)\/(config\/name|config\/color|mix\/on|mix\/fader)$/.exec(a);
    if (r) {
      const kind = r[1] === 'auxin' ? 'aux' : r[1]!;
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
      this.sendReplies++;
      if (!this.info.ready && this.sendReplies >= 40 * 16 * 2) this.setInfo({ ready: true });
      this.storeSend(physId(r[1] === 'auxin' ? 'aux' : 'ch', Number(r[2])), physId('bus', Number(r[3])), r[4] === 'on' ? { on: v >= 0.5 } : { db: x32ToDb(v) });
    }
  }

  private queueRebuild() {
    if (this.rebuildQueued) return;
    this.rebuildQueued = true;
    queueMicrotask(() => {
      this.rebuildQueued = false;
      this.rebuild();
      this.changed('topology');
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
        out.push({
          id: `${kind}:${n}`, kind, index: n, members,
          label: pair ? `${label} ${n}-${n + 1}` : `${label} ${n}`,
          name, color: x32Color(a?.color ?? 0), stereo: !!pair,
          muted: a ? !a.on : false,
          faderDb: kind === 'bus' ? a?.fader ?? null : null,
        });
      }
      return out;
    };
    this.topology = {
      sources: [...strips('ch', 32, this.links.ch, 'Ch'), ...strips('aux', 8, this.links.aux, 'Aux')],
      mixes: strips('bus', 16, this.links.bus, 'Bus'),
    };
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
      const p = `/${SRC_PATH[src.kind as SrcKind]}/${pad(m)}/mix/${pad(bus)}`;
      if (on) this.write(`${p}/level`, [f(dbToX32(db))]);
      this.write(`${p}/on`, [i(on ? 1 : 0)]);
      this.noteWritten(physId(src.kind, m), physId('bus', bus), on, db);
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
    for (const m of mix.members) {
      this.write(`/bus/${pad(m)}/mix/fader`, [f(dbToX32(db))]);
      this.physOf(physId('bus', m)).fader = db;
    }
    this.queueRebuild();
  }

  prepareSend(src: Strip, mix: Strip) {
    // The tap of a send pair lives on the odd send: 0 IN, 1 PREEQ, 2 POSTEQ, 3 PRE, 4 POST, 5 GRP.
    const odd = mix.members[0]! % 2 === 1 ? mix.members[0]! : mix.members[0]! - 1;
    for (const m of src.members) this.write(`/${SRC_PATH[src.kind as SrcKind]}/${pad(m)}/mix/${pad(odd)}/type`, [i(3)]);
  }
}
