import { LISTEN_MUTE_DB, clampDb, type Person, type Room } from './types.ts';

/**
 * The whole "TeamSpeak" rule, in one place for the server (console sends) and the page (who hears whom).
 *
 * A speaker is in a listener's ear when both are in the same room, or the speaker broadcasts to all,
 * or it is the listener's own mic and they want to hear themselves; never when the mic is muted,
 * nor when the listener muted that speaker for themselves.
 */
export function hears(listener: Person, speaker: Person, roomOf: Map<string, string>): { on: boolean; db: number } {
  const self = listener.id === speaker.id;
  const room = roomOf.get(listener.id);
  const together = self ? listener.hearSelf : speaker.broadcast || (room !== undefined && roomOf.get(speaker.id) === room);
  // Each listener's own mix: an offset per speaker, or a speaker muted for them alone.
  const own = self ? 0 : listener.listen?.[speaker.id] ?? 0;
  const on = !!listener.ear && !!speaker.mic && together && !speaker.micMuted && own > LISTEN_MUTE_DB;
  // One's own voice comes back at its own level ("M'entendre"), others at their mic level plus the offset.
  const db = self ? speaker.selfDb ?? speaker.micDb : clampDb(speaker.micDb + own);
  return { on, db };
}

export function roomIndex(rooms: Room[]): Map<string, string> {
  const roomOf = new Map<string, string>();
  for (const r of rooms) for (const id of r.members) roomOf.set(id, r.id);
  return roomOf;
}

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
      const key = `${speaker.mic}|${listener.ear}`;
      // Two people on the same strip should not happen (the app prevents it); if it does, on wins.
      if (out.get(key)?.on && !on) continue;
      out.set(key, { mic: speaker.mic, ear: listener.ear, on, db });
    }
  }
  return out;
}

/** Listener id → the people they hear right now (only people who have an ear). */
export function whoHears(rooms: Room[], persons: Record<string, Person>): Map<string, Person[]> {
  const roomOf = roomIndex(rooms);
  const all = Object.values(persons);
  const out = new Map<string, Person[]>();
  for (const listener of all) {
    if (listener.ear) out.set(listener.id, all.filter((speaker) => hears(listener, speaker, roomOf).on));
  }
  return out;
}
