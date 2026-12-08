import type { Strip, StripKind } from '../../shared/types.ts';
import { WING_COLORS } from '../../shared/colors.ts';
import { describe, f, i, s, type OscArg, type OscMessage } from '../osc.ts';
import { OscLink } from '../udp.ts';
import { Driver, sendKey, type DriverHost, type DriverOptions, type SendState } from './driver.ts';
import { parseDb, parseNodeDump } from './wingnode.ts';

// WING, WING Compact, WING Rack: OSC on UDP 2223.
// Paths are 1-based without padding: /ch/1/send/3/on, /ch/1/send/MX2/lvl (dB), /bus/4/busmono.
// Reading never takes the console's single OSC subscription unless the user asks for it
// (it would steal Companion's feedback): node dumps are polled instead, a few kB every few seconds.

const PORT = 2223;
const COUNTS: Record<StripKind, number> = { ch: 40, aux: 8, bus: 16, mtx: 8 };
const LABEL: Record<StripKind, string> = { ch: 'Ch', aux: 'Aux', bus: 'Bus', mtx: 'Mtx' };

const MODELS: [RegExp, string][] = [
  [/compact/i, 'WING Compact'],
  [/rack/i, 'WING Rack'],
  [/bk/i, 'WING BK'],
];

function argNum(args: OscArg[]): number | undefined {
  // Replies to a GET are ,sff (text, raw 0..1, value) or ,sfi; events are a single ,f or ,i.
  const last = args[args.length - 1];
  if (!last) return undefined;
  if (last.type === 'i' || last.type === 'f') return last.value;
  if (last.type === 's') {
    const v = last.value.trim();
    if (/^-?oo$/i.test(v)) return -144;
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function argStr(args: OscArg[]): string | undefined {
  const a = args[0];
  return a?.type === 's' ? a.value : undefined;
}

export class WingDriver extends Driver {
  private link: OscLink | null = null;
  private sends = new Map<string, SendState>();
  private ticker: ReturnType<typeof setInterval> | null = null;
  private lastReply = 0;
  private pingSent = 0;
  private lastPing = 0;
  private lastSends = 0;
  private lastProps = 0;
  private lastSub = 0;
  private dumps = new Set<string>();
  private readyTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(host: DriverHost, private opts: DriverOptions) {
    super(host, 'wing', opts.ip);
    const make = (kind: StripKind): Strip[] =>
      Array.from({ length: COUNTS[kind] }, (_, k) => ({
        id: `${kind}:${k + 1}`, kind, index: k + 1, members: [k + 1], label: `${LABEL[kind]} ${k + 1}`,
        name: '', color: null, stereo: kind === 'bus' || kind === 'mtx', muted: false, faderDb: null,
      }));
    this.topology = { sources: [...make('ch'), ...make('aux')], mixes: [...make('bus'), ...make('mtx')] };
  }

  start() {
    this.setInfo({ status: 'connecting', error: null });
    this.link = new OscLink(this.opts.ip, this.opts.port ?? PORT, (m) => this.onMessage(m), (e) => this.onError(e), 64, 1, this.opts.localAddress);
    this.host.log('info', `WING : connexion à ${this.opts.ip}:${PORT} (OSC)`);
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
    this.host.log('error', `WING : ${e.message}`);
  }

  private tick() {
    const now = Date.now();
    const online = this.info.status === 'online';
    if (now - this.lastPing >= 2000) {
      this.lastPing = now;
      this.pingSent = now;
      this.link?.now('/?');
    }
    if (online && now - this.lastReply > 6000) {
      this.setInfo({ status: 'lost', ready: false, rttMs: null });
      this.host.log('error', 'WING : la console ne répond plus');
    }
    if (!online) return;
    if (this.opts.wingSubscribe && now - this.lastSub >= 7000) {
      this.lastSub = now;
      this.link?.now('/*S');
    }
    const sub = this.opts.wingSubscribe;
    if (now - this.lastSends >= (sub ? 15000 : 3000)) {
      this.lastSends = now;
      this.readSends();
    }
    if (now - this.lastProps >= (sub ? 30000 : 6000)) {
      this.lastProps = now;
      this.readProps();
    }
  }

  refresh() {
    this.lastSends = this.lastProps = Date.now();
    this.dumps.clear();
    this.readProps();
    this.readSends();
    if (this.readyTimer) clearTimeout(this.readyTimer);
    // Ready once every send node answered, or after 4 s whatever happened.
    this.readyTimer = setTimeout(() => this.setInfo({ ready: true }), 4000);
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

  private onMessage(m: OscMessage) {
    const now = Date.now();
    this.lastReply = now;
    if (this.info.status !== 'online') {
      this.setInfo({ status: 'online', error: null });
      this.host.log('info', 'WING : console en ligne');
      this.link?.read('/?');
      this.refresh();
    }
    const a = m.address;
    if (a === '/?') {
      if (this.pingSent) this.setInfo({ rttMs: now - this.pingSent });
      this.pingSent = 0;
      const id = argStr(m.args);
      if (id?.startsWith('WING')) {
        const [, ip, name, model, , fw] = id.split(',');
        const pretty = MODELS.find(([re]) => re.test(model ?? ''))?.[1] ?? 'WING';
        this.setInfo({ ip: ip || this.opts.ip, name: name ?? '', model: pretty, firmware: fw ?? '' });
      }
      return;
    }
    if (a === '/*' || a.endsWith('*')) {
      const msg = argStr(m.args);
      if (msg && msg !== 'OK') this.host.log('error', `WING : ${a} ${msg}`);
      return;
    }
    let r = /^\/(ch|aux)\/(\d+)\/send$/.exec(a);
    if (r && m.args[0]?.type === 's') {
      const src = `${r[1]}:${r[2]}`;
      this.dumps.add(src);
      for (const [path, value] of parseNodeDump(m.args[0].value)) {
        if (path.length !== 2) continue;
        const mix = path[0]!.startsWith('MX') ? `mtx:${path[0]!.slice(2)}` : `bus:${path[0]}`;
        if (path[1] === 'on') this.applySend(src, mix, { on: value === '1' });
        else if (path[1] === 'lvl') this.applySend(src, mix, { db: parseDb(value) });
      }
      if (!this.info.ready && this.dumps.size >= this.topology.sources.length) this.setInfo({ ready: true });
      return;
    }
    r = /^\/(ch|aux)\/(\d+)\/send\/(MX\d+|\d+)\/(on|lvl)$/.exec(a);
    if (r) {
      const mix = r[3]!.startsWith('MX') ? `mtx:${r[3]!.slice(2)}` : `bus:${r[3]}`;
      const v = argNum(m.args);
      if (v === undefined) return;
      this.applySend(`${r[1]}:${r[2]}`, mix, r[4] === 'on' ? { on: v >= 0.5 } : { db: v });
      return;
    }
    r = /^\/(ch|aux|bus|mtx)\/(\d+)\/(name|col|mute|busmono|fdr|in\/set\/\$mode)$/.exec(a);
    if (r) {
      const id = `${r[1]}:${r[2]}`;
      const st = r[1] === 'ch' || r[1] === 'aux' ? this.source(id) : this.mix(id);
      switch (r[3]) {
        case 'name': this.patchStrip(st, { name: argStr(m.args) ?? '' }); break;
        case 'col': { const n = argNum(m.args); this.patchStrip(st, { color: n ? WING_COLORS[Math.round(n)] ?? null : null }); break; }
        case 'mute': { const n = argNum(m.args); if (n !== undefined) this.patchStrip(st, { muted: n >= 0.5 }); break; }
        case 'busmono': { const n = argNum(m.args); if (n !== undefined) this.patchStrip(st, { stereo: n < 0.5 }); break; }
        case 'fdr': { const n = argNum(m.args); if (n !== undefined) this.patchStrip(st, { faderDb: n }); break; }
        default: { const v = argStr(m.args); if (v) this.patchStrip(st, { stereo: v !== 'M' }); }
      }
    }
  }

  private applySend(src: string, mix: string, patch: SendState) {
    const key = sendKey(src, mix);
    const prev = this.sends.get(key) ?? {};
    const next = { ...prev, ...patch };
    const changedOn = patch.on !== undefined && prev.on !== patch.on;
    const changedDb = patch.db !== undefined && (prev.db === undefined || Math.abs(prev.db - patch.db) > 0.05);
    if (!changedOn && !changedDb) return;
    this.sends.set(key, next);
    if ((changedOn && prev.on !== undefined) || (changedDb && prev.db !== undefined)) {
      this.host.log('in', `${src} → ${mix} : ${next.on ? 'on' : 'off'} ${next.db !== undefined ? next.db.toFixed(1) + ' dB' : ''}`);
    }
    this.changed('sends');
  }

  getSend(src: Strip, mix: Strip): SendState {
    return this.sends.get(sendKey(src.id, mix.id)) ?? {};
  }

  private sendPath(src: Strip, mix: Strip) {
    return `${this.base(src)}/send/${mix.kind === 'mtx' ? 'MX' + mix.index : mix.index}`;
  }

  private write(address: string, args: OscArg[]) {
    this.link?.write(address, args);
    this.host.log('out', describe({ address, args }));
  }

  setSend(src: Strip, mix: Strip, on: boolean, db: number) {
    const p = this.sendPath(src, mix);
    if (on) this.write(`${p}/lvl`, [f(Math.max(-144, Math.min(10, db)))]);
    this.write(`${p}/on`, [i(on ? 1 : 0)]);
    const key = sendKey(src.id, mix.id);
    this.sends.set(key, { ...this.sends.get(key), on, ...(on ? { db } : {}) });
  }

  setMixMute(mix: Strip, muted: boolean) {
    this.write(`${this.base(mix)}/mute`, [i(muted ? 1 : 0)]);
    this.patchStrip(mix, { muted });
  }

  setMixFader(mix: Strip, db: number) {
    const v = Math.max(-144, Math.min(10, db));
    this.write(`${this.base(mix)}/fdr`, [f(v)]);
    this.patchStrip(mix, { faderDb: v });
  }

  prepareSend(src: Strip, mix: Strip) {
    this.write(`${this.sendPath(src, mix)}/mode`, [s('PRE')]);
  }
}
