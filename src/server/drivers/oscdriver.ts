import type { ConsoleIdentity, ConsoleKind, Strip } from '../../shared/types.ts';
import { describe, type OscArg, type OscMessage } from '../osc.ts';
import { OscLink, type ConsoleLink } from '../udp.ts';
import { Driver, sendKey, type DriverHost, type DriverOptions, type DriverTiming, type SendState } from './driver.ts';

/** What differs between two OSC consoles at the connection level. */
export interface OscDialect {
  /** Name in the journal. */
  name: string;
  port: number;
  /** The ping: asks the console who it is (and measures the round trip). */
  ping: string;
  /** Addresses its answer may come back on (a WING answers /? on /*). */
  answers: readonly string[];
  /** Reads the identity out of an answer; null when the message on that address is something else. */
  identify: (m: OscMessage) => ConsoleIdentity | null;
  /** Messages per burst and pause between bursts (the X32 drops packets when flooded). */
  burst: number;
  gapMs: number;
  /** After a refresh, ready at the latest after this long, whatever answered. */
  readyAfterMs: number;
}

const TICK_MS = 250;
const PING_MS = 2000;
const LOST_MS = 6000;
/** Lost this long: the socket is made again (the network card may have changed address). */
const RELINK_MS = 15000;
/** Round-trip changes smaller than this are not worth telling every client. */
const RTT_STEP_MS = 5;
/** A written send is read back this long after (UDP may lose a packet; the X32 pushes nothing back). */
const VERIFY_MS = 400;
/** A read-back that differs this soon after our write means the write did not land. */
const SETTLE_MS = 5000;
/** The same value written this many times without landing: the console refuses it, say so and stop. */
const MAX_TRIES = 3;
/** A refused value is not written again for this long (then tried MAX_TRIES times more). */
const REFUSED_MS = 60_000;

interface Written {
  on: boolean;
  db: number;
  at: number;
  tries: number;
  /** When the console was found refusing this value (it stops being written for REFUSED_MS). */
  warnedAt?: number;
}

/**
 * The connection life every OSC console shares: socket, ping and round-trip time, lost detection
 * and reconnection, going online (then re-reading everything), the ready deadline, logged writes,
 * and the known state of the sends. A console driver only says what to poll and how to read its replies.
 */
export abstract class OscDriver extends Driver {
  protected link: ConsoleLink | null = null;
  /** Sends as last read from or written to the console, by sendKey(source, mix). */
  protected sends = new Map<string, SendState>();
  /** Our last write of each send, to tell a lost write from a change made at the desk. */
  private written = new Map<string, Written>();
  private verifyQueue = new Set<string>();
  /** The sends that answered since the last refresh: ready once all of them did (see answeredSend). */
  private answered = new Set<string>();
  private verifyTimer: ReturnType<typeof setTimeout> | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private lastReply = 0;
  private lastPing = 0;
  private pingSent = 0;
  private lastLink = 0;
  /** The timings in use: the constants above and the dialect's, unless the options (tests) say otherwise. */
  private t: Required<DriverTiming>;

  constructor(host: DriverHost, kind: ConsoleKind, protected opts: DriverOptions, private dialect: OscDialect) {
    super(host, kind, opts.ip);
    this.t = {
      tickMs: opts.tickMs ?? TICK_MS, pingMs: opts.pingMs ?? PING_MS, lostMs: opts.lostMs ?? LOST_MS,
      relinkMs: opts.relinkMs ?? RELINK_MS, verifyMs: opts.verifyMs ?? VERIFY_MS, settleMs: opts.settleMs ?? SETTLE_MS,
      burst: opts.burst ?? dialect.burst, gapMs: opts.gapMs ?? dialect.gapMs, readyAfterMs: opts.readyAfterMs ?? dialect.readyAfterMs,
    };
  }

  /** Periodic reads while online (called every 250 ms). */
  protected abstract poll(now: number): void;
  /** One message from the console, after the link bookkeeping. */
  protected abstract handle(m: OscMessage): void;
  /** Re-read everything: called each time the console comes online. */
  protected abstract refresh(): void;
  /** Just came online, before the full refresh. */
  protected onOnline(_now: number): void {}

  start() {
    if (this.ticker || this.stopped) return;
    this.setInfo({ status: 'connecting', error: null });
    this.openLink();
    this.ticker = setInterval(() => this.tick(), this.t.tickMs);
    this.tick();
  }

  stop() {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    if (this.verifyTimer) clearTimeout(this.verifyTimer);
    this.verifyTimer = null;
    this.clearReady();
    this.link?.close();
    this.link = null;
    this.setInfo({ status: 'off', ready: false });
    this.dispose();
  }

  private openLink() {
    this.link?.close();
    this.lastLink = Date.now();
    const first = this.link === null;
    this.link = this.makeLink(first);
  }

  /** The OSC link (UDP) to the console. `first`: the first one since start(), said in the journal. */
  protected oscLink(first: boolean): ConsoleLink {
    const port = this.opts.port ?? this.dialect.port;
    // Said once: while the console stays away the link is made again every 15 s, silently.
    if (first) this.host.log('info', `${this.dialect.name} : connexion à ${this.opts.ip}:${port} (OSC)`);
    const link: ConsoleLink = new OscLink(this.opts.ip, port, (m) => this.link === link && this.receive(m), (e) => this.onError(e),
      this.t.burst, this.t.gapMs, this.opts.localAddress?.());
    return link;
  }

  /** The link made at start and at each reconnection: OSC, unless the console has better (the WING's TCP). */
  protected makeLink(first: boolean): ConsoleLink {
    return this.oscLink(first);
  }

  /** A link still setting itself up (reading the console's tree): not made again meanwhile. */
  protected linkBusy(): boolean {
    return false;
  }

  /**
   * Replaces the link in use (the WING going from TCP to OSC and back). Online, everything is read
   * again through the new one, as after a reconnection.
   */
  protected swapLink(link: ConsoleLink) {
    this.link?.close();
    this.link = link;
    this.lastLink = this.lastReply = Date.now();
    if (this.info.status !== 'online') return;
    this.clearReady();
    this.setInfo({ ready: false });
    this.sends.clear();
    this.written.clear();
    this.refresh();
  }

  protected onError(e: Error) {
    // A cable pulled during a big read fails every packet: one line, not a thousand.
    if (e.message === this.info.error) return;
    this.setInfo({ error: e.message });
    this.host.log('error', `${this.dialect.name} : ${e.message}`);
  }

  private tick() {
    const now = Date.now();
    if (now - this.lastPing >= this.t.pingMs) {
      this.lastPing = this.pingSent = now;
      this.link?.now(this.dialect.ping);
    }
    const online = this.info.status === 'online';
    if (online && now - this.lastReply > this.t.lostMs) {
      this.clearReady();
      this.link?.clearReads();
      this.setInfo({ status: 'lost', ready: false, rttMs: null });
      this.host.log('error', `${this.dialect.name} : la console ne répond plus`);
    }
    if (!online && !this.linkBusy() && now - Math.max(this.lastReply, this.lastLink) > this.t.relinkMs) this.openLink();
    if (online) this.poll(now);
  }

  protected receive(m: OscMessage) {
    const now = Date.now();
    this.lastReply = now;
    if (this.info.error) this.setInfo({ error: null });
    if (this.info.status !== 'online') {
      this.setInfo({ status: 'online', ready: false, error: null });
      this.host.log('info', `${this.dialect.name} : console en ligne`);
      this.onOnline(now);
      this.link?.clearReads();
      // What we thought the desk had may have changed while it was away: forget it, read it all again.
      this.sends.clear();
      this.written.clear();
      this.refresh();
    }
    const id = this.dialect.answers.includes(m.address) ? this.dialect.identify(m) : null;
    if (!id) return this.handle(m);
    if (this.pingSent) {
      const rtt = now - this.pingSent;
      if (this.info.rttMs === null || Math.abs(rtt - this.info.rttMs) >= RTT_STEP_MS) this.setInfo({ rttMs: rtt });
      this.pingSent = 0;
    }
    this.setInfo({ ...id, ip: id.ip || this.opts.ip });
  }

  private clearReady() {
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = null;
  }

  /**
   * One send answered the full read. Ready once `expected` different ones did: a desk push or a
   * read-back of our own write, counted again, cannot make it ready before every send is known.
   */
  protected answeredSend(key: string, expected: number) {
    if (this.info.ready) return;
    this.answered.add(key);
    if (this.answered.size >= expected) this.setInfo({ ready: true });
  }

  /** Starts the ready deadline: call from refresh(). */
  protected armReady() {
    this.answered.clear();
    this.clearReady();
    this.readyTimer = setTimeout(() => {
      this.readyTimer = null;
      if (this.info.status === 'online') this.setInfo({ ready: true });
    }, this.t.readyAfterMs);
  }

  protected write(address: string, args: OscArg[]) {
    this.link?.write(address, args);
    this.host.log('out', describe({ address, args }));
  }

  getSend(src: Strip, mix: Strip): SendState {
    return this.sends.get(sendKey(src.id, mix.id)) ?? {};
  }

  /** A send read back from the console. Journals it when it changed a value already known (changed elsewhere). */
  protected storeSend(src: string, mix: string, patch: SendState) {
    const key = sendKey(src, mix);
    const prev = this.sends.get(key) ?? {};
    const changedOn = patch.on !== undefined && prev.on !== patch.on;
    const changedDb = patch.db !== undefined && (prev.db === undefined || !this.sameLevel(prev.db, patch.db));
    if (!changedOn && !changedDb) return;
    const next = { ...prev, ...patch };
    this.sends.set(key, next);
    if ((changedOn && prev.on !== undefined) || (changedDb && prev.db !== undefined)) {
      this.host.log('in', `${src} → ${mix} : ${next.on ? 'on' : 'off'}${next.db !== undefined ? ` ${next.db.toFixed(1)} dB` : ''}`);
    }
    this.changed('sends');
    const w = this.written.get(key);
    const differs = w && (next.on !== w.on || (next.db !== undefined && !this.sameLevel(next.db, w.db)));
    if (w && differs && Date.now() - w.at < this.t.settleMs) {
      if (w.tries < MAX_TRIES) this.changed('unapplied');
      else if (w.warnedAt === undefined) {
        w.warnedAt = Date.now();
        this.host.log('error', `${this.dialect.name} : ${src} → ${mix} ne prend pas la valeur envoyée (${MAX_TRIES} essais)`);
        this.writeRefused();
      }
    }
  }

  /** A send was written several times and never took: the console refuses it (or the link's writes go nowhere). */
  protected writeRefused(): void {}

  /** Reads these addresses back a moment from now (once, however many writes asked). */
  protected verifyLater(addresses: string[]) {
    for (const a of addresses) this.verifyQueue.add(a);
    if (this.verifyTimer) return;
    this.verifyTimer = setTimeout(() => {
      this.verifyTimer = null;
      for (const a of this.verifyQueue) this.link?.read(a);
      this.verifyQueue.clear();
    }, this.t.verifyMs);
  }

  /**
   * A send the app just wrote, stored as the console will report it back (`db` already in the
   * console's own resolution), so the read-back is not mistaken for a change made at the desk.
   */
  protected noteWritten(src: string, mix: string, on: boolean, db: number) {
    const key = sendKey(src, mix);
    this.sends.set(key, { on, db });
    // Writing the same value again is a retry; a new value starts over.
    const prev = this.written.get(key);
    const now = Date.now();
    const retry = prev && prev.on === on && this.sameLevel(prev.db, db) && now - prev.at < this.t.settleMs * 2;
    this.written.set(key, { on, db, at: now, tries: retry ? prev.tries + 1 : 1, warnedAt: retry ? prev.warnedAt : undefined });
  }

  /** The key a send's write is remembered under (the X32 family: its first physical channel and bus). */
  protected writtenKey(src: Strip, mix: Strip): string {
    return sendKey(src.id, mix.id);
  }

  refuses(src: Strip, mix: Strip, on: boolean, db: number): boolean {
    const w = this.written.get(this.writtenKey(src, mix));
    if (!w || w.warnedAt === undefined || w.on !== on || !this.sameLevel(w.db, db)) return false;
    if (Date.now() - w.warnedAt < REFUSED_MS) return true;
    // Long enough: tried again from the start, in case the console accepts it now.
    this.written.delete(this.writtenKey(src, mix));
    return false;
  }
}
