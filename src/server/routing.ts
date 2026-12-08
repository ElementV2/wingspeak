import { hears, roomIndex } from '../shared/hearing.ts';
import type { Person, Room } from '../shared/types.ts';
import { sendKey } from './drivers/driver.ts';

export interface Desired {
  mic: string; // source strip id
  ear: string; // mix strip id
  on: boolean;
  db: number;
}

/**
 * Every console send the app owns, on or off: the engine puts back what drifted.
 * Keyed by "mic|ear".
 */
export function computeRouting(rooms: Room[], persons: Record<string, Person>): Map<string, Desired> {
  const roomOf = roomIndex(rooms);
  const all = Object.values(persons);
  const out = new Map<string, Desired>();
  for (const listener of all) {
    if (!listener.ear) continue;
    for (const speaker of all) {
      if (!speaker.mic) continue;
      const { on, db } = hears(listener, speaker, roomOf);
      const key = sendKey(speaker.mic, listener.ear);
      // Two people on the same strip should not happen (the app prevents it); if it does, on wins.
      if (out.get(key)?.on && !on) continue;
      out.set(key, { mic: speaker.mic, ear: listener.ear, on, db });
    }
  }
  return out;
}
