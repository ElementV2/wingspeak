// One WingSpeak per data folder. Two at once would both drive the console and both write
// wingspeak.json; a second double click on WingSpeak.exe must show the first one's window instead.
// The lock is a named mutex (see lockMutex): taken before anything else, released by Windows when
// the process ends, crash included. An HTTP probe of the port could not do it: an instance busy or
// still starting does not answer in time, and the second one took the next port.
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Pointer } from 'bun:ffi';
import { lockMutex, unlockMutex } from './win32.ts';

/**
 * The mutex's name for a data folder: the development server, a WINGSPEAK_DATA folder and the
 * installed app do not stop each other. `Local\`: per Windows session, like %APPDATA% is per user.
 */
export function instanceLockName(dir: string): string {
  const key = path.resolve(dir).replace(/[\\/]+$/, '').toLowerCase();
  return `Local\\WingSpeak-${createHash('sha256').update(key).digest('hex').slice(0, 16)}`;
}

/**
 * acquired: this process is the instance. busy: another process holds the lock. unavailable: no
 * lock on this system (not Windows, or Windows refused): WingSpeak starts as it did without one.
 */
export type LockResult = 'acquired' | 'busy' | 'unavailable';

let held: Pointer | null = null;

export function acquireInstanceLock(name: string): LockResult {
  if (process.platform !== 'win32') return 'unavailable';
  if (held) return 'acquired';
  try {
    held = lockMutex(name);
    return held ? 'acquired' : 'busy';
  } catch {
    return 'unavailable';
  }
}

/** Lets another instance start now (before a message box that waits for the user, say). */
export function releaseInstanceLock() {
  if (!held) return;
  const h = held;
  held = null;
  try {
    unlockMutex(h);
  } catch {
    /* released when the process ends anyway */
  }
}

/**
 * The lock is busy: shows the running instance (`show`, true once it answered) while trying the
 * lock again, as the other one may be quitting (an update's relaunch, quit then double click).
 * True when the lock became ours meanwhile; false after `waitMs` without it.
 */
export async function waitForInstance(name: string, show: () => Promise<boolean>, waitMs = 10_000, stepMs = 500): Promise<boolean> {
  const end = Date.now() + waitMs;
  for (;;) {
    if (await show()) return false;
    if (acquireInstanceLock(name) !== 'busy') return true;
    if (Date.now() >= end) return false;
    await Bun.sleep(stepMs);
  }
}
