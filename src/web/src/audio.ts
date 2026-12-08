import type { Person, Strip } from '../../shared/types.ts';
import { send, updatePerson } from './api.ts';

// The only place the interface changes someone's sound. The participant's bar, the régie's menu,
// the rows and the settings all call these; the server applies the rules (engine.ts, setDeaf):
// cutting the ear cuts the mic, giving it back gives the mic back as it was, opening the mic of
// someone deafened gives the ear back. Nothing about those rules is repeated here.

export function setMicMuted(person: Person, muted: boolean) {
  updatePerson(person.id, { micMuted: muted });
}

export function toggleMic(person: Person) {
  setMicMuted(person, !person.micMuted);
}

/** Their headphones (Discord's deafen). */
export function setEarMuted(ear: Strip, muted: boolean) {
  send({ t: 'mix.mute', id: ear.id, muted });
}

export function toggleEar(ear: Strip) {
  setEarMuted(ear, !ear.muted);
}

export function setEarVolume(ear: Strip, db: number) {
  send({ t: 'mix.fader', id: ear.id, db });
}

/** Their own voice in their own ear. */
export function setSelfMonitor(person: Person, patch: Pick<Partial<Person>, 'hearSelf' | 'selfDb'>) {
  updatePerson(person.id, patch);
}

/** Someone else's volume in this listener's ear (null: back to 0 dB). */
export function setListen(listener: Person, speaker: Person, db: number | null) {
  send({ t: 'listen.set', listener: listener.id, speaker: speaker.id, db });
}
