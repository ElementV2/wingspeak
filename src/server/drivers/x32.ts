import { MIN_DB, type Strip } from '../../shared/types.ts';
import { f, i } from '../osc.ts';
import { pairedBus, sendKey, type DriverHost, type DriverOptions, type SendState } from './driver.ts';
import { pad, physId, XFamilyDriver, type PhysKind, type SrcKind } from './xfamily.ts';
import { dbToX32Send, x32ToDb } from './x32law.ts';

// X32 and M32 (full, Compact, Producer, Rack, Core): OSC on UDP 10023, two-digit paths.
//   /ch/01/mix/on          1 = channel on (unmuted)
//   /ch/01/mix/05/on       send 5 on/off,  /ch/01/mix/05/level 0..1 (x32law)
//   /config/buslink/5-6    buses 5 and 6 form one stereo mix, driven by the odd send
//   /config/chlink/1-2     channels 1 and 2 form one stereo source: both are written
// /xremote (renewed every < 10 s) makes the console push changes made elsewhere.
// Channels cannot feed matrices on X32: personal mixes are the 16 buses only.

const PATH: Record<PhysKind, string> = { ch: 'ch', aux: 'auxin', bus: 'bus' };

export class X32Driver extends XFamilyDriver {
  constructor(host: DriverHost, opts: DriverOptions) {
    super(host, 'x32', opts, {
      name: 'X32/M32', fallbackModel: 'X32', port: 10023, readyAfterMs: 6000,
      counts: { ch: 32, aux: 8, bus: 16 }, linked: ['ch', 'aux', 'bus'],
      path: (kind, n) => `/${PATH[kind]}/${pad(n)}`,
      // 1 280 queries for the sends alone: read in full every 5 minutes.
      sendLeaves: ['on', 'level'], sendsEveryMs: 300_000,
    });
  }

  protected readSend(_src: string, _bus: string, leaf: 'on' | 'level', v: number): SendState {
    return leaf === 'on' ? { on: v >= 0.5 } : { db: x32ToDb(v) };
  }

  protected writeSend(kind: SrcKind, n: number, bus: number, on: boolean, db: number) {
    const level = dbToX32Send(db);
    const p = this.sendPath(kind, n, bus);
    this.write(`${p}/level`, [f(level)]);
    this.write(`${p}/on`, [i(on ? 1 : 0)]);
    this.noteWritten(physId(kind, n), physId('bus', bus), on, x32ToDb(level));
    this.verifyLater([`${p}/level`, `${p}/on`]);
  }

  protected switchOff(kind: SrcKind, n: number, bus: number) {
    const p = this.sendPath(kind, n, bus);
    const src = physId(kind, n), busId = physId('bus', bus);
    this.write(`${p}/on`, [i(0)]);
    // The level stays what it was: only the switch changes.
    this.noteWritten(src, busId, false, this.sends.get(sendKey(src, busId))?.db ?? MIN_DB);
    this.verifyLater([`${p}/on`]);
  }

  tapNeighbour(mix: Strip): Strip | undefined {
    return pairedBus(this.topology.mixes, mix);
  }

  prepareSend(src: Strip, mix: Strip) {
    // The tap of a send pair lives on the odd send: 0 IN, 1 PREEQ, 2 POSTEQ, 3 PRE, 4 POST, 5 GRP.
    const odd = mix.members[0]! % 2 === 1 ? mix.members[0]! : mix.members[0]! - 1;
    for (const m of src.members) this.write(`${this.sendPath(src.kind as SrcKind, m, odd)}/type`, [i(3)]);
  }
}
