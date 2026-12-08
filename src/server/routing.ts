import { LISTEN_MUTE_DB, type Person, type Room } from '../shared/types.ts';

export interface Desired {
  mic: string; // source strip id
  ear: string; // mix strip id
  on: boolean;
  db: number;
}

/**
 * The whole "TeamSpeak" rule. For every person with an ear and every person with a mic:
 * the mic is in the ear when both are in the same room, or the speaker broadcasts to all,
 * or it is the person's own mic and they want to hear themselves; never when the mic is muted.
 * Every pair is listed, on or off: the app owns these sends and puts back what drifted.
 */
export function computeRouting(rooms: Room[], persons: Record<string, Person>): Map<string, Desired> {
  const roomOf = new Map<string, string>();
  for (const r of rooms) for (const id of r.members) roomOf.set(id, r.id);
  const all = Object.values(persons);
  const out = new Map<string, Desired>();
  for (const listener of all) {
    if (!listener.ear) continue;
    const room = roomOf.get(listener.id);
    for (const speaker of all) {
      if (!speaker.mic) continue;
      const together = listener.id === speaker.id
        ? listener.hearSelf
        : speaker.broadcast || (room !== undefined && roomOf.get(speaker.id) === room);
      // Each listener's own mix: someone they muted for themselves is not sent to their ear.
      const own = listener.id === speaker.id ? 0 : listener.listen?.[speaker.id] ?? 0;
      const on = together && !speaker.micMuted && own > LISTEN_MUTE_DB;
      const key = `${speaker.mic}|${listener.ear}`;
      const prev = out.get(key);
      // Two people on the same strip should not happen (the app prevents it); if it does, on wins.
      if (prev && prev.on && !on) continue;
      // One's own voice comes back at its own level ("M'entendre"), others at their mic level.
      const db = listener.id === speaker.id
        ? speaker.selfDb ?? speaker.micDb
        : Math.max(-144, Math.min(10, speaker.micDb + own));
      out.set(key, { mic: speaker.mic, ear: listener.ear, on, db });
    }
  }
  return out;
}
