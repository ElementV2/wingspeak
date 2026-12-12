import { createHash, timingSafeEqual } from 'node:crypto';

// The régie code: compared in constant time, and guessed only slowly. Used by the browsers'
// connection (main.ts) and by the Stream Deck API (companion.ts) alike.

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** Whether two codes are the same, in a time that does not tell how much of the code was right. */
export function samePin(given: string, wanted: string): boolean {
  return timingSafeEqual(digest(given), digest(wanted));
}

/** Wrong codes allowed from one address before it has to wait. */
export const PIN_TRIES = 5;
/** The first wait; it doubles with each wrong code after that, up to PIN_LOCK_MAX_MS. */
export const PIN_LOCK_MS = 30_000;
export const PIN_LOCK_MAX_MS = 15 * 60_000;

/**
 * Wrong codes per address (an IP: one device, whatever the number of connections it opens). Past
 * PIN_TRIES, the address must wait before a code is even compared, so trying all 10 000 four-digit
 * codes takes weeks instead of seconds.
 */
export class PinGuard {
  private failures = new Map<string, { count: number; until: number }>();

  constructor(private now: () => number = Date.now) {}

  /** Checks `given` against `wanted` for `who`: 'ok', 'wrong', or 'locked' (not even compared). */
  check(who: string, given: string, wanted: string): 'ok' | 'wrong' | 'locked' {
    const f = this.failures.get(who);
    if (f && f.until > this.now()) return 'locked';
    if (samePin(given, wanted)) {
      this.failures.delete(who);
      return 'ok';
    }
    const count = (f?.count ?? 0) + 1;
    const wait = count < PIN_TRIES ? 0 : Math.min(PIN_LOCK_MAX_MS, PIN_LOCK_MS * 2 ** (count - PIN_TRIES));
    this.failures.set(who, { count, until: this.now() + wait });
    // An address that stopped trying long ago is forgotten: the map cannot grow without end.
    if (this.failures.size > 1000) {
      const t = this.now();
      for (const [k, v] of this.failures) if (v.until + PIN_LOCK_MAX_MS < t) this.failures.delete(k);
    }
    return 'wrong';
  }

  /** Milliseconds `who` still has to wait (0: may try). */
  waitFor(who: string): number {
    return Math.max(0, (this.failures.get(who)?.until ?? 0) - this.now());
  }
}
