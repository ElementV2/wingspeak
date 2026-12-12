import { MIN_DB, type ConsoleInfo, type Strip } from '../../shared/types.ts';
import { x32Color } from '../../shared/colors.ts';
import { f, i } from '../osc.ts';
import { makeStrip, sendKey, type DriverHost, type DriverOptions, type SendState } from './driver.ts';
import { pad, physId, XFamilyDriver, type Counts, type SrcKind } from './xfamily.ts';
import { dbToX32Send, x32ToDb } from './x32law.ts';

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

/** What the app last asked of a send: needed because the console only knows a level. */
interface Intent {
  on: boolean;
  db: number;
}

export class XAirDriver extends XFamilyDriver {
  private intent = new Map<string, Intent>(); // by sendKey(physical source, physical bus)

  constructor(host: DriverHost, opts: DriverOptions) {
    super(host, 'xair', opts, {
      name: 'X Air', fallbackModel: 'X Air', port: 10024, readyAfterMs: 4000,
      counts: { ch: MAX_CH, aux: 1, bus: MAX_BUS }, linked: ['ch', 'bus'],
      // A source strip's path: "ch:3" → /ch/03, the stereo aux → /rtn/aux; buses take one digit.
      path: (kind, n) => (kind === 'aux' ? '/rtn/aux' : kind === 'bus' ? `/bus/${n}` : `/ch/${pad(n)}`),
      // 102 queries: read in full every 2 minutes.
      sendLeaves: ['level'], sendsEveryMs: 120_000,
    });
  }

  /** The model sets how many channels and buses there are: rebuilt when it is known. */
  protected setInfo(patch: Partial<ConsoleInfo>) {
    const model = this.info.model;
    super.setInfo(patch);
    if (this.info.model !== model) this.queueRebuild();
  }

  protected get counts(): Counts {
    return { ...xairCounts(this.info.model), aux: 1 };
  }

  /** The stereo USB / aux in is one source, whatever links say. */
  protected auxStrips(): Strip[] {
    const aux = this.physical('aux', 1);
    return [makeStrip('aux', 1, 'Aux / USB', {
      name: aux?.name ?? '', color: x32Color(aux?.color ?? 0), stereo: true, muted: aux ? !aux.on : false,
    })];
  }

  protected readSend(src: string, bus: string, leaf: 'on' | 'level', v: number): SendState | null {
    return leaf === 'level' ? this.stateOf(sendKey(src, bus), x32ToDb(v)) : null;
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

  protected writeSend(kind: SrcKind, n: number, bus: number, on: boolean, db: number) {
    // On the send's own 161 positions: a level so low it falls on the first one (−∞) stays "on" at −∞,
    // as the console will read it back, instead of looking like a send that refused to open.
    const level = on ? dbToX32Send(db) : 0;
    const s = physId(kind, n);
    const key = sendKey(s, physId('bus', bus));
    const p = `${this.sendPath(kind, n, bus)}/level`;
    this.intent.set(key, { on, db: on ? (level > 0 ? x32ToDb(level) : MIN_DB) : db });
    this.write(p, [f(level)]);
    const st = this.stateOf(key, x32ToDb(level));
    this.noteWritten(s, physId('bus', bus), st.on!, st.db!);
    this.verifyLater([p]);
  }

  /** Goes to −∞, the level the app keeps for it unchanged. */
  protected switchOff(kind: SrcKind, n: number, bus: number) {
    this.writeSend(kind, n, bus, false, this.intent.get(sendKey(physId(kind, n), physId('bus', bus)))?.db ?? MIN_DB);
  }

  /** Each send has its own tap on an X Air (3 = PRE): setting one changes no other mix. */
  prepareSend(src: Strip, mix: Strip) {
    for (const m of src.members) this.write(`${this.sendPath(src.kind as SrcKind, m, mix.members[0]!)}/tap`, [i(3)]);
  }
}
