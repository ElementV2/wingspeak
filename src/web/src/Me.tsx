import { useState } from 'react';
import { LISTEN_MUTE_DB, MIN_DB, type AppState, type Person } from '../../shared/types.ts';
import { movePerson, patchIdentity, updatePerson } from './api.ts';
import { setListen, setSelfMonitor, toggleEar, toggleMic } from './audio.ts';
import { EarVolumeRow, SelfMonitorRow } from './Controls.tsx';
import { Avatar } from './Person.tsx';
import { stripOptions, type StripIndex } from './strips.ts';
import { DbSlider, Icon, Popover, Select, Sheet, fmtDb } from './ui.tsx';

// The participant's own bar, as on Discord: who I am, where I am, my mic and my ear,
// two big buttons (mute my mic, mute what I hear) and Réglages for everything else.

export function MeBar({ me, state, strips, online }: { me: Person; state: AppState; strips: StripIndex; online: boolean }) {
  const [settings, setSettings] = useState(false);
  const room = state.rooms.find((r) => r.members.includes(me.id));
  const mic = me.mic ? strips.sources.get(me.mic) : undefined;
  const ear = me.ear ? strips.mixes.get(me.ear) : undefined;
  const deaf = !!ear?.muted;
  return (
    <div className="group me-bar">
      <Avatar person={me} size={40} />
      <div className="who">
        <div className="name">{me.name}</div>
        <div className="where">{room ? <>Dans <b>{room.name}</b></> : 'Hors groupe'}</div>
      </div>
      <div className="routes">
        <span className={`route${me.micMuted ? ' off' : ''}`} title={mic ? `Micro : ${mic.label}` : 'Aucun micro'}>
          <Icon name="mic" size={13} /> {mic ? mic.label : 'Aucun micro'}
        </span>
        <span className={`route${deaf ? ' off' : ''}`} title={ear ? `Écoute : ${ear.label}` : 'Aucune écoute'}>
          <Icon name="ear" size={13} /> {ear ? ear.label : 'Aucune écoute'}
        </span>
      </div>
      <div className="actions">
        <button type="button" className={`big-toggle${me.micMuted ? ' on' : ''}`} disabled={!me.mic}
          aria-pressed={me.micMuted} aria-label={me.micMuted ? 'Rétablir mon micro' : 'Couper mon micro'}
          title={me.micMuted ? 'Rétablir mon micro' : 'Couper mon micro'} onClick={() => toggleMic(me)}>
          <Icon name={me.micMuted ? 'micOff' : 'mic'} size={20} stroke={2} />
        </button>
        <button type="button" className={`big-toggle${deaf ? ' on' : ''}`} disabled={!ear || !online}
          aria-pressed={deaf} aria-label={deaf ? 'Rétablir mon écoute et mon micro' : 'Couper mon écoute et mon micro'}
          title={deaf ? 'Rétablir mon écoute et mon micro' : 'Couper mon écoute et mon micro'} onClick={() => ear && toggleEar(ear)}>
          <Icon name={deaf ? 'earOff' : 'ear'} size={20} stroke={2} />
        </button>
        <button type="button" className="big-toggle" disabled={!room} aria-label="Sortir du groupe"
          title={room ? `Sortir de ${room.name}` : 'Vous n’êtes dans aucun groupe'} onClick={() => movePerson(me.id, null)}>
          <Icon name="leave" size={20} stroke={2} />
        </button>
        <button type="button" className="big-toggle" aria-label="Réglages" title="Réglages" onClick={() => setSettings(true)}>
          <Icon name="gear" size={20} stroke={2} />
        </button>
      </div>
      {settings && <MySettings me={me} strips={strips} online={online} onClose={() => setSettings(false)} />}
    </div>
  );
}

/** Everything about me in one place: my strips and name, then the levels. */
function MySettings({ me, strips, online, onClose }: { me: Person; strips: StripIndex; online: boolean; onClose: () => void }) {
  const [name, setName] = useState(me.name);
  const ear = me.ear ? strips.mixes.get(me.ear) : undefined;
  const update = (patch: Partial<Person>) => updatePerson(me.id, patch);
  const commitName = () => {
    const v = name.trim();
    if (v && v !== me.name) {
      update({ name: v });
      patchIdentity({ name: v });
    }
  };
  const leave = () => {
    patchIdentity({ personId: null });
    onClose();
  };

  return (
    <Sheet title="Réglages" medium onClose={() => { commitName(); onClose(); }} footer={
      <>
        <button type="button" className="btn ghost" onClick={leave}>Ce n’est pas moi</button>
        <span className="spacer" />
        <button type="button" className="btn primary" onClick={() => { commitName(); onClose(); }}>OK</button>
      </>
    }>
      <section className="section">
        <div className="section-title">Moi</div>
        <div className="group">
          <div className="row">
            <span className="grow">Nom</span>
            <input className="field wider" value={name} maxLength={30} aria-label="Nom"
              onChange={(e) => setName(e.target.value)} onBlur={commitName}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
          </div>
          <div className="row">
            <span className="grow">Mon micro</span>
            <Select className="boxed wider" value={me.mic ?? ''} label="Mon micro" onChange={(v) => update({ mic: v || null })}
              options={stripOptions({ kind: 'mic', index: strips, self: me.id, none: 'Aucun', lockTaken: true })} />
          </div>
          <div className="row">
            <span className="grow">Mon écoute</span>
            <Select className="boxed wider" value={me.ear ?? ''} label="Mon écoute" onChange={(v) => update({ ear: v || null })}
              options={stripOptions({ kind: 'ear', index: strips, self: me.id, none: 'Aucune', lockTaken: true })} />
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-title">Niveaux</div>
        <div className="group">
          <div className="row"><SelfMonitorRow person={me} /></div>
          <div className="row"><EarVolumeRow ear={ear} online={online} /></div>
        </div>
        <p className="note">{'« M’entendre » : votre propre voix dans votre casque. Pour régler quelqu’un d’autre dans votre casque, faites un clic droit sur lui.'}</p>
      </section>
    </Sheet>
  );
}

/**
 * The right-click popover on a person: their volume in MY headphones, and one action to stop or
 * start hearing them. Drawn once, for someone else (Discord's user volume) and for myself (M'entendre).
 */
function VolumePopover({ person, sub, label, on, db, onVolume, action, x, y, onClose }: {
  person: Person;
  sub: string;
  label: string;
  /** Heard at all; off, the slider sits at −∞ and moving it turns it back on. */
  on: boolean;
  db: number;
  onVolume: (db: number) => void;
  action: { stop: string; start: string; onToggle: () => void };
  x: number;
  y: number;
  onClose: () => void;
}) {
  return (
    <Popover x={x} y={y} onClose={onClose} label={label}>
      <div className="uv-head">
        <Avatar person={person} size={28} />
        <div className="stack">
          <span className="uv-name">{person.name}</span>
          <span className="uv-sub">{sub}</span>
        </div>
      </div>
      <div className="uv-row">
        <Icon name="ear" size={15} />
        <DbSlider label={label} value={on ? db : MIN_DB} onChange={onVolume} />
        <span className="value">{on ? fmtDb(db) : 'Coupé'}</span>
      </div>
      <hr />
      <button type="button" className={on ? 'danger' : ''} onClick={action.onToggle}>
        <span className="menu-ico"><Icon name={on ? 'earOff' : 'ear'} size={14} /></span>
        {on ? action.stop : action.start}
      </button>
    </Popover>
  );
}

/** Right click on someone, as on Discord: only this listener's mix (the send from their mic to my bus). */
export function UserVolume({ me, person, x, y, onClose }: { me: Person; person: Person; x: number; y: number; onClose: () => void }) {
  const db = me.listen?.[person.id] ?? 0;
  const on = db > LISTEN_MUTE_DB;
  return (
    <VolumePopover person={person} sub="Dans mon casque uniquement" label={`Volume de ${person.name} dans mon casque`}
      on={on} db={db} onVolume={(v) => setListen(me, person, v)} x={x} y={y} onClose={onClose}
      action={{ stop: `Ne plus entendre ${person.name}`, start: `Entendre ${person.name} à nouveau`, onToggle: () => setListen(me, person, on ? MIN_DB : null) }} />
  );
}

/** Right click on myself: my own voice in my headphones. */
export function SelfVolume({ me, x, y, onClose }: { me: Person; x: number; y: number; onClose: () => void }) {
  return (
    <VolumePopover person={me} sub="Ma propre voix dans mon casque" label="M’entendre : volume"
      on={me.hearSelf} db={me.selfDb ?? me.micDb} onVolume={(selfDb) => setSelfMonitor(me, { selfDb, hearSelf: true })} x={x} y={y} onClose={onClose}
      action={{ stop: 'Ne plus m’entendre', start: 'M’entendre', onToggle: () => setSelfMonitor(me, { hearSelf: !me.hearSelf }) }} />
  );
}
