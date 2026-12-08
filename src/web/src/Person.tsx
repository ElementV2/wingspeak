import { useState } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { ClientPresence, Person, Strip } from '../../shared/types.ts';
import { PALETTE } from '../../shared/colors.ts';
import { send } from './api.ts';
import { EditableText, Icon, Menu, Mute, Slider, fmtDb, initials, type MenuItem } from './ui.tsx';

export interface StripIndex {
  sources: Map<string, Strip>;
  mixes: Map<string, Strip>;
  owner: Map<string, Person>; // strip id → person using it
}

export function stripText(st: Strip | undefined, fallbackId: string | null, personName = ''): string {
  if (!st) return fallbackId ? `${fallbackId} (introuvable)` : '';
  // "Ch 3", or "Ch 3 · Talkback" when the strip name says something the person's name does not.
  const n = st.name.trim();
  const redundant = !n || (!!personName && n.toLowerCase().includes(personName.trim().toLowerCase()));
  return redundant ? st.label : `${st.label} · ${n}`;
}

export function Avatar({ person, size = 22 }: { person: Pick<Person, 'name' | 'color'>; size?: number }) {
  return (
    <div className="person-dot" style={{ background: PALETTE[person.color % PALETTE.length], width: size, height: size, fontSize: size * 0.42 }}>
      {initials(person.name)}
    </div>
  );
}

export function PersonRow({ person, strips, regie, me, canDrag, draggedBy, dropTarget, online }: {
  person: Person;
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
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `p:${person.id}`,
    disabled: !canDrag,
  });
  const mic = person.mic ? strips.sources.get(person.mic) : undefined;
  const ear = person.ear ? strips.mixes.get(person.ear) : undefined;
  const editable = regie || me;
  const update = (patch: Partial<Person>) => send({ t: 'person.update', id: person.id, patch });

  const menuItems: MenuItem[] = [
    { label: open ? 'Masquer les réglages' : 'Afficher les réglages', icon: 'chevron', onClick: () => setOpen(!open) },
    { separator: true },
    { swatches: { colors: PALETTE, onPick: (color) => update({ color }) } },
    { separator: true },
    ...(person.mic ? [{ label: 'Retirer le micro', icon: 'mic' as const, onClick: () => update({ mic: null }) }] : []),
    ...(person.ear ? [{ label: 'Retirer l’écoute', icon: 'ear' as const, onClick: () => update({ ear: null }) }] : []),
    { label: 'Sortir du groupe', icon: 'person', onClick: () => send({ t: 'person.move', id: person.id, roomId: null, index: 1e9 }) },
    { separator: true },
    { label: 'Supprimer', icon: 'trash', danger: true, onClick: () => send({ t: 'person.delete', id: person.id }) },
  ];

  return (
    <div
      ref={setNodeRef}
      className={`person${me ? ' me' : ''}${isDragging ? ' ghost' : ''}${dropTarget ? ' drop' : ''}${draggedBy ? ' locked' : ''}`}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
      aria-roledescription={canDrag ? 'personne déplaçable' : 'personne'}
      aria-label={person.name}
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
            {me && <span className="pill quiet">Moi</span>}
            {person.broadcast && <span className="pill warn">Parle à tous</span>}
          </div>
          <div className="meta">
            <span title={mic ? `Micro : ${mic.label}${mic.name ? ' · ' + mic.name : ''}` : 'Micro'} style={person.micMuted ? { color: 'var(--red)' } : undefined}>
              <Icon name="mic" size={12} />
              {person.mic ? stripText(mic, person.mic, person.name) : 'Aucun micro'}
            </span>
            <span title={ear ? `Écoute : ${ear.label}${ear.name ? ' · ' + ear.name : ''}` : 'Écoute'} style={ear?.muted ? { color: 'var(--red)' } : undefined}>
              <Icon name="ear" size={12} />
              {person.ear ? `${stripText(ear, person.ear, person.name)}${ear ? (ear.stereo ? ' · stéréo' : ' · mono') : ''}` : 'Aucune écoute'}
            </span>
          </div>
        </div>
        <div className="tools" onPointerDown={(e) => e.stopPropagation()}>
          {regie && (
            <button type="button" className={`iconbtn${person.broadcast ? ' active orange' : ''}`} aria-pressed={person.broadcast}
              title="Parle à tous les groupes" aria-label="Parle à tous les groupes" onClick={() => update({ broadcast: !person.broadcast })}>
              <Icon name="broadcast" size={15} />
            </button>
          )}
          <button type="button" className={`iconbtn${person.hearSelf ? ' active' : ''}`} aria-pressed={person.hearSelf}
            title="S’entendre soi-même" aria-label="S’entendre soi-même" disabled={!editable}
            onClick={() => update({ hearSelf: !person.hearSelf })}>
            <Icon name="self" size={15} />
          </button>
          {person.mic && (
            <Mute icon="mic" on={person.micMuted} label={person.micMuted ? 'Rétablir le micro' : 'Couper le micro'}
              disabled={!editable} onClick={() => update({ micMuted: !person.micMuted })} />
          )}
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
              <StripSelect kind="mic" value={person.mic} strips={strips} owner={person.id} onChange={(mic) => update({ mic })} />
              <StripSelect kind="ear" value={person.ear} strips={strips} owner={person.id} onChange={(ear) => update({ ear })} />
            </div>
          )}
          {person.mic && (
            <>
              <span className="label">Niveau du micro</span>
              <Slider label="Niveau du micro dans les écoutes" value={person.micDb} min={-60} max={10} format={fmtDb}
                onChange={(micDb, final) => final && update({ micDb })} />
              <span className="value">{fmtDb(person.micDb)}</span>
            </>
          )}
          {person.ear && ear && (
            <>
              <span className="label">Volume de l’écoute</span>
              <Slider label="Volume de l’écoute" value={ear.faderDb ?? -90} min={-90} max={10} curve="fader" format={fmtDb}
                disabled={!online || ear.faderDb === null}
                onChange={(db, final) => send({ t: 'mix.fader', id: ear.id, db: final && db <= -89.5 ? -144 : db })} />
              <span className="value" style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'flex-end' }}>
                {fmtDb(ear.faderDb)}
                <Mute on={ear.muted} label={ear.muted ? 'Rétablir l’écoute' : 'Couper l’écoute'} disabled={!online}
                  onClick={() => send({ t: 'mix.mute', id: ear.id, muted: !ear.muted })} />
              </span>
            </>
          )}
          {!person.mic && !person.ear && !regie && <span className="label">Aucun micro ni écoute attribué.</span>}
        </div>
      )}
      {menu && <Menu anchor={menu} items={menuItems} onClose={() => setMenu(null)} />}
    </div>
  );
}

function StripSelect({ kind, value, strips, owner, onChange }: {
  kind: 'mic' | 'ear';
  value: string | null;
  strips: StripIndex;
  owner: string;
  onChange: (v: string | null) => void;
}) {
  const list = [...(kind === 'mic' ? strips.sources : strips.mixes).values()];
  return (
    <label className="pill" style={{ paddingRight: 0, gap: 2 }}>
      <Icon name={kind} size={12} />
      <select className="select" style={{ textAlign: 'left', textAlignLast: 'left', height: 18, maxWidth: 210 }}
        aria-label={kind === 'mic' ? 'Micro' : 'Écoute'}
        value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{kind === 'mic' ? 'Aucun micro' : 'Aucune écoute'}</option>
        {list.map((st) => {
          const who = strips.owner.get(st.id);
          const taken = who && who.id !== owner ? ` — ${who.name}` : '';
          const stereo = kind === 'ear' ? (st.stereo ? ' (stéréo)' : ' (mono)') : st.stereo ? ' (stéréo)' : '';
          return <option key={st.id} value={st.id}>{`${st.label}${st.name ? ' · ' + st.name : ''}${stereo}${taken}`}</option>;
        })}
      </select>
    </label>
  );
}
