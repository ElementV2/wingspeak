import { MIN_DB, type SimModel, type Strip, type StripKind } from '../../shared/types.ts';
import { WING_COLORS, x32Color } from '../../shared/colors.ts';
import { Driver, makeStrip, pairedBus, sendKey, type DriverHost, type SendState } from './driver.ts';

// A console in memory, shaped like a WING or an X32, to build and demo without hardware.

const CREW = ['Réal', 'Cadreur 1', 'Cadreur 2', 'Cadreur 3', 'Cadreur 4', 'Truquiste', 'Son', 'Lumière',
  'Plateau', 'Scripte', 'Présentateur', 'Invité 1', 'Invité 2', 'Producteur'];

export class SimDriver extends Driver {
  private sends = new Map<string, SendState>();
  private timers: ReturnType<typeof setTimeout>[] = [];

  /** Online `startMs` after start(), ready as long again after (tests: 0). */
  constructor(host: DriverHost, private model: SimModel, private startMs = 250) {
    super(host, 'sim', '127.0.0.1');
    const wing = model === 'wing';
    const color = (k: number) => (wing ? WING_COLORS[(k % 12) + 1]! : x32Color((k % 7) + 1));
    const make = (kind: StripKind, count: number, label: string, named: (n: number) => string, stereo: (n: number) => boolean): Strip[] => {
      const out: Strip[] = [];
      for (let n = 1; n <= count; n++) {
        const st = stereo(n);
        if (!wing && st && n % 2 === 0) continue; // X32: a linked pair is one strip
        const pair = !wing && st;
        out.push(makeStrip(kind, n, pair ? `${label} ${n}-${n + 1}` : `${label} ${n}`, {
          members: pair ? [n, n + 1] : [n],
          name: named(n), color: named(n) ? color(n) : null, stereo: st,
          faderDb: kind === 'bus' || kind === 'mtx' ? 0 : null,
        }));
      }
      return out;
    };
    const crew = (n: number) => CREW[n - 1] ?? '';
    const ear = (n: number) => (CREW[n - 1] ? `Ear ${CREW[n - 1]}` : '');
    if (wing) {
      this.topology = {
        sources: [...make('ch', 40, 'Ch', (n) => (n === 15 ? 'Talkback' : n === 16 ? 'Playback' : crew(n)), (n) => n === 16),
          ...make('aux', 8, 'Aux', (n) => (n === 1 ? 'Musique' : ''), (n) => n === 1)],
        mixes: [...make('bus', 16, 'Bus', ear, (n) => n === 1 || n === 11 || n === 12),
          ...make('mtx', 8, 'Mtx', (n) => (n === 1 ? 'Enregistreur' : ''), () => true)],
      };
    } else if (model === 'xair') {
      // XR18: 16 channels, the stereo aux in 17-18, 6 buses (5-6 linked).
      this.topology = {
        sources: [...make('ch', 16, 'Ch', (n) => (n === 15 ? 'Talkback' : crew(n)), () => false),
          makeStrip('aux', 1, 'Aux / USB', { name: 'Musique', color: color(1), stereo: true })],
        mixes: make('bus', 6, 'Bus', (n) => (n === 5 ? 'Enregistreur' : ear(n)), (n) => n >= 5),
      };
    } else {
      this.topology = {
        sources: [...make('ch', 32, 'Ch', (n) => (n === 15 ? 'Talkback' : n === 31 ? 'Playback' : crew(n)), (n) => n >= 31),
          ...make('aux', 8, 'Aux', (n) => (n === 1 ? 'Musique' : ''), (n) => n <= 2)],
        mixes: make('bus', 16, 'Bus', (n) => (n === 15 ? 'Enregistreur' : ear(n)), (n) => n >= 15),
      };
    }
  }

  start() {
    this.setInfo({ status: 'connecting', error: null });
    const look = { wing: ['WING', 'WING Compact (simulée)', '3.1.0'], x32: ['X32', 'X32 (simulée)', '4.06'], xair: ['XR18', 'XR18 (simulée)', '1.22'] }[this.model];
    this.host.log('info', `Simulateur ${look[0]} démarré`);
    this.timers.push(setTimeout(() => {
      this.setInfo({ status: 'online', model: look[1], name: 'Simulateur', firmware: look[2], rttMs: 1 });
      this.changed('topology');
    }, this.startMs));
    this.timers.push(setTimeout(() => this.setInfo({ ready: true }), this.startMs * 2));
  }

  stop() {
    this.timers.forEach(clearTimeout);
    this.timers.length = 0;
    this.setInfo({ status: 'off', ready: false });
    this.dispose();
  }

  getSend(src: Strip, mix: Strip): SendState {
    return this.sends.get(sendKey(src.id, mix.id)) ?? { on: false, db: MIN_DB };
  }

  setSend(src: Strip, mix: Strip, on: boolean, db: number) {
    const key = sendKey(src.id, mix.id);
    this.sends.set(key, { on, db });
    this.host.log('out', `${src.label} → ${mix.label} : ${on ? 'on' : 'off'} ${db.toFixed(1)} dB`);
    this.changed('sends');
  }

  setMixMute(mix: Strip, muted: boolean) {
    this.host.log('out', `${mix.label} : ${muted ? 'mute' : 'unmute'}`);
    this.patchStrip(mix, { muted });
  }

  setMixFader(mix: Strip, db: number) {
    this.host.log('out', `${mix.label} fader ${db.toFixed(1)} dB`);
    this.patchStrip(mix, { faderDb: db });
  }

  /** Shaped like the console it plays: an X32 shares the tap of a pair of buses. */
  tapNeighbour(mix: Strip): Strip | undefined {
    return this.model === 'x32' ? pairedBus(this.topology.mixes, mix) : undefined;
  }

  prepareSend(src: Strip, mix: Strip) {
    this.host.log('out', `${src.label} → ${mix.label} : PRE`);
  }

  /** Test hook: someone changes a send on the desk. */
  deskChange(srcId: string, mixId: string, on: boolean) {
    const key = sendKey(srcId, mixId);
    this.sends.set(key, { ...this.sends.get(key), on });
    this.host.log('in', `${srcId} → ${mixId} : ${on ? 'on' : 'off'} (console)`);
    this.changed('sends');
  }
}
