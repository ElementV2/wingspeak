import { useState } from 'react';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { LISTEN_MUTE_DB, type ClientPresence, type Person } from '../../shared/types.ts';
import { PALETTE } from '../../shared/colors.ts';
import { movePerson, send, updatePerson } from './api.ts';
import { toggleEar, toggleMic } from './audio.ts';
import { EarVolumeRow, MicLevelRow, SelfMonitorRow, SwitchRow } from './Controls.tsx';
import { fmtDb, initials } from './format.ts';
import { routeLabel, routeText, stripOptions, type StripIndex } from './strips.ts';
import { EditableText, Icon, Menu, Mute, Select, useConfirm, type IconName, type MenuItem } from './ui.tsx';

export function Avatar({ person, size = 24 }: { person: Pick<Person, 'name' | 'color'>; size?: number }) {
  return (
    <div className="person-dot" style={{ background: PALETTE[person.color % PALETTE.length], width: size, height: size, fontSize: size * 0.42 }}>
      {initials(person.name)}
    </div>
  );
}

export function PersonRow({ person, strips, regie, me, canDrag, draggedBy, dropTarget, landed, online, mine, onContext }: {
  person: Person;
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
  /** Just received a drop: lights up a moment. */
  landed?: boolean;
  online: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [renaming, setRenaming] = useState(false);
  const confirm = useConfirm();
  // Dragged to another group (no reordering: groups are alphabetical); a strip can be dropped on it.
  const drag = useDraggable({ id: `p:${person.id}`, disabled: !canDrag });
  const drop = useDroppable({ id: `p:${person.id}` });
  const setNodeRef = (el: HTMLElement | null) => {
    drag.setNodeRef(el);
    drop.setNodeRef(el);
    // Only keys pressed on the row itself start a keyboard drag, not a space typed in a field of the row.
    drag.setActivatorNodeRef(el);
  };
  const { attributes, listeners, isDragging } = drag;
  const mic = person.mic ? strips.sources.get(person.mic) : undefined;
  const ear = person.ear ? strips.mixes.get(person.ear) : undefined;
  // Settings on the rows are the régie's tools. A participant sets everything in the panel at
  // the top; in the groups their row only shows them (and can be dragged).
  const update = (patch: Partial<Person>) => updatePerson(person.id, patch);

  // As on Discord, the régie mutes people, it does not take their strips away
  // (the rules between mic and ear are the server's, see audio.ts).
  const deaf = !!ear?.muted;
  const menuItems: MenuItem[] = [
    { label: open ? 'Masquer les réglages' : 'Afficher les réglages', icon: 'chevron', onClick: () => setOpen(!open) },
    { label: 'Renommer…', icon: 'pencil', onClick: () => setRenaming(true) },
    { separator: true },
    ...(person.mic ? [{
      label: person.micMuted ? 'Rétablir le micro' : 'Couper le micro',
      icon: (person.micMuted ? 'mic' : 'micOff') as IconName,
      onClick: () => toggleMic(person),
    }] : []),
    ...(ear ? [{
      label: deaf ? 'Rétablir l’écoute' : 'Couper l’écoute',
      icon: (deaf ? 'ear' : 'earOff') as IconName,
      onClick: () => toggleEar(ear),
    }] : []),
    { separator: true },
    { label: 'Sortir du groupe', icon: 'leave', onClick: () => movePerson(person.id, null) },
    { swatches: { colors: PALETTE, current: person.color % PALETTE.length, onPick: (color) => update({ color }) } },
    { separator: true },
    { label: 'Supprimer…', icon: 'trash', danger: true, onClick: () => confirm.ask({
      title: `Supprimer ${person.name} ?`,
      text: `${person.name} disparaît de la liste et n’entend plus personne. Son micro et son écoute redeviennent libres.`,
      confirm: 'Supprimer',
      danger: true,
      onConfirm: () => send({ t: 'person.delete', id: person.id }),
    }) },
  ];

  /** A right click (or the Menu key): my volume for this person, or for the régie the person's menu. */
  const openContext = (x: number, y: number) => {
    if (onContext) onContext(x, y);
    else if (regie) setMenu(new DOMRect(x, y, 0, 0));
  };

  // The menu and the confirmation are drawn beside the row, not in it: React events bubble through
  // portals, and a press in them must never reach the row's drag handlers.
  return (
    <>
    <div
      ref={setNodeRef}
      className={`person${me ? ' me' : ''}${isDragging ? ' ghost' : ''}${dropTarget ? ' drop' : ''}${landed ? ' landed' : ''}${draggedBy ? ' locked' : ''}`}
      {...attributes}
      {...listeners}
      // A row one can neither move nor press is a plain group, not a button that does nothing.
      role={canDrag || onContext ? 'button' : 'group'}
      aria-haspopup={!canDrag && onContext ? 'dialog' : undefined}
      aria-roledescription={canDrag ? 'personne déplaçable' : 'personne'}
      onContextMenu={(e) => {
        e.preventDefault();
        openContext(e.clientX, e.clientY);
      }}
      onClick={(e) => {
        // A finger has no right click (iPhones don't even send one on a long press): a tap on someone
        // opens my volume for them. Not on the row's own buttons, not for the régie (its menu is "…").
        if (regie || !onContext || !matchMedia('(pointer: coarse)').matches) return;
        if ((e.target as Element).closest('button, input, [role=slider], [role=switch]')) return;
        openContext(e.clientX, e.clientY);
      }}
      onKeyDown={(e) => {
        // The keyboard's own way to a right click (Menu key, Shift+F10), at the row. A row that
        // cannot be moved has nothing else to do: Enter and Space open my volume for this person too.
        // The drag's own keys (Space, Enter, arrows) go on to dnd-kit: this handler replaces its listener.
        const press = !canDrag && !!onContext && (e.key === 'Enter' || e.key === ' ');
        if (e.target !== e.currentTarget || (!press && !(e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')))) {
          listeners?.onKeyDown?.(e);
          return;
        }
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        openContext(r.left + 48, r.top + r.height / 2);
      }}
    >
      {draggedBy && <span className="pill accent by">{draggedBy.name} déplace…</span>}
      <div className="line">
        <Avatar person={person} />
        <div className="who">
          <div className="name">
            {regie ? (
              <EditableText value={person.name} onCommit={(name) => update({ name })} editing={renaming} onEditingChange={setRenaming} />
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
            <span className={person.micMuted ? 'off' : ''} title={routeText('mic', person.mic, mic)}>
              <Icon name="mic" size={12} />
              <span className="trunc">{routeLabel('mic', person.mic, mic)}</span>
            </span>
            <span className={ear?.muted ? 'off' : ''} title={routeText('ear', person.ear, ear)}>
              <Icon name="ear" size={12} />
              <span className="trunc">{routeLabel('ear', person.ear, ear)}</span>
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
          {person.mic && (regie ? (
            <Mute icon="mic" on={person.micMuted} label={person.micMuted ? 'Rétablir le micro' : 'Couper le micro'}
              onClick={() => toggleMic(person)} />
          ) : (
            // Someone else's mic: its state, not a button one cannot press.
            <span className={`mic-state${person.micMuted ? ' off' : ''}`} role="img" aria-label={person.micMuted ? 'Micro coupé' : 'Micro ouvert'}
              title={person.micMuted ? 'Micro coupé' : 'Micro ouvert'}>
              <Icon name={person.micMuted ? 'micOff' : 'mic'} size={15} stroke={2} />
            </span>
          ))}
          {regie && (
            <button type="button" className={`iconbtn disclosure${open ? ' open' : ''}`} aria-label="Réglages" aria-expanded={open} title="Réglages" onClick={() => setOpen(!open)}>
              <Icon name="chevron" size={14} />
            </button>
          )}
          {regie && (
            <button type="button" className="iconbtn" aria-label="Plus" title="Plus" onClick={(e) => setMenu(e.currentTarget.getBoundingClientRect())}>
              <Icon name="more" size={15} />
            </button>
          )}
        </div>
      </div>
      {open && regie && (
        <div className="details" onPointerDown={(e) => e.stopPropagation()}>
          <div className="assign">
            <StripSelect kind="mic" value={person.mic} strips={strips} owner={person.id} onChange={(mic) => update({ mic })} />
            <StripSelect kind="ear" value={person.ear} strips={strips} owner={person.id} onChange={(ear) => update({ ear })} />
          </div>
          {person.ear && person.mic && <SelfMonitorRow person={person} label="S’entendre" />}
          {person.mic && <MicLevelRow person={person} />}
          {person.ear && ear && <EarVolumeRow ear={ear} online={online} label="Volume de l’écoute" />}
          {person.mic && <SwitchRow label="Parle à tous les groupes" on={person.broadcast} onChange={(broadcast) => update({ broadcast })} />}
          {!person.mic && !person.ear && <span className="label">Aucun micro ni écoute attribué.</span>}
        </div>
      )}
    </div>
    {menu && <Menu anchor={menu} items={menuItems} onClose={() => setMenu(null)} />}
    {confirm.sheet}
    </>
  );
}

/** The régie's lists of a person's strips; the régie may take a strip from someone else. */
function StripSelect({ kind, value, strips, owner, onChange }: {
  kind: 'mic' | 'ear';
  value: string | null;
  strips: StripIndex;
  owner: string;
  onChange: (v: string | null) => void;
}) {
  return (
    <span className="pill">
      <Icon name={kind} size={12} />
      <Select label={kind === 'mic' ? 'Micro' : 'Écoute'} value={value ?? ''} onChange={(v) => onChange(v || null)}
        options={stripOptions({ kind, index: strips, self: owner, none: kind === 'mic' ? 'Aucun micro' : 'Aucune écoute', lockTaken: false })} />
    </span>
  );
}
