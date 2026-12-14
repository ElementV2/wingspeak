import { errorText } from '../shared/text.ts';
import dgram from 'node:dgram';
import { decode, encode, type OscArg, type OscMessage } from './osc.ts';

/** What a driver talks to its console through: OSC over UDP, or the WING's native TCP (wingnative.ts). */
export interface ConsoleLink {
  /** A change to the console. */
  write(address: string, args: OscArg[]): void;
  /** A query (answered later through the link's message callback). */
  read(address: string, args?: OscArg[]): void;
  /** The ping, sent right away. */
  now(address: string, args?: OscArg[]): void;
  /** Drops the queries still waiting. */
  clearReads(): void;
  close(): void;
}

/**
 * One UDP socket talking OSC to one console. Writes go through a priority queue ahead of reads,
 * and a write to an address already waiting replaces it (a fader being dragged sends only its
 * latest value). Messages leave in small bursts so the console is never flooded.
 */
export class OscLink implements ConsoleLink {
  private sock: dgram.Socket;
  private high: { address: string; buf: Uint8Array }[] = [];
  private low: Uint8Array[] = [];
  private highIndex = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(
    private host: string,
    private port: number,
    private onMessage: (m: OscMessage) => void,
    private onError: (e: Error) => void,
    private burst = 32,
    private gapMs = 1,
    localAddress?: string,
  ) {
    this.sock = dgram.createSocket('udp4');
    this.sock.on('message', (data, from) => {
      // Only the console counts: a stray datagram must not pass for an answer.
      if (from.address !== this.host || from.port !== this.port) return;
      const m = decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      if (!m) return;
      // A reply the driver cannot handle is that reply's problem, never the socket's (nor the server's).
      try {
        this.onMessage(m);
      } catch (e) {
        this.onError(new Error(`Réponse ${m.address} illisible : ${errorText(e)}`));
      }
    });
    this.sock.on('error', (e) => this.onError(e));
    // Bound to the chosen card, so packets leave on the console's network whatever the routes.
    this.sock.bind(0, localAddress || undefined);
  }

  /** A change to the console: sent first, coalesced per address. */
  write(address: string, args: OscArg[]) {
    const buf = encode(address, args);
    const at = this.highIndex.get(address);
    if (at !== undefined && this.high[at]?.address === address) this.high[at] = { address, buf };
    else {
      this.highIndex.set(address, this.high.length);
      this.high.push({ address, buf });
    }
    this.schedule();
  }

  /** A query or keep-alive: sent after pending writes. */
  read(address: string, args: OscArg[] = []) {
    this.low.push(encode(address, args));
    this.schedule();
  }

  /** Sent right away, outside the queues (pings, so that round trips stay meaningful). */
  now(address: string, args: OscArg[] = []) {
    this.raw(encode(address, args));
  }

  /** Drops the queries still waiting (the console went away; a refresh asks again). */
  clearReads() {
    this.low.length = 0;
  }

  private raw(buf: Uint8Array) {
    if (this.closed) return;
    this.sock.send(buf, this.port, this.host, (e) => {
      if (e) this.onError(e);
    });
  }

  private schedule() {
    if (this.timer || this.closed) return;
    this.timer = setTimeout(() => this.flush(), 0);
  }

  private flush() {
    this.timer = null;
    let n = 0;
    while (n < this.burst && this.high.length) {
      this.raw(this.high.shift()!.buf);
      n++;
    }
    if (!this.high.length) this.highIndex.clear();
    else {
      this.highIndex.clear();
      this.high.forEach((h, k) => this.highIndex.set(h.address, k));
    }
    while (n < this.burst && this.low.length) {
      this.raw(this.low.shift()!);
      n++;
    }
    if (this.high.length || this.low.length) this.timer = setTimeout(() => this.flush(), this.gapMs);
  }

  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    try {
      this.sock.close();
    } catch {
      /* already closed */
    }
  }
}
