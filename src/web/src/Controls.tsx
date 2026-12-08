import type { Person, Strip } from '../../shared/types.ts';
import { setEarVolume, setSelfMonitor, toggleEar } from './audio.ts';
import { DbSlider, Mute, Toggle, fmtDb } from './ui.tsx';

// The sound controls, drawn once and used wherever they appear (a participant's Réglages and right
// click, the régie's settings of a person). A participant sees fewer of them, never other ones.

/** Their own voice in their own ear: volume and on/off. */
export function SelfMonitorRow({ person, label = 'M’entendre' }: { person: Person; label?: string }) {
  const level = person.selfDb ?? person.micDb;
  return (
    <div className="ctl">
      <span className="ctl-label">{label}</span>
      <DbSlider label={`${label} : volume`} value={level} disabled={!person.mic || !person.hearSelf}
        onChange={(selfDb) => setSelfMonitor(person, { selfDb })} />
      <span className="value">{person.hearSelf ? fmtDb(level) : 'Coupé'}</span>
      <Toggle label={label} on={person.hearSelf} disabled={!person.mic || !person.ear}
        onChange={(hearSelf) => setSelfMonitor(person, { hearSelf })} />
    </div>
  );
}

/** The bus feeding their headphones: volume and cut (the cut follows the deafen rules). */
export function EarVolumeRow({ ear, online, label = 'Volume du casque' }: { ear: Strip | undefined; online: boolean; label?: string }) {
  return (
    <div className="ctl">
      <span className="ctl-label">{label}</span>
      <DbSlider label={label} value={ear?.faderDb} disabled={!ear || !online || ear.faderDb === null}
        onChange={(db) => ear && setEarVolume(ear, db)} />
      <span className="value">{fmtDb(ear?.faderDb)}</span>
      <Mute on={!!ear?.muted} label={ear?.muted ? 'Rétablir l’écoute' : 'Couper l’écoute'} disabled={!ear || !online}
        onClick={() => ear && toggleEar(ear)} />
    </div>
  );
}
