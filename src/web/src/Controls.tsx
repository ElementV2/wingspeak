import type { ReactNode } from 'react';
import type { Person, Strip } from '../../shared/types.ts';
import { updatePerson } from './api.ts';
import { setEarVolume, setSelfMonitor, toggleEar } from './audio.ts';
import { DbSlider, Mute, Toggle, fmtDb } from './ui.tsx';

// The sound controls, drawn once and used wherever they appear (a participant's Réglages, the
// régie's settings of a person). Every line has the same columns, so they all line up:
//   label · slider · value · end slot (a switch or a mute, same width)

function CtlRow({ label, title, level, end }: {
  label: string;
  title?: string;
  /** Slider and value; without, the label takes the room (a switch line). */
  level?: { value: number | null | undefined; text: string; disabled?: boolean; onChange: (db: number, final: boolean) => void };
  end?: ReactNode;
}) {
  return (
    <div className="ctl">
      <span className={`ctl-label${level ? '' : ' grow'}`} title={title}>{label}</span>
      {level && (
        <>
          <DbSlider label={label} value={level.value} disabled={level.disabled} onChange={level.onChange} />
          <span className="value">{level.text}</span>
        </>
      )}
      <span className="ctl-end">{end}</span>
    </div>
  );
}

/** Their own voice in their own ear: volume and on/off. */
export function SelfMonitorRow({ person, label = 'M’entendre' }: { person: Person; label?: string }) {
  const level = person.selfDb ?? person.micDb;
  return (
    <CtlRow label={label}
      level={{ value: level, text: person.hearSelf ? fmtDb(level) : 'Coupé', disabled: !person.mic || !person.hearSelf, onChange: (selfDb) => setSelfMonitor(person, { selfDb }) }}
      end={<Toggle label={label} on={person.hearSelf} disabled={!person.mic || !person.ear} onChange={(hearSelf) => setSelfMonitor(person, { hearSelf })} />} />
  );
}

/** The bus feeding their headphones: volume and cut (the cut follows the deafen rules). */
export function EarVolumeRow({ ear, online, label = 'Volume du casque' }: { ear: Strip | undefined; online: boolean; label?: string }) {
  return (
    <CtlRow label={label}
      level={{ value: ear?.faderDb, text: fmtDb(ear?.faderDb), disabled: !ear || !online || ear.faderDb === null, onChange: (db) => ear && setEarVolume(ear, db) }}
      end={<Mute on={!!ear?.muted} label={ear?.muted ? 'Rétablir l’écoute' : 'Couper l’écoute'} disabled={!ear || !online} onClick={() => ear && toggleEar(ear)} />} />
  );
}

/** Régie: the level of this mic in everybody else's ears. */
export function MicLevelRow({ person }: { person: Person }) {
  return (
    <CtlRow label="Niveau du micro" title="Le niveau de ce micro dans les écoutes des autres"
      level={{ value: person.micDb, text: fmtDb(person.micDb), onChange: (micDb) => updatePerson(person.id, { micDb }) }} />
  );
}

/** A level setting (a default, a mic level…), in the same columns as the sound controls. */
export function LevelRow({ label, value, onChange }: { label: string; value: number; onChange: (db: number, final: boolean) => void }) {
  return <CtlRow label={label} level={{ value, text: fmtDb(value), onChange }} />;
}

/** A setting that is on or off, its switch in the same column as the others. */
export function SwitchRow({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return <CtlRow label={label} end={<Toggle label={label} on={on} onChange={onChange} />} />;
}
