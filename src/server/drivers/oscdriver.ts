import type { ConsoleKind } from '../../shared/types.ts';
import { describe, type OscArg, type OscMessage } from '../osc.ts';
import { OscLink } from '../udp.ts';
import { Driver, sendKey, type DriverHost, type DriverOptions, type SendState } from './driver.ts';

/** What differs between two OSC consoles at the connection level. */
export interface OscDialect {
  /** Name in the journal. */
  name: string;
  port: number;
  /** Address the console answers with its identity: the ping, and the round-trip time. */
  ping: string;
  /** Messages per burst and pause between bursts (the X32 drops packets when flooded). */
  burst: number;
  gapMs: number;
  /** After a refresh, ready at the latest after this long, whatever answered. */
  readyAfterMs: number;
}

const TICK_MS = 250;
const PING_MS = 2000;
const LOST_MS = 6000;

/**
 * The connection life every OSC console shares: socket, ping and round-trip time, lost detection,
 * going online (then re-reading everything), the ready deadline, logged writes, and the known
 * state of the sends. A console driver only says what to poll and how to read its replies.
 */
export abstract class OscDriver extends Driver {
  protected link: OscLink | null = null;
  /** Sends as last read from or written to the console, by sendKey(source, mix). */
  protected sends = new Map<string, SendState>();
  private ticker: ReturnType<typeof setInterval> | null = null;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private lastReply = 0;
  private lastPing = 0;
  private pingSent = 0;

  constructor(host: DriverHost, kind: ConsoleKind, protected opts: DriverOptions, private dialect: OscDialect) {
    super(host, kind, opts.ip);
  }

  /** Periodic reads while online (called every 250 ms). */
  protected abstract poll(now: number): void;
  /** One message from the console, after the link bookkeeping. */
  protected abstract handle(m: OscMessage, now: number): void;
  /** Just came online, before the full refresh. */
  protected onOnline(_now: number): void {}

  start() {
    const d = this.dialect;
    const port = this.opts.port ?? d.port;
    this.setInfo({ status: 'connecting', error: null });
    this.link = new OscLink(this.opts.ip, port, (m) => this.receive(m), (e) => this.onError(e), d.burst, d.gapMs, this.opts.localAddress);
    this.host.log('info', `${d.name} : connexion à ${this.opts.ip}:${port} (OSC)`);
    this.ticker = setInterval(() => this.tick(), TICK_MS);
    this.tick();
  }

  stop() {
    if (this.ticker) clearInterval(this.ticker);
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.ticker = this.readyTimer = null;
    this.link?.close();
    this.link = null;
    this.setInfo({ status: 'off', ready: false });
  }

  private onError(e: Error) {
    this.setInfo({ error: e.message });
    this.host.log('error', `${this.dialect.name} : ${e.message}`);
  }

  private tick() {
    const now = Date.now();
    if (now - this.lastPing >= PING_MS) {
      this.lastPing = this.pingSent = now;
      this.link?.now(this.dialect.ping);
    }
    const online = this.info.status === 'online';
    if (online && now - this.lastReply > LOST_MS) {
      this.setInfo({ status: 'lost', ready: false, rttMs: null });
      this.host.log('error', `${this.dialect.name} : la console ne répond plus`);
    }
    if (online) this.poll(now);
  }

  private receive(m: OscMessage) {
    const now = Date.now();
    this.lastReply = now;
    if (this.info.status !== 'online') {
      this.setInfo({ status: 'online', error: null });
      this.host.log('info', `${this.dialect.name} : console en ligne`);
      this.onOnline(now);
      this.refresh();
    }
    if (m.address === this.dialect.ping && this.pingSent) {
      this.setInfo({ rttMs: now - this.pingSent });
      this.pingSent = 0;
    }
    this.handle(m, now);
  }

  /** Starts the ready deadline: call from refresh(). */
  protected armReady() {
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = setTimeout(() => this.setInfo({ ready: true }), this.dialect.readyAfterMs);
  }

  protected write(address: string, args: OscArg[]) {
    this.link?.write(address, args);
    this.host.log('out', describe({ address, args }));
  }

  /** A send read back from the console. Journals it when it changed a value already known (changed elsewhere). */
  protected storeSend(src: string, mix: string, patch: SendState) {
    const key = sendKey(src, mix);
    const prev = this.sends.get(key) ?? {};
    const changedOn = patch.on !== undefined && prev.on !== patch.on;
    const changedDb = patch.db !== undefined && (prev.db === undefined || Math.abs(prev.db - patch.db) > 0.05);
    if (!changedOn && !changedDb) return;
    const next = { ...prev, ...patch };
    this.sends.set(key, next);
    if ((changedOn && prev.on !== undefined) || (changedDb && prev.db !== undefined)) {
      this.host.log('in', `${src} → ${mix} : ${next.on ? 'on' : 'off'}${next.db !== undefined ? ` ${next.db.toFixed(1)} dB` : ''}`);
    }
    this.changed('sends');
  }

  /** A send the app just wrote: known at once, so the next reconcile does not write it again. */
  protected noteWritten(src: string, mix: string, on: boolean, db: number) {
    const key = sendKey(src, mix);
    this.sends.set(key, { ...this.sends.get(key), on, ...(on ? { db } : {}) });
  }
}
