// What the test files share: waiting on a condition rather than a fixed time, and an engine on the
// simulator that is online at once.
import fs from 'node:fs';
import path from 'node:path';
import { Engine, type EngineEvents } from '../src/server/engine.ts';
import { Store } from '../src/server/store.ts';
import type { SimDriver } from '../src/server/drivers/sim.ts';
import type { DriverTiming } from '../src/server/drivers/driver.ts';

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Resolves as soon as `cond` holds; throws after `ms`. */
export async function until(cond: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await wait(10);
  }
}

/**
 * OSC driver timings for tests against a console on localhost: the same logic, in tens of
 * milliseconds instead of seconds. The ready deadline stays the console's (ready means every send read).
 */
export const FAST: DriverTiming = {
  tickMs: 20, pingMs: 100, lostMs: 400, relinkMs: 800, verifyMs: 50, burst: 64, gapMs: 1,
};

/** The engine has seen the console ready `n` times (once per driver started) and applied the layout. */
export function consoleReady(engine: Engine, n = 1) {
  return until(() => engine.history.filter((l) => l.text.startsWith('Console prête')).length >= n);
}

/** An engine on a fresh store in `dir`, its simulator online and ready. */
export async function simEngine(dir: string, events: Partial<EngineEvents> = {}) {
  const store = new Store(fs.mkdtempSync(path.join(dir, 's-')));
  const engine = new Engine(store, { state() {}, console() {}, log() {}, scan() {}, toast() {}, ...events }, { simStartMs: 0 });
  await consoleReady(engine);
  return { store, engine, sim: engine.driver as SimDriver };
}
