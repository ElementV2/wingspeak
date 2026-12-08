import { useState } from 'react';
import { LISTEN_MUTE_DB, type AppState, type Person, type Strip } from '../../shared/types.ts';
import { getIdentity, send, setIdentity } from './api.ts';
import { Avatar, type StripIndex } from './Person.tsx';
import { DbSlider, Icon, Popover, Sheet, Toggle, fmtDb } from './ui.tsx';

// The participant's own bar, as on Discord: who I am, where I am, my mic and my ear,
// two big buttons (mute my mic, mute what I hear) and Réglages for everything else.

export function MeBar({ me, state, strips, online }: { me: Person; state: AppState; strips: StripIndex; online: boolean }) {
  const [settings, setSettings] = useState(false);
  const room = state.rooms.find((r) => r.members.includes(me.id));
  const mic = me.mic ? strips.sources.get(me.mic) : undefined;
  const ear = me.ear ? strips.mixes.get(me.ear) : undefined;
  const update = (patch: Partial<Person>) => send({ t: 'person.update', id: me.id, patch });
  const deaf = !!ear?.muted;
  // As on Discord: the headphones button also mutes the mic, and gives it back as it was.
  const memo = `wingspeak.micBeforeDeaf.${me.id}`;
  const deafen = () => {
    if (!ear) return;
    localStorage.setItem(memo, me.micMuted ? '1' : '0');
    send({ t: 'mix.mute', id: ear.id, muted: true });
    if (!me.micMuted) update({ micMuted: true });
  };
  const undeafen = (micMuted?: boolean) => {
    if (!ear) return;
    send({ t: 'mix.mute', id: ear.id, muted: false });
    const restore = micMuted ?? localStorage.getItem(memo) === '1';
    localStorage.removeItem(memo);
    if (me.micMuted !== restore) update({ micMuted: restore });
  };
  // Opening the mic while deafened brings the headphones back too.
  const toggleMic = () => (deaf && me.micMuted ? undeafen(false) : update({ micMuted: !me.micMuted }));
  return (
    <div className="group me-bar">
      <Avatar person={me} size={40} />
      <div className="who">
        <div className="name">{me.name}</div>
        <div className="where">{room ? <>Dans <b>{room.name}</b></> : 'Hors groupe'}</div>
      </div>
      <div className="routes">
        <span className={`route${me.micMuted ? ' off' : ''}`} title={mic ? `Micro : ${mic.label}${mic.name ? ' · ' + mic.name : ''}` : 'Aucun micro'}>
          <Icon name="mic" size={13} /> {mic ? mic.label : 'Aucun micro'}
        </span>
        <span className={`route${deaf ? ' off' : ''}`} title={ear ? `Écoute : ${ear.label}${ear.name ? ' · ' + ear.name : ''}` : 'Aucune écoute'}>
          <Icon name="ear" size={13} /> {ear ? `${ear.label} · ${ear.stereo ? 'stéréo' : 'mono'}` : 'Aucune écoute'}
        </span>
      </div>
      <div className="actions">
        <button type="button" className={`big-toggle${me.micMuted ? ' on' : ''}`} disabled={!me.mic}
          aria-pressed={me.micMuted} aria-label={me.micMuted ? 'Rétablir mon micro' : 'Couper mon micro'}
          title={me.micMuted ? 'Rétablir mon micro' : 'Couper mon micro'} onClick={toggleMic}>
          <Icon name={me.micMuted ? 'micOff' : 'mic'} size={20} stroke={2} />
        </button>
        <button type="button" className={`big-toggle${deaf ? ' on' : ''}`} disabled={!ear || !online}
          aria-pressed={deaf} aria-label={deaf ? 'Rétablir mon écoute et mon micro' : 'Couper mon écoute et mon micro'}
          title={deaf ? 'Rétablir mon écoute et mon micro' : 'Couper mon écoute et mon micro'} onClick={() => (deaf ? undeafen() : deafen())}>
          <Icon name={deaf ? 'earOff' : 'ear'} size={20} stroke={2} />
        </button>
        <button type="button" className="big-toggle" aria-label="Réglages" title="Réglages" onClick={() => setSettings(true)}>
          <Icon name="gear" size={20} stroke={2} />
        </button>
      </div>
      {settings && <MySettings me={me} state={state} strips={strips} online={online} onClose={() => setSettings(false)} />}
    </div>
  );
}

/** Everything about me in one place: my strips and name, then the levels. */
function MySettings({ me, state, strips, online, onClose }: { me: Person; state: AppState; strips: StripIndex; online: boolean; onClose: () => void }) {
  const [name, setName] = useState(me.name);
  const ear = me.ear ? strips.mixes.get(me.ear) : undefined;
  const update = (patch: Partial<Person>) => send({ t: 'person.update', id: me.id, patch });
  const people = Object.values(state.persons);
  const commitName = () => {
    const v = name.trim();
    if (v && v !== me.name) {
      update({ name: v });
      const id = getIdentity();
      if (id) setIdentity({ ...id, name: v });
    }
  };
  const option = (st: Strip, field: 'mic' | 'ear') => {
    const owner = people.find((p) => p[field] === st.id && p.id !== me.id);
    const output = st.kind === 'bus' || st.kind === 'mtx';
    return (
      <option key={st.id} value={st.id} disabled={!!owner}>
        {`${st.label}${st.name ? ' · ' + st.name : ''}${output ? (st.stereo ? ' (stéréo)' : ' (mono)') : ''}${owner ? ' — ' + owner.name : ''}`}
      </option>
    );
  };
  const leave = () => {
    const id = getIdentity();
    if (id) setIdentity({ ...id, personId: null });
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
            <select className="select boxed wider" value={me.mic ?? ''} aria-label="Mon micro" onChange={(e) => update({ mic: e.target.value || null })}>
              <option value="">Aucun</option>
              {[...strips.sources.values()].map((s) => option(s, 'mic'))}
            </select>
          </div>
          <div className="row">
            <span className="grow">Mon écoute</span>
            <select className="select boxed wider" value={me.ear ?? ''} aria-label="Mon écoute" onChange={(e) => update({ ear: e.target.value || null })}>
              <option value="">Aucune</option>
              {[...strips.mixes.values()].map((s) => option(s, 'ear'))}
            </select>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-title">Niveaux</div>
        <div className="group levels">
          <div className="row">
            <span className="lbl">M’entendre</span>
            <DbSlider label="Volume de ma propre voix dans mon écoute" value={me.selfDb ?? me.micDb}
              disabled={!me.mic || !me.hearSelf} onChange={(selfDb) => update({ selfDb })} />
            <span className="value">{me.hearSelf ? fmtDb(me.selfDb ?? me.micDb) : 'Coupé'}</span>
            <Toggle label="M’entendre moi-même" on={me.hearSelf} disabled={!me.mic || !me.ear} onChange={(hearSelf) => update({ hearSelf })} />
          </div>
          <div className="row">
            <span className="lbl">Volume du casque</span>
            <DbSlider label="Volume de mon écoute" value={ear?.faderDb}
              disabled={!ear || !online || ear.faderDb === null}
              onChange={(db) => ear && send({ t: 'mix.fader', id: ear.id, db })} />
            <span className="value">{fmtDb(ear?.faderDb)}</span>
            <span className="end-spacer" />
          </div>
        </div>
        <p className="note">{'« M’entendre » : votre propre voix dans votre casque. Pour régler quelqu’un d’autre dans votre casque, faites un clic droit sur lui.'}</p>
      </section>
    </Sheet>
  );
}

/**
 * Right click on someone, as on Discord: their volume in MY headphones, or not hearing them at all.
 * Changes only this listener's mix (the send from their mic to my bus).
 */
export function UserVolume({ me, person, x, y, onClose }: { me: Person; person: Person; x: number; y: number; onClose: () => void }) {
  const current = me.listen?.[person.id] ?? 0;
  const muted = current <= LISTEN_MUTE_DB;
  const set = (db: number | null) => send({ t: 'listen.set', listener: me.id, speaker: person.id, db });
  return (
    <Popover x={x} y={y} onClose={onClose} label={`Volume de ${person.name}`}>
      <div className="uv-head">
        <Avatar person={person} size={28} />
        <div className="stack">
          <span className="uv-name">{person.name}</span>
          <span className="uv-sub">Dans mon casque uniquement · double-clic : 0 dB</span>
        </div>
      </div>
      <div className="uv-row">
        <Icon name="ear" size={15} />
        <DbSlider label={`Volume de ${person.name} dans mon casque`} value={muted ? -144 : current} onChange={(db) => set(db)} />
        <span className="value">{muted ? 'Coupé' : fmtDb(current)}</span>
      </div>
      <hr />
      <button type="button" className={muted ? '' : 'danger'} onClick={() => set(muted ? null : -120)}>
        <Icon name={muted ? 'ear' : 'earOff'} size={14} /> {muted ? `Entendre ${person.name} à nouveau` : `Ne plus entendre ${person.name}`}
      </button>
    </Popover>
  );
}

/** Right click on myself: my own voice in my headphones. */
export function SelfVolume({ me, x, y, onClose }: { me: Person; x: number; y: number; onClose: () => void }) {
  const update = (patch: Partial<Person>) => send({ t: 'person.update', id: me.id, patch });
  return (
    <Popover x={x} y={y} onClose={onClose} label="M’entendre">
      <div className="uv-head">
        <Avatar person={me} size={28} />
        <div className="stack">
          <span className="uv-name">{me.name}</span>
          <span className="uv-sub">Ma propre voix dans mon casque · double-clic : 0 dB</span>
        </div>
      </div>
      <div className="uv-row">
        <Icon name="ear" size={15} />
        <DbSlider label="Volume de ma propre voix dans mon écoute" value={me.selfDb ?? me.micDb}
          disabled={!me.hearSelf} onChange={(selfDb) => update({ selfDb })} />
        <span className="value">{me.hearSelf ? fmtDb(me.selfDb ?? me.micDb) : 'Coupé'}</span>
      </div>
      <hr />
      <div className="uv-toggle">
        <span className="grow">M’entendre</span>
        <Toggle label="M’entendre moi-même" on={me.hearSelf} onChange={(hearSelf) => update({ hearSelf })} />
      </div>
    </Popover>
  );
}
