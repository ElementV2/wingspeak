import type { Strip } from '../../shared/types.ts';
import { x32Color } from '../../shared/colors.ts';
import { describe, f, i, type OscArg, type OscMessage } from '../osc.ts';
import { OscLink } from '../udp.ts';
import { Driver, type DriverHost, type DriverOptions, type SendState } from './driver.ts';
import { dbToX32, x32ToDb } from './x32law.ts';

// X32 and M32 (full, Compact, Producer, Rack, Core): OSC on UDP 10023, two-digit paths.
//   /ch/01/mix/on          1 = channel on (unmuted)
//   /ch/01/mix/05/on       send 5 on/off,  /ch/01/mix/05/level 0..1 (x32law)
//   /config/buslink/5-6    buses 5 and 6 form one stereo mix, driven by the odd send
//   /config/chlink/1-2     channels 1 and 2 form one stereo source: both are written
// /xremote (renewed every < 10 s) makes the console push changes made elsewhere.
// Channels cannot feed matrices on X32: personal mixes are the 16 buses only.

const PORT = 10023;
const pad = (n: number) => String(n).padStart(2, '0');

type SrcKind = 'ch' | 'aux';
const SRC_PATH: Record<SrcKind, string> = { ch: 'ch', aux: 'auxin' };
const SRC_COUNT: Record<SrcKind, number> = { ch: 32, aux: 8 };

interface Phys {
  name: string;
  color: number;
  on: boolean;     // mix/on: true = not muted
  fader?: number;  // dB, buses only
}

const MODELS: Record<string, string> = {
  X32: 'X32', X32C: 'X32 Compact', X32P: 'X32 Producer', X32RACK: 'X32 Rack', X32CORE: 'X32 Core',
  M32: 'M32', M32C: 'M32C', M32R: 'M32R', M32LIVE: 'M32 Live',
};

export class X32Driver extends Driver {
  private link: OscLink | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private links = { ch: new Array<boolean>(16).fill(false), aux: new Array<boolean>(4).fill(false), bus: new Array<boolean>(8).fill(false) };
  private phys = new Map<string, Phys>(); // "ch:3", "aux:1", "bus:7"
  private sends = new Map<string, SendState>(); // "ch:3|7" physical channel → physical bus
  private lastReply = 0;
  private lastPing = 0;
  private pingSent = 0;
  private lastRemote = 0;
  private lastFull = 0;
  private sendReplies = 0;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private rebuildQueued = false;

  constructor(host: DriverHost, private opts: DriverOptions) {
    super(host, 'x32', opts.ip);
    this.rebuild();
  }

  start() {
    this.setInfo({ status: 'connecting', error: null });
    this.link = new OscLink(this.opts.ip, this.opts.port ?? PORT, (m) => this.onMessage(m), (e) => this.onError(e), 8, 5, this.opts.localAddress);
    this.host.log('info', `X32/M32 : connexion à ${this.opts.ip}:${PORT} (OSC)`);
    this.ticker = setInterval(() => this.tick(), 250);
    this.tick();
  }

  stop() {
    if (this.ticker) clearInterval(this.ticker);
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.link?.close();
    this.link = null;
    this.setInfo({ status: 'off', ready: false });
  }

  private onError(e: Error) {
    this.setInfo({ error: e.message });
    this.host.log('error', `X32 : ${e.message}`);
  }

  private tick() {
    const now = Date.now();
    if (now - this.lastPing >= 2000) {
      this.lastPing = now;
      this.pingSent = now;
      this.link?.now('/xinfo');
    }
    const online = this.info.status === 'online';
    if (online && now - this.lastReply > 6000) {
      this.setInfo({ status: 'lost', ready: false, rttMs: null });
      this.host.log('error', 'X32 : la console ne répond plus');
    }
    if (!online) return;
    if (now - this.lastRemote >= 8000) {
      this.lastRemote = now;
      this.link?.now('/xremote');
    }
    if (now - this.lastFull >= 60000) this.readAll();
  }

  refresh() {
    this.sendReplies = 0;
    this.readAll();
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = setTimeout(() => this.setInfo({ ready: true }), 6000);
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

  private onMessage(m: OscMessage) {
    const now = Date.now();
    this.lastReply = now;
    if (this.info.status !== 'online') {
      this.setInfo({ status: 'online', error: null });
      this.host.log('info', 'X32 : console en ligne');
      this.lastRemote = now;
      this.link?.now('/xremote');
      this.refresh();
    }
    const a = m.address;
    const sv = (k: number) => (m.args[k]?.type === 's' ? (m.args[k].value as string) : '');
    const nv = (k = 0) => {
      const x = m.args[k];
      return x && (x.type === 'i' || x.type === 'f') ? x.value : undefined;
    };
    if (a === '/xinfo' || a === '/info') {
      if (this.pingSent && a === '/xinfo') this.setInfo({ rttMs: now - this.pingSent });
      this.pingSent = 0;
      if (a === '/xinfo') {
        const model = sv(2).toUpperCase();
        this.setInfo({ ip: sv(0) || this.opts.ip, name: sv(1), model: MODELS[model] ?? (model || 'X32'), firmware: sv(3) });
      }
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
      const p = this.physOf(`${kind}:${Number(r[2])}`);
      const before = JSON.stringify(p);
      if (r[3] === 'config/name') p.name = sv(0);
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
      const key = `${r[1] === 'auxin' ? 'aux' : 'ch'}:${Number(r[2])}|${Number(r[3])}`;
      const prev = this.sends.get(key) ?? {};
      const next: SendState = r[4] === 'on' ? { ...prev, on: v >= 0.5 } : { ...prev, db: x32ToDb(v) };
      this.sendReplies++;
      if (!this.info.ready && this.sendReplies >= 40 * 16 * 2) this.setInfo({ ready: true });
      if (next.on === prev.on && (next.db === prev.db || (prev.db !== undefined && next.db !== undefined && Math.abs(prev.db - next.db) < 0.05))) return;
      this.sends.set(key, next);
      if ((r[4] === 'on' && prev.on !== undefined) || (r[4] === 'level' && prev.db !== undefined)) {
        this.host.log('in', describe(m));
      }
      this.changed('sends');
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
        const a = this.phys.get(`${kind}:${n}`);
        const b = pair ? this.phys.get(`${kind}:${n + 1}`) : undefined;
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
    const states = src.members.map((m) => this.sends.get(`${src.kind}:${m}|${bus}`));
    const first = states[0] ?? {};
    const on = states.every((st) => st?.on !== undefined) ? states.every((st) => st!.on) : undefined;
    return { on, db: first.db };
  }

  private write(address: string, args: OscArg[]) {
    this.link?.write(address, args);
    this.host.log('out', describe({ address, args }));
  }

  setSend(src: Strip, mix: Strip, on: boolean, db: number) {
    // A linked bus pair is fed by its odd send; a linked channel pair needs both channels written.
    const bus = mix.members[0]!;
    for (const m of src.members) {
      const p = `/${SRC_PATH[src.kind as SrcKind]}/${pad(m)}/mix/${pad(bus)}`;
      if (on) this.write(`${p}/level`, [f(dbToX32(db))]);
      this.write(`${p}/on`, [i(on ? 1 : 0)]);
      const key = `${src.kind}:${m}|${bus}`;
      this.sends.set(key, { ...this.sends.get(key), on, ...(on ? { db } : {}) });
    }
  }

  setMixMute(mix: Strip, muted: boolean) {
    for (const m of mix.members) {
      this.write(`/bus/${pad(m)}/mix/on`, [i(muted ? 0 : 1)]);
      this.physOf(`bus:${m}`).on = !muted;
    }
    this.queueRebuild();
  }

  setMixFader(mix: Strip, db: number) {
    for (const m of mix.members) {
      this.write(`/bus/${pad(m)}/mix/fader`, [f(dbToX32(db))]);
      this.physOf(`bus:${m}`).fader = db;
    }
    this.queueRebuild();
  }

  prepareSend(src: Strip, mix: Strip) {
    // The tap of a send pair lives on the odd send: 0 IN, 1 PREEQ, 2 POSTEQ, 3 PRE, 4 POST, 5 GRP.
    const odd = mix.members[0]! % 2 === 1 ? mix.members[0]! : mix.members[0]! - 1;
    for (const m of src.members) this.write(`/${SRC_PATH[src.kind as SrcKind]}/${pad(m)}/mix/${pad(odd)}/type`, [i(3)]);
  }
}
