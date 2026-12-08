import type { ConsoleInfo, ConsoleKind, LogLine, Strip, Topology } from '../../shared/types.ts';

export interface SendState {
  on?: boolean;
  db?: number;
}

export interface DriverHost {
  /** Something the UI shows changed (coalesced, at most every few ms). */
  changed(what: 'info' | 'topology' | 'sends'): void;
  log(dir: LogLine['dir'], text: string): void;
}

export interface DriverOptions {
  ip: string;
  wingSubscribe: boolean;
  port?: number; // tests only: the console's fixed port otherwise
  localAddress?: string; // send from this network card (VLAN of the console)
}

/**
 * A console as the routing engine sees it: a list of sources, a list of mixes, and for any
 * source → mix pair a send that is on or off at a level in dB. Each driver turns that into
 * its console's own paths, including stereo pairs and mono/stereo mixes.
 */
export abstract class Driver {
  info: ConsoleInfo;
  topology: Topology = { sources: [], mixes: [] };
  private pending = new Set<'info' | 'topology' | 'sends'>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(protected host: DriverHost, kind: ConsoleKind, ip: string) {
    this.info = {
      status: 'off', kind, model: '', name: '', ip, firmware: '', ready: false, rttMs: null, error: null,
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
  /** Re-read everything (after a reconnection, or on demand). */
  abstract refresh(): void;

  source(id: string): Strip | undefined {
    return this.topology.sources.find((s) => s.id === id);
  }
  mix(id: string): Strip | undefined {
    return this.topology.mixes.find((s) => s.id === id);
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

  protected changed(what: 'info' | 'topology' | 'sends') {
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

export function sendKey(src: string, mix: string) {
  return `${src}|${mix}`;
}
