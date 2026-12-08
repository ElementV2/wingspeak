import { LISTEN_MUTE_DB, clampDb, type Person, type Room } from './types.ts';

/**
 * The whole "TeamSpeak" rule, in one place.
 *
 * A speaker is in a listener's ear when both are in the same room, or the speaker broadcasts to all,
 * or it is the listener's own mic and they want to hear themselves; never when the mic is muted,
 * nor when the listener muted that speaker for themselves. Out of every room ("Hors groupe") one
 * hears nothing at all, as if not in the app; a broadcaster there still talks to every room.
 */
export function hears(listener: Person, speaker: Person, roomOf: Map<string, string>): { on: boolean; db: number } {
  const self = listener.id === speaker.id;
  const room = roomOf.get(listener.id);
  const together = room !== undefined && (self ? listener.hearSelf : speaker.broadcast || roomOf.get(speaker.id) === room);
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
