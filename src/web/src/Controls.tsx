import { useRef, type ReactNode } from 'react';
import { MIN_DB, type Person, type Strip } from '../../shared/types.ts';
import { updatePerson } from './api.ts';
import { setEarMuted, setEarVolume, setSelfMonitor, toggleEar } from './audio.ts';
import { fmtDb } from './format.ts';
import { stripOptions, type StripIndex } from './strips.ts';
import { DbSlider, Mute, Select, SettingRow, Toggle } from './ui.tsx';

// A person's controls, drawn once and used wherever they appear (a participant's Réglages, the
// régie's settings of a person, arriving): their strips, and the sound. Every line has the same columns, so they all line up:
//   label · slider · value · end slot (a switch or a mute, same width)

interface Level {
  value: number | null | undefined;
  onChange: (db: number, final: boolean) => void;
  /** Can be cut: cut, the slider sits at −∞ and reads « Coupé »; moving it turns it back on (onChange does). */
  on?: boolean;
  disabled?: boolean;
}

/**
 * A level: slider and value, the same everywhere (a right click, Réglages, the régie).
 * One rule for « cut »: slider at the bottom, « Coupé », and moving the slider turns it back on.
 */
export function LevelSlider({ label, level }: { label: string; level: Level }) {
  const cut = level.on === false;
  return (
    <>
      <DbSlider label={label} value={cut ? MIN_DB : level.value} disabled={level.disabled} onChange={level.onChange} />
      <span className="value">{cut ? 'Coupé' : fmtDb(level.value)}</span>
    </>
  );
}

function CtlRow({ label, title, level, end }: {
  label: string;
  title?: string;
  /** Without a level, the label takes the room (a switch line). */
  level?: Level;
  end?: ReactNode;
}) {
  return (
    <div className="ctl">
      <span className={`ctl-label${level ? '' : ' grow'}`} title={title}>{label}</span>
      {level && <LevelSlider label={label} level={level} />}
      <span className="ctl-end">{end}</span>
    </div>
  );
}

/** Their own voice in their own ear: volume and on/off. */
export function SelfMonitorRow({ person, label = 'M’entendre' }: { person: Person; label?: string }) {
  const level = person.selfDb ?? person.micDb;
  return (
    <CtlRow label={label}
      level={{ value: level, on: person.hearSelf, disabled: !person.mic || !person.ear, onChange: (selfDb) => setSelfMonitor(person, { selfDb, hearSelf: true }) }}
      end={<Toggle label={label} on={person.hearSelf} disabled={!person.mic || !person.ear} onChange={(hearSelf) => setSelfMonitor(person, { hearSelf })} />} />
  );
}

/** The bus feeding their headphones: volume and cut (the cut follows the deafen rules). */
export function EarVolumeRow({ ear, online, label = 'Volume du casque' }: { ear: Strip | undefined; online: boolean; label?: string }) {
  // Moving the slider of a cut ear gives it back: asked once per drag, not with every move.
  const unmuting = useRef(false);
  if (!ear?.muted) unmuting.current = false;
  return (
    <CtlRow label={label}
      level={{
        value: ear?.faderDb, on: !ear?.muted, disabled: !ear || !online || ear.faderDb === null,
        onChange: (db) => {
          if (!ear) return;
          if (ear.muted && !unmuting.current) {
            unmuting.current = true;
            setEarMuted(ear, false); // the deafen rules give the mic back as it was
          }
          setEarVolume(ear, db);
        },
      }}
      end={<Mute on={!!ear?.muted} label={ear?.muted ? 'Rétablir l’écoute' : 'Couper l’écoute'} disabled={!ear || !online} onClick={() => ear && toggleEar(ear)} />} />
  );
}

/** Régie: the level of this mic in everybody else's ears. */
export function MicLevelRow({ person }: { person: Person }) {
  return (
    <CtlRow label="Niveau du micro" title="Le niveau de ce micro dans les écoutes des autres"
      level={{ value: person.micDb, onChange: (micDb) => updatePerson(person.id, { micDb }) }} />
  );
}

/** A level setting (a default, a mic level…), in the same columns as the sound controls. */
export function LevelRow({ label, value, onChange }: { label: string; value: number; onChange: (db: number, final: boolean) => void }) {
  return <CtlRow label={label} level={{ value, onChange }} />;
}

/** A setting that is on or off, its switch in the same column as the others. */
export function SwitchRow({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return <CtlRow label={label} end={<Toggle label={label} on={on} onChange={onChange} />} />;
}

/**
 * The two rows that choose a person's mic and ear, the same wherever a person is set up (arriving,
 * one's own settings, the régie creating someone). Rows of a .group; `width` is the lists' size class.
 */
export function StripFields({ mic, ear, onMic, onEar, index, self, lockTaken, labels, none, width = 'wide', autoFocus }: {
  mic: string | null;
  ear: string | null;
  onMic: (id: string | null) => void;
  onEar: (id: string | null) => void;
  index: StripIndex;
  self?: string;
  lockTaken: boolean;
  labels: [string, string];
  none: [string, string];
  width?: 'wide' | 'wider';
  autoFocus?: boolean;
}) {
  return (
    <>
      <SettingRow label={labels[0]}>
        <Select className={`boxed ${width}`} autoFocus={autoFocus} value={mic ?? ''} label={labels[0]} onChange={(v) => onMic(v || null)}
          options={stripOptions({ kind: 'mic', index, self, none: none[0], lockTaken })} />
      </SettingRow>
      <SettingRow label={labels[1]}>
        <Select className={`boxed ${width}`} value={ear ?? ''} label={labels[1]} onChange={(v) => onEar(v || null)}
          options={stripOptions({ kind: 'ear', index, self, none: none[1], lockTaken })} />
      </SettingRow>
    </>
  );
}
