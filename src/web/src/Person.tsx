import { useState } from 'react';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { LISTEN_MUTE_DB, type ClientPresence, type Person, type Strip } from '../../shared/types.ts';
import { PALETTE } from '../../shared/colors.ts';
import { send } from './api.ts';
import { EditableText, Icon, Menu, Mute, DbSlider, Toggle, fmtDb, initials, type IconName, type MenuItem } from './ui.tsx';

export interface StripIndex {
  sources: Map<string, Strip>;
  mixes: Map<string, Strip>;
  owner: Map<string, Person>; // strip id → person using it
}

/** A strip in a list of choices: "Bus 1 — Réal" when someone has it, "Bus 16 — Ear invité" otherwise. */
export function stripChoice(st: Strip, owner?: string): string {
  const extra = owner ?? st.name.trim();
  return extra ? `${st.label} — ${extra}` : st.label;
}

export function Avatar({ person, size = 24 }: { person: Pick<Person, 'name' | 'color'>; size?: number }) {
  return (
    <div className="person-dot" style={{ background: PALETTE[person.color % PALETTE.length], width: size, height: size, fontSize: size * 0.42 }}>
      {initials(person.name)}
    </div>
  );
}

export function PersonRow({ person, hears, strips, regie, me, canDrag, draggedBy, dropTarget, online, mine, onContext }: {
  person: Person;
  hears: Person[] | undefined;
  /** My own volume for this person (dB offset in my ear), when I am someone. */
  mine?: number;
  /** Right click: my volume for this person, as on Discord. */
  onContext?: (x: number, y: number) => void;
  strips: StripIndex;
  regie: boolean;
  me: boolean;
  canDrag: boolean;
  draggedBy: ClientPresence | undefined;
  dropTarget: boolean;
  online: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  // Dragged to another group (no reordering: groups are alphabetical); a strip can be dropped on it.
  const drag = useDraggable({ id: `p:${person.id}`, disabled: !canDrag });
  const drop = useDroppable({ id: `p:${person.id}` });
  const setNodeRef = (el: HTMLElement | null) => {
    drag.setNodeRef(el);
    drop.setNodeRef(el);
  };
  const { attributes, listeners, isDragging } = drag;
  const mic = person.mic ? strips.sources.get(person.mic) : undefined;
  const ear = person.ear ? strips.mixes.get(person.ear) : undefined;
  // Settings on the rows are the régie's tools. A participant sets everything in the panel at
  // the top; in the groups their row only shows them (and can be dragged).
  const editable = regie;
  const update = (patch: Partial<Person>) => send({ t: 'person.update', id: person.id, patch });

  // As on Discord, the régie mutes people, it does not take their strips away.
  // Cutting someone's ear (deafen) also cuts their mic; giving it back gives both back.
  const deaf = !!ear?.muted;
  const menuItems: MenuItem[] = [
    { label: open ? 'Masquer les réglages' : 'Afficher les réglages', icon: 'chevron', onClick: () => setOpen(!open) },
    { separator: true },
    ...(person.mic ? [{
      label: person.micMuted ? 'Rétablir le micro' : 'Couper le micro',
      icon: (person.micMuted ? 'mic' : 'micOff') as IconName,
      onClick: () => update({ micMuted: !person.micMuted }),
    }] : []),
    ...(ear ? [{
      label: deaf ? 'Rétablir l’écoute' : 'Couper l’écoute',
      icon: (deaf ? 'ear' : 'earOff') as IconName,
      onClick: () => {
        send({ t: 'mix.mute', id: ear.id, muted: !deaf });
        if (person.mic && person.micMuted === deaf) update({ micMuted: !deaf });
      },
    }] : []),
    { separator: true },
    { label: 'Sortir du groupe', icon: 'person', onClick: () => send({ t: 'person.move', id: person.id, roomId: null, index: 1e9 }) },
    { swatches: { colors: PALETTE, onPick: (color) => update({ color }) } },
    { separator: true },
    { label: 'Supprimer', icon: 'trash', danger: true, onClick: () => send({ t: 'person.delete', id: person.id }) },
  ];

  return (
    <div
      ref={setNodeRef}
      className={`person${me ? ' me' : ''}${isDragging ? ' ghost' : ''}${dropTarget ? ' drop' : ''}${draggedBy ? ' locked' : ''}`}
      {...attributes}
      {...listeners}
      aria-roledescription={canDrag ? 'personne déplaçable' : 'personne'}
      aria-label={person.name}
      onContextMenu={(e) => {
        e.preventDefault();
        if (onContext) onContext(e.clientX, e.clientY);
        else if (regie) setMenu(new DOMRect(e.clientX, e.clientY, 0, 0)); // the régie gets the person's menu
      }}
    >
      {draggedBy && <span className="pill accent by">{draggedBy.name} déplace…</span>}
      <div className="line">
        <Avatar person={person} />
        <div className="who">
          <div className="name">
            {regie ? (
              <EditableText value={person.name} onCommit={(name) => update({ name })} />
            ) : (
              <span>{person.name}</span>
            )}
            {me && <span className="pill small quiet">Moi</span>}
            {person.broadcast && <span className="pill small warn">Parle à tous</span>}
            {mine !== undefined && mine !== 0 && (
              <span className={`pill small ${mine <= LISTEN_MUTE_DB ? 'mine-off' : 'quiet'}`} title="Réglé dans mon casque uniquement">
                {mine <= LISTEN_MUTE_DB ? 'Coupé pour moi' : fmtDb(mine)}
              </span>
            )}
          </div>
          <div className="meta">
            <span title={mic ? `Micro : ${mic.label}` : 'Micro'} style={person.micMuted ? { color: 'var(--red)' } : undefined}>
              <Icon name="mic" size={12} />
              {person.mic ? (mic ? mic.label : `${person.mic} introuvable`) : 'Aucun micro'}
            </span>
            <span title={ear ? `Écoute : ${ear.label}` : 'Écoute'} style={ear?.muted ? { color: 'var(--red)' } : undefined}>
              <Icon name="ear" size={12} />
              {person.ear ? (ear ? ear.label : `${person.ear} introuvable`) : 'Aucune écoute'}
            </span>
          </div>
        </div>
        <div className="tools" onPointerDown={(e) => e.stopPropagation()}>
          {ear?.muted && (
            // Headphones cut (deafened): shown next to the mic, as on Discord.
            <span className="mic-state off" role="img" aria-label="Écoute coupée" title="Écoute coupée">
              <Icon name="earOff" size={15} stroke={2} />
            </span>
          )}
          {person.mic && (editable ? (
            <Mute icon="mic" on={person.micMuted} label={person.micMuted ? 'Rétablir le micro' : 'Couper le micro'}
              onClick={() => update({ micMuted: !person.micMuted })} />
          ) : (
            // Someone else's mic: its state, not a button one cannot press.
            <span className={`mic-state${person.micMuted ? ' off' : ''}`} role="img" aria-label={person.micMuted ? 'Micro coupé' : 'Micro ouvert'}
              title={person.micMuted ? 'Micro coupé' : 'Micro ouvert'}>
              <Icon name={person.micMuted ? 'micOff' : 'mic'} size={15} stroke={2} />
            </span>
          ))}
          {editable && (
            <button type="button" className="iconbtn" aria-label="Réglages" aria-expanded={open} title="Réglages" onClick={() => setOpen(!open)}>
              <Icon name="chevron" size={14} style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform .2s' }} />
            </button>
          )}
          {regie && (
            <button type="button" className="iconbtn" aria-label="Plus" title="Plus" onClick={(e) => setMenu(e.currentTarget.getBoundingClientRect())}>
              <Icon name="more" size={15} />
            </button>
          )}
        </div>
      </div>
      {open && editable && (
        <div className="details" onPointerDown={(e) => e.stopPropagation()}>
          {regie && (
            <div className="assign">
              <StripSelect kind="mic" regie={regie} value={person.mic} strips={strips} owner={person.id} onChange={(mic) => update({ mic })} />
              <StripSelect kind="ear" regie={regie} value={person.ear} strips={strips} owner={person.id} onChange={(ear) => update({ ear })} />
            </div>
          )}
          {person.ear && (
            <div className="drow top">
              <span className="label">Entend</span>
              <span className="hears">
                {hears && hears.length
                  ? hears.map((h) => <span key={h.id} className="pill small quiet">{h.id === person.id ? 'Soi-même' : h.name}</span>)
                  : <span className="tertiary">Personne pour l’instant</span>}
              </span>
            </div>
          )}
          {person.ear && person.mic && (
            <div className="dslider">
              <div className="drow">
                <span className="label grow">S’entendre soi-même</span>
                {person.hearSelf && <span className="value">{fmtDb(person.selfDb ?? person.micDb)}</span>}
                <Toggle label="S’entendre soi-même" on={person.hearSelf} onChange={(hearSelf) => update({ hearSelf })} />
              </div>
              {person.hearSelf && (
                <DbSlider label="Volume de sa propre voix dans son écoute" value={person.selfDb ?? person.micDb}
                  onChange={(selfDb) => update({ selfDb })} />
              )}
            </div>
          )}
          {regie && person.mic && (
            <div className="drow">
              <span className="label grow">Parle à tous les groupes</span>
              <Toggle label="Parle à tous les groupes" on={person.broadcast} onChange={(broadcast) => update({ broadcast })} />
            </div>
          )}
          {person.mic && (
            <div className="dslider">
              <div className="drow">
                <span className="label grow" title="Le niveau de ce micro dans les écoutes des autres">Niveau du micro</span>
                <span className="value">{fmtDb(person.micDb)}</span>
                {person.ear && <span className="mute-spacer" />}
              </div>
              <DbSlider label="Niveau du micro dans les écoutes" value={person.micDb} onChange={(micDb) => update({ micDb })} />
            </div>
          )}
          {person.ear && ear && (
            <div className="dslider">
              <div className="drow">
                <span className="label grow" title="Le volume du bus de cette écoute">Volume de l’écoute</span>
                <span className="value">{fmtDb(ear.faderDb)}</span>
                <Mute on={ear.muted} label={ear.muted ? 'Rétablir l’écoute' : 'Couper l’écoute'} disabled={!online}
                  onClick={() => send({ t: 'mix.mute', id: ear.id, muted: !ear.muted })} />
              </div>
              <DbSlider label="Volume de l’écoute" value={ear.faderDb} disabled={!online || ear.faderDb === null}
                onChange={(db) => send({ t: 'mix.fader', id: ear.id, db })} />
            </div>
          )}
          {!person.mic && !person.ear && <span className="label">Aucun micro ni écoute attribué.</span>}
        </div>
      )}
      {menu && <Menu anchor={menu} items={menuItems} onClose={() => setMenu(null)} />}
    </div>
  );
}

function StripSelect({ kind, value, strips, owner, onChange, regie }: {
  kind: 'mic' | 'ear';
  regie: boolean;
  value: string | null;
  strips: StripIndex;
  owner: string;
  onChange: (v: string | null) => void;
}) {
  const list = [...(kind === 'mic' ? strips.sources : strips.mixes).values()];
  return (
    <label className="pill">
      <Icon name={kind} size={12} />
      <select className="select"
        aria-label={kind === 'mic' ? 'Micro' : 'Écoute'}
        value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{kind === 'mic' ? 'Aucun micro' : 'Aucune écoute'}</option>
        {list.map((st) => {
          const who = strips.owner.get(st.id);
          const taken = who && who.id !== owner ? ` — ${who.name}` : '';
          // Only the régie may take a strip from someone else.
          return <option key={st.id} value={st.id} disabled={!!taken && !regie}>{stripChoice(st, taken ? who!.name : undefined)}</option>;
        })}
      </select>
    </label>
  );
}
