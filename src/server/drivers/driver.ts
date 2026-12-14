import type { ConsoleInfo, ConsoleKind, LogLine, Strip, StripKind, Topology } from '../../shared/types.ts';

export interface SendState {
  on?: boolean;
  db?: number;
}

/**
 * What changed on the console. "unapplied": a send the app just wrote reads back otherwise (the
 * packet was lost, or the desk answered with an older value): it must be written again.
 */
export type ConsoleChange = 'info' | 'topology' | 'sends' | 'unapplied';

export interface DriverHost {
  /** Something the UI shows changed (coalesced, at most every few ms). */
  changed(what: ConsoleChange): void;
  log(dir: LogLine['dir'], text: string): void;
}

/**
 * The timings of an OSC driver, all optional: tests shorten them to run in milliseconds instead of
 * seconds; the app always uses the console's own (see oscdriver.ts).
 */
export interface DriverTiming {
  /** Periodic work (ping, lost check, polls). */
  tickMs?: number;
  pingMs?: number;
  /** No answer for this long: the console is lost. */
  lostMs?: number;
  /** Lost this long: the socket is made again. */
  relinkMs?: number;
  /** A written send is read back this long after. */
  verifyMs?: number;
  /** A read-back that differs this soon after our write means the write did not land. */
  settleMs?: number;
  /** Messages per burst and pause between bursts. */
  burst?: number;
  gapMs?: number;
  /** After a refresh, ready at the latest after this long. */
  readyAfterMs?: number;
}

export interface DriverOptions extends DriverTiming {
  ip: string;
  /** WING: native TCP first (OSC when it cannot be had). */
  wingNative?: boolean;
  wingSubscribe: boolean;
  port?: number; // tests only: the console's fixed port otherwise
  /** The address of the network card to send from (VLAN of the console), asked again at each reconnection. */
  localAddress?: () => string | undefined;
}

export function sendKey(src: string, mix: string) {
  return `${src}|${mix}`;
}

/** A strip as every driver builds it; only what differs is given. */
export function makeStrip(kind: StripKind, index: number, label: string, rest: Partial<Strip> = {}): Strip {
  return {
    id: `${kind}:${index}`, kind, index, members: [index], label,
    name: '', color: null, stereo: false, muted: false, faderDb: null,
    ...rest,
  };
}

/**
 * A console as the routing engine sees it: a list of sources, a list of mixes, and for any
 * source → mix pair a send that is on or off at a level in dB. Each driver turns that into
 * its console's own paths, including stereo pairs and mono/stereo mixes.
 */
export abstract class Driver {
  info: ConsoleInfo;
  topology: Topology = { sources: [], mixes: [] };
  private pending = new Set<ConsoleChange>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Set by stop(): a stopped driver tells nobody anything any more. */
  protected stopped = false;

  constructor(protected host: DriverHost, kind: ConsoleKind, ip: string) {
    this.info = {
      status: 'off', kind, model: '', name: '', ip, firmware: '', ready: false, rttMs: null, error: null, link: null,
    };
  }

  abstract start(): void;
  abstract stop(): void;
  /** Known state of a send, or undefined fields where it is not known yet. */
  abstract getSend(src: Strip, mix: Strip): SendState;
  abstract setSend(src: Strip, mix: Strip, on: boolean, db: number): void;
  abstract setMixMute(mix: Strip, muted: boolean): void;
  abstract setMixFader(mix: Strip, db: number): void;
  /** Sets the send tap to pre-fader, so the app's levels do not depend on the main faders. */
  abstract prepareSend(src: Strip, mix: Strip): void;

  /**
   * Two levels the console cannot tell apart (what it reads back after a write may be rounded to
   * its own resolution): within half a dB, unless the console's law says otherwise.
   */
  sameLevel(a: number, b: number): boolean {
    return Math.abs(a - b) <= 0.5;
  }

  /**
   * The mix whose send tap (pre/post) is set together with this one's, if any: setting one sets the
   * other. None on most consoles; on an X32 the tap belongs to a pair of buses.
   */
  tapNeighbour(_mix: Strip): Strip | undefined {
    return undefined;
  }

  /**
   * The console has just refused this very send value several times (a send it does not have, a
   * locked scene…): writing it again now would only start again, so the engine leaves it for a while.
   */
  refuses(_src: Strip, _mix: Strip, _on: boolean, _db: number): boolean {
    return false;
  }

  source(id: string): Strip | undefined {
    return findStrip(this.topology.sources, id);
  }
  mix(id: string): Strip | undefined {
    return findStrip(this.topology.mixes, id);
  }

  /** Call from stop(): no late notification reaches the engine, which may already run another driver. */
  protected dispose() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
  }

  protected setInfo(patch: Partial<ConsoleInfo>) {
    let diff = false;
    for (const k of Object.keys(patch) as (keyof ConsoleInfo)[]) {
      if (this.info[k] !== patch[k]) diff = true;
    }
    if (!diff) return;
    this.info = { ...this.info, ...patch };
    this.changed('info');
  }

  protected changed(what: ConsoleChange) {
    if (this.stopped) return;
    this.pending.add(what);
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const list = [...this.pending];
      this.pending.clear();
      for (const w of list) this.host.changed(w);
    }, 10);
  }

  /** Updates one field of a strip and flags the topology as changed if it differs. */
  protected patchStrip(strip: Strip | undefined, patch: Partial<Strip>) {
    if (!strip) return;
    let diff = false;
    for (const k of Object.keys(patch) as (keyof Strip)[]) {
      if (strip[k] !== patch[k]) {
        (strip as unknown as Record<string, unknown>)[k] = patch[k];
        diff = true;
      }
    }
    if (diff) this.changed('topology');
  }
}

/** X32 rule: a bus on its own shares its send tap with the other bus of its pair (3 with 4); a linked pair is one mix. */
export function pairedBus(mixes: Strip[], mix: Strip): Strip | undefined {
  if (mix.kind !== 'bus' || mix.members.length !== 1) return undefined;
  const n = mix.members[0]!;
  return findStrip(mixes, `bus:${n % 2 ? n + 1 : n - 1}`);
}

/**
 * A strip by id, or the stereo strip a physical one belongs to: once channels 1 and 2 are linked on an
 * X32, "ch:2" (someone's mic since before) is the linked strip "ch:1".
 */
function findStrip(list: Strip[], id: string): Strip | undefined {
  const exact = list.find((s) => s.id === id);
  if (exact) return exact;
  const [kind, n] = id.split(':');
  const index = Number(n);
  return list.find((s) => s.kind === kind && s.members.includes(index));
}
