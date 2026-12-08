import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCorners, pointerWithin, useDroppable, useSensor, useSensors,
  type CollisionDetection, type DragEndEvent, type DragOverEvent, type DragStartEvent,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable';
import type { AppState, ClientPresence, ConsoleInfo, Person, Room, Strip } from '../../shared/types.ts';
import { PALETTE } from '../../shared/colors.ts';
import { send, setPending, useIdentity, useSnap, type PendingLayout } from './api.ts';
import { Avatar, PersonRow, type StripIndex } from './Person.tsx';
import { Settings } from './Settings.tsx';
import { Join } from './Join.tsx';
import { Sidebar } from './Sidebar.tsx';
import { UpdateBanner } from './Update.tsx';
import { Icon, Menu, Mute, Sheet, Slider, Toggle, fmtDb, initials, type MenuItem } from './ui.tsx';

type Layout = Record<string, string[]>; // 'lobby' | room id → person ids

function baseLayout(state: AppState, pending: PendingLayout | null): Layout {
  if (pending) return { lobby: pending.lobby, ...pending.rooms };
  const l: Layout = { lobby: state.lobby };
  for (const r of state.rooms) l[r.id] = r.members;
  return l;
}

function containerOf(layout: Layout, dndId: string): string | null {
  if (dndId.startsWith('c:')) return dndId.slice(2);
  const pid = dndId.slice(2);
  for (const [k, list] of Object.entries(layout)) if (list.includes(pid)) return k;
  return null;
}

export function App() {
  const connected = useSnap((s) => s.connected);
  const everConnected = useSnap((s) => s.everConnected);
  const state = useSnap((s) => s.state);
  const con = useSnap((s) => s.console);
  const role = useSnap((s) => s.role);
  const identity = useIdentity();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);

  if (!state || !con) {
    return (
      <div className="connecting">
        <img src="/icon.svg" width={48} height={48} alt="" />
        <div>{everConnected ? 'Reconnexion au serveur WingSpeak…' : 'Connexion au serveur WingSpeak…'}</div>
      </div>
    );
  }
  const regie = role === 'regie';
  return (
    <div className="app">
      <TitleBar info={con.info} regie={regie} onOptions={() => setSettingsOpen(true)} />
      <Board state={state} sources={con.topology.sources} mixes={con.topology.mixes} info={con.info} regie={regie}
        meId={identity?.personId ?? null} connected={connected} onOptions={() => setSettingsOpen(true)} onJoin={() => setJoinOpen(true)} />
      {(!identity || joinOpen) && (
        <Join state={state} current={identity?.personId ? state.persons[identity.personId] : undefined}
          onDone={identity ? () => setJoinOpen(false) : undefined} />
      )}
      {settingsOpen && <Settings onClose={() => setSettingsOpen(false)} />}
      <Toasts />
    </div>
  );
}

/** True while the window is wide enough for the "Hors groupe" column on the right. */
function useWide(query = '(min-width: 1101px)') {
  const [wide, setWide] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return wide;
}

/** Who each person hears: the same rule as the server (routing.ts), to show it. */
function useHearing(state: AppState): Map<string, Person[]> {
  return useMemo(() => {
    const roomOf = new Map<string, string>();
    for (const r of state.rooms) for (const id of r.members) roomOf.set(id, r.id);
    const all = Object.values(state.persons);
    const out = new Map<string, Person[]>();
    for (const listener of all) {
      if (!listener.ear) continue;
      const room = roomOf.get(listener.id);
      out.set(listener.id, all.filter((sp) => sp.mic && !sp.micMuted && (sp.id === listener.id
        ? listener.hearSelf
        : sp.broadcast || (room !== undefined && roomOf.get(sp.id) === room))));
    }
    return out;
  }, [state.rooms, state.persons]);
}

// ───────────── title bar ─────────────

function statusText(info: ConsoleInfo): { dot: string; text: string } {
  switch (info.status) {
    case 'online':
      return { dot: info.ready ? 'green' : 'yellow pulse', text: info.ready ? 'En ligne' : 'Lecture de la console…' };
    case 'connecting':
      return { dot: 'yellow pulse', text: 'Connexion…' };
    case 'lost':
      return { dot: 'red pulse', text: 'Console injoignable' };
    default:
      return { dot: 'gray', text: info.error ?? 'Non connectée' };
  }
}

function TitleBar({ info, regie, onOptions }: { info: ConsoleInfo; regie: boolean; onOptions: () => void }) {
  const presence = useSnap((s) => s.presence);
  const clientId = useSnap((s) => s.clientId);
  const st = statusText(info);
  const model = info.model || (info.kind === 'wing' ? 'WING' : info.kind === 'x32' ? 'X32 / M32' : 'Simulateur');
  return (
    <header className="titlebar">
      <div className="brand">
        <img src="/icon.svg" alt="" />
        <span>WingSpeak</span>
      </div>
      <div className="status" role="status" aria-live="polite">
        <span className={`dot ${st.dot}`} />
        <b>{model}</b>
        <span className="hide-narrow">{info.ip && info.kind !== 'sim' ? info.ip : ''}</span>
        <span>{st.text}</span>
        {info.status === 'online' && info.rttMs !== null && <span className="tnum hide-narrow">{info.rttMs} ms</span>}
      </div>
      <div className="right">
        <div className="avatars" aria-label={`${presence.length} connecté${presence.length > 1 ? 's' : ''}`}>
          {presence.slice(0, 6).map((c, k) => (
            <div key={c.id} className="avatar" title={`${c.name}${c.role === 'regie' ? ' (régie)' : ''}${c.id === clientId ? ' — vous' : ''}`}
              style={{ background: PALETTE[(k + 4) % PALETTE.length] }}>
              {initials(c.name)}
            </div>
          ))}
          {presence.length > 6 && <div className="avatar" style={{ background: 'var(--control)' }}>+{presence.length - 6}</div>}
        </div>
        <button type="button" className="btn" onClick={onOptions}>
          {regie ? 'Options…' : <><Icon name="lock" size={13} /> Régie…</>}
        </button>
      </div>
    </header>
  );
}

// ───────────── board ─────────────

function Board({ state, sources, mixes, info, regie, meId, connected, onOptions, onJoin }: {
  state: AppState;
  sources: Strip[];
  mixes: Strip[];
  info: ConsoleInfo;
  regie: boolean;
  meId: string | null;
  connected: boolean;
  onOptions: () => void;
  onJoin: () => void;
}) {
  const pending = useSnap((s) => s.pending);
  const presence = useSnap((s) => s.presence);
  const clientId = useSnap((s) => s.clientId);
  const [drag, setDrag] = useState<{ layout: Layout; active: string } | null>(null);
  const [overPerson, setOverPerson] = useState<string | null>(null);
  const [overRoom, setOverRoom] = useState<string | null>(null);
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const layout = drag?.layout ?? baseLayout(state, pending);
  const online = info.status === 'online';

  const strips: StripIndex = useMemo(() => {
    const owner = new Map<string, Person>();
    for (const p of Object.values(state.persons)) {
      if (p.mic) owner.set(p.mic, p);
      if (p.ear) owner.set(p.ear, p);
    }
    return { sources: new Map(sources.map((s) => [s.id, s])), mixes: new Map(mixes.map((s) => [s.id, s])), owner };
  }, [state.persons, sources, mixes]);

  const draggedBy = useMemo(() => {
    const m = new Map<string, ClientPresence>();
    for (const c of presence) if (c.dragging && c.id !== clientId) m.set(c.dragging, c);
    return m;
  }, [presence, clientId]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const collision: CollisionDetection = (args) => {
    const hits = pointerWithin(args);
    const people = hits.filter((h) => String(h.id).startsWith('p:'));
    if (String(args.active.id).startsWith('s:')) return people.length ? people : hits;
    if (people.length) return people;
    if (hits.length) return hits;
    return closestCorners(args);
  };

  const canDrag = (pid: string) => regie || pid === meId;

  const onDragStart = (e: DragStartEvent) => {
    const id = String(e.active.id);
    setDrag({ layout: structuredClone(baseLayout(state, pending)), active: id });
    if (id.startsWith('p:')) send({ t: 'drag', personId: id.slice(2) });
  };

  const onDragOver = (e: DragOverEvent) => {
    const a = String(e.active.id);
    const o = e.over ? String(e.over.id) : null;
    if (a.startsWith('s:')) {
      setOverPerson(o?.startsWith('p:') ? o.slice(2) : null);
      setOverRoom(o?.startsWith('c:') ? o.slice(2) : null);
      return;
    }
    if (!drag || !o) return;
    const from = containerOf(drag.layout, a);
    const to = containerOf(drag.layout, o);
    setOverRoom(to);
    if (!from || !to || from === to) return;
    // Moving into another room: show it there right away.
    const pid = a.slice(2);
    const next = { ...drag.layout, [from]: drag.layout[from]!.filter((x) => x !== pid) };
    const target = [...(drag.layout[to] ?? [])];
    const at = o.startsWith('p:') ? target.indexOf(o.slice(2)) : target.length;
    target.splice(at < 0 ? target.length : at, 0, pid);
    next[to] = target;
    setDrag({ ...drag, layout: next });
  };

  const finish = () => {
    setDrag(null);
    setOverPerson(null);
    setOverRoom(null);
  };

  const onDragEnd = (e: DragEndEvent) => {
    const a = String(e.active.id);
    const o = e.over ? String(e.over.id) : null;
    if (a.startsWith('s:')) {
      const stripId = a.slice(2);
      const isMic = strips.sources.has(stripId);
      if (o?.startsWith('p:')) send({ t: 'person.update', id: o.slice(2), patch: isMic ? { mic: stripId } : { ear: stripId } });
      else if (o?.startsWith('c:')) {
        const room = o.slice(2);
        send({ t: 'person.create', ...(isMic ? { mic: stripId } : { ear: stripId }), roomId: room === 'lobby' ? null : room });
      }
      return finish();
    }
    send({ t: 'drag', personId: null });
    if (!drag || !o) return finish();
    const pid = a.slice(2);
    const to = containerOf(drag.layout, a);
    if (!to) return finish();
    let list = drag.layout[to]!;
    if (o.startsWith('p:') && o !== a && list.includes(o.slice(2))) {
      list = arrayMove(list, list.indexOf(pid), list.indexOf(o.slice(2)));
    }
    const final = { ...drag.layout, [to]: list };
    const before = baseLayout(state, pending);
    const unchanged = (before[to] ?? []).indexOf(pid) === list.indexOf(pid) && containerOf(before, a) === to;
    if (!unchanged) {
      send({ t: 'person.move', id: pid, roomId: to === 'lobby' ? null : to, index: list.indexOf(pid) });
      const { lobby, ...rooms } = final;
      setPending({ lobby: lobby ?? [], rooms });
      // If the server refuses the move, its state never comes: forget the preview anyway.
      if (pendingTimer.current) clearTimeout(pendingTimer.current);
      pendingTimer.current = setTimeout(() => setPending(null), 1500);
    }
    finish();
  };

  const activePerson = drag?.active.startsWith('p:') ? state.persons[drag.active.slice(2)] : undefined;
  const activeStrip = drag?.active.startsWith('s:') ? strips.sources.get(drag.active.slice(2)) ?? strips.mixes.get(drag.active.slice(2)) : undefined;
  const me = meId ? state.persons[meId] : undefined;

  const hearing = useHearing(state);
  const wide = useWide();
  const [roomSheet, setRoomSheet] = useState<{ room: Room | null } | null>(null);
  const meIsPerson = !!meId && !!state.persons[meId];
  const roomProps = { state, layout, strips, regie, meId, canDrag, draggedBy, overPerson, online, hearing, onRename: (room: Room) => setRoomSheet({ room }) };

  const nameOf = (raw: string | number | undefined): string => {
    const id = String(raw ?? '');
    if (id.startsWith('p:')) return state.persons[id.slice(2)]?.name ?? 'personne';
    if (id.startsWith('s:')) {
      const st = strips.sources.get(id.slice(2)) ?? strips.mixes.get(id.slice(2));
      return st ? `${st.label} ${st.name}`.trim() : 'voie';
    }
    if (id === 'c:lobby') return 'Hors groupe';
    if (id.startsWith('c:')) return state.rooms.find((r) => r.id === id.slice(2))?.name ?? 'groupe';
    return '';
  };
  const accessibility = {
    screenReaderInstructions: {
      draggable: 'Pour déplacer, appuyez sur Espace, utilisez les flèches, puis Espace pour déposer ou Échap pour annuler.',
    },
    announcements: {
      onDragStart: ({ active }: { active: { id: string | number } }) => `${nameOf(active.id)} saisi.`,
      onDragOver: ({ active, over }: { active: { id: string | number }; over: { id: string | number } | null }) =>
        over ? `${nameOf(active.id)} au-dessus de ${nameOf(over.id)}.` : `${nameOf(active.id)} hors de toute zone.`,
      onDragEnd: ({ active, over }: { active: { id: string | number }; over: { id: string | number } | null }) =>
        over ? `${nameOf(active.id)} déposé sur ${nameOf(over.id)}.` : `${nameOf(active.id)} relâché.`,
      onDragCancel: ({ active }: { active: { id: string | number } }) => `Déplacement de ${nameOf(active.id)} annulé.`,
    },
  };

  return (
    <DndContext sensors={sensors} collisionDetection={collision} accessibility={accessibility} onDragStart={onDragStart} onDragOver={onDragOver}
      onDragEnd={onDragEnd} onDragCancel={() => { send({ t: 'drag', personId: null }); finish(); }}>
      <div className={`body${regie ? '' : ' solo'}`}>
        {regie && <Sidebar sources={sources} mixes={mixes} strips={strips} />}
        <main className="rooms-area">
          {!connected && (
            <div className="banner red" role="alert"><span className="dot red pulse" /><span className="text">Connexion au serveur perdue, reconnexion…</span></div>
          )}
          <UpdateBanner />
          {info.status !== 'online' && (
            <div className="banner" role="status">
              <span className={`dot ${statusText(info).dot}`} />
              <span className="text">
                {info.status === 'off'
                  ? info.error ?? 'Aucune console connectée.'
                  : info.status === 'lost'
                    ? `La console ${info.ip} ne répond plus. Les changements seront appliqués à son retour.`
                    : `Connexion à la console ${info.ip}…`}
              </span>
              {regie && <button type="button" className="btn small" onClick={onOptions}>Console…</button>}
            </div>
          )}
          {!regie && <MePanel me={me} state={state} strips={strips} online={online} onJoin={onJoin} hearing={hearing} />}
          <section className="section">
            <div className="head-row section-head">
              <div className="section-title">Groupes <span className="count tnum">{state.rooms.length}</span></div>
              <button type="button" className="btn small" onClick={() => setRoomSheet({ room: null })}>
                <Icon name="plus" size={13} /> Nouveau groupe
              </button>
            </div>
            <div className="board">
              {state.rooms.map((r, k) => (
                <RoomColumn key={r.id} room={r} index={k} count={state.rooms.length} over={overRoom === r.id} {...roomProps} />
              ))}
              {!state.rooms.length && (
                <button type="button" className="new-room" onClick={() => setRoomSheet({ room: null })}>
                  <span><Icon name="plus" size={15} /> Créer un premier groupe</span>
                </button>
              )}
              {!wide && <RoomColumn room={null} index={-1} count={0} over={overRoom === 'lobby'} {...roomProps} />}
            </div>
          </section>
        </main>
        {wide && (
          <aside className="lobby-area" aria-label="Hors groupe">
            <RoomColumn room={null} index={-1} count={0} over={overRoom === 'lobby'} {...roomProps} />
          </aside>
        )}
      </div>
      {roomSheet && (
        <RoomSheet room={roomSheet.room} count={state.rooms.length} joining={!roomSheet.room && meIsPerson} onClose={() => setRoomSheet(null)} />
      )}
      <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.3, 0.8, 0.4, 1)' }}>
        {activePerson ? (
          <div className="overlay-card"><Avatar person={activePerson} /> {activePerson.name}</div>
        ) : activeStrip ? (
          <div className="overlay-card strip">
            <span className="bar" style={activeStrip.color ? { background: activeStrip.color } : undefined} />
            <span className="tertiary tnum">{activeStrip.label}</span> {activeStrip.name || 'Sans nom'}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

function RoomColumn({ room, index, count, state, layout, strips, regie, meId, canDrag, draggedBy, overPerson, online, over, hearing, onRename }: {
  room: Room | null;
  index: number;
  count: number;
  state: AppState;
  layout: Layout;
  strips: StripIndex;
  regie: boolean;
  meId: string | null;
  canDrag: (pid: string) => boolean;
  draggedBy: Map<string, ClientPresence>;
  overPerson: string | null;
  online: boolean;
  over: boolean;
  hearing: Map<string, Person[]>;
  onRename: (room: Room) => void;
}) {
  const key = room?.id ?? 'lobby';
  const { setNodeRef } = useDroppable({ id: `c:${key}` });
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const members = (layout[key] ?? []).filter((id) => state.persons[id]);
  const here = !!meId && members.includes(meId);
  const canJoin = !!meId && !!state.persons[meId] && !here;
  const join = () => canJoin && send({ t: 'person.move', id: meId!, roomId: room ? room.id : null, index: 1e9 });
  const items: MenuItem[] = room ? [
    { label: 'Renommer…', onClick: () => onRename(room) },
    { swatches: { colors: PALETTE, onPick: (color) => send({ t: 'room.update', id: room.id, patch: { color } }) } },
    ...(regie ? [
      { separator: true },
      ...(index > 0 ? [{ label: 'Déplacer vers la gauche', onClick: () => send({ t: 'room.move', id: room.id, index: index - 1 }) }] : []),
      ...(index < count - 1 ? [{ label: 'Déplacer vers la droite', onClick: () => send({ t: 'room.move', id: room.id, index: index + 1 }) }] : []),
      { separator: true },
      { label: 'Supprimer le groupe', icon: 'trash' as const, danger: true, onClick: () => send({ t: 'room.delete', id: room.id }) },
    ] : []),
  ] : [];
  const muted = members.filter((id) => state.persons[id]?.micMuted).length;
  // Like Discord: a double click on a group takes you into it (not on its buttons or settings).
  const onDoubleClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, input, select, .details, .menu')) return;
    join();
  };
  return (
    <section className={`room section${room ? '' : ' lobby'}${over ? ' over' : ''}${here ? ' here' : ''}${canJoin ? ' joinable' : ''}`}
      aria-label={room ? room.name : 'Hors groupe'} onDoubleClick={onDoubleClick}
      title={canJoin ? (room ? 'Double-cliquez pour rejoindre ce groupe' : 'Double-cliquez pour sortir de votre groupe') : undefined}>
      <div className="section-title room-head">
        {room ? <span className="swatch" style={{ background: PALETTE[room.color % PALETTE.length] }} /> : <Icon name="person" size={13} style={{ color: 'var(--tertiary)', flex: 'none' }} />}
        <span className="room-name">{room ? room.name : 'Hors groupe'}</span>
        <span className="count tnum">{members.length}{muted ? ` · ${muted} coupé${muted > 1 ? 's' : ''}` : ''}</span>
        <span className="grow" />
        {room && here && <span className="here-tag"><Icon name="ear" size={12} /> Vous êtes ici</span>}
        {canJoin && (
          <button type="button" className="btn small" onClick={join}>{room ? 'Rejoindre' : 'Sortir du groupe'}</button>
        )}
        {room && (
          <button type="button" className="iconbtn" aria-label="Options du groupe" onClick={(e) => setMenu(e.currentTarget.getBoundingClientRect())}>
            <Icon name="more" size={15} />
          </button>
        )}
      </div>
      <div className="group" ref={setNodeRef}>
        <SortableContext id={`c:${key}`} items={members.map((id) => `p:${id}`)} strategy={verticalListSortingStrategy}>
          {members.map((id) => (
            <PersonRow key={id} person={state.persons[id]!} hears={hearing.get(id)} strips={strips} regie={regie} me={id === meId}
              canDrag={canDrag(id)} draggedBy={draggedBy.get(id)} dropTarget={overPerson === id} online={online} />
          ))}
        </SortableContext>
        {!members.length && (
          <div className="empty">
            {room
              ? canJoin ? 'Groupe vide : double-cliquez pour y entrer.' : 'Groupe vide : glissez des personnes ici, elles s’entendront entre elles.'
              : 'Personne n’attend ici. Hors groupe, on n’entend personne.'}
          </div>
        )}
      </div>
      {menu && <Menu anchor={menu} items={items} onClose={() => setMenu(null)} />}
    </section>
  );
}

/** Naming a group: when opening one, and from its menu. */
function RoomSheet({ room, count, joining, onClose }: { room: Room | null; count: number; joining: boolean; onClose: () => void }) {
  const [name, setName] = useState(room?.name ?? '');
  const placeholder = `Groupe ${count + 1}`;
  const submit = () => {
    if (room) {
      if (name.trim() && name.trim() !== room.name) send({ t: 'room.update', id: room.id, patch: { name: name.trim() } });
    } else send({ t: 'room.create', name: name.trim() || placeholder, join: joining });
    onClose();
  };
  return (
    <Sheet title={room ? 'Renommer le groupe' : 'Nouveau groupe'} narrow onClose={onClose} footer={
      <>
        <button type="button" className="btn" onClick={onClose}>Annuler</button>
        <button type="button" className="btn primary" onClick={submit}>{room ? 'Enregistrer' : joining ? 'Créer et rejoindre' : 'Créer'}</button>
      </>
    }>
      <form className="group" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="row">
          <span className="grow">Nom</span>
          <input className="field wide" autoFocus value={name} maxLength={40} placeholder={placeholder}
            onChange={(e) => setName(e.target.value)} aria-label="Nom du groupe" />
        </div>
      </form>
      {!room && (
        <p className="note">
          {joining ? 'Vous y entrez directement. Les autres le rejoignent d’un double-clic.' : 'Tout le monde le rejoint d’un double-clic, ou y est glissé par la régie.'}
        </p>
      )}
    </Sheet>
  );
}

// ───────────── participant panel ─────────────

function MePanel({ me, state, strips, online, onJoin, hearing }: {
  me: Person | undefined;
  state: AppState;
  strips: StripIndex;
  online: boolean;
  onJoin: () => void;
  hearing: Map<string, Person[]>;
}) {
  if (!me) {
    return (
      <div className="group me-panel empty">
        <div className="who">
          <div className="big">Votre micro et votre écoute</div>
          <div className="secondary">Choisissez-les pour couper votre micro, régler votre casque et rejoindre un groupe.</div>
        </div>
        <button type="button" className="btn primary" onClick={onJoin}>Choisir</button>
      </div>
    );
  }
  const room = state.rooms.find((r) => r.members.includes(me.id));
  const mic = me.mic ? strips.sources.get(me.mic) : undefined;
  const ear = me.ear ? strips.mixes.get(me.ear) : undefined;
  const update = (patch: Partial<Person>) => send({ t: 'person.update', id: me.id, patch });
  const hears = hearing.get(me.id) ?? [];
  const others = hears.filter((h) => h.id !== me.id).map((h) => h.name);
  const selfHeard = hears.some((h) => h.id === me.id);
  const heardBy = [...hearing.entries()]
    .filter(([id, list]) => id !== me.id && list.some((h) => h.id === me.id))
    .map(([id]) => state.persons[id]?.name)
    .filter(Boolean);
  const listText = (names: (string | undefined)[]) =>
    names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} et ${names[names.length - 1]}`;
  return (
    <div className="group me-panel">
      <div className="me-head">
        <Avatar person={me} size={40} />
        <div className="who">
          <div className="big">{me.name}</div>
          <div className="secondary">
            {room ? <>Dans <b className="room-name">{room.name}</b></> : 'Hors groupe'}
          </div>
        </div>
        <button type="button" className="btn small" onClick={onJoin}>Changer</button>
      </div>
      <div className="io">
        <section className={`io-card${me.micMuted ? ' off' : ''}`} aria-label="Mon micro">
          <div className="io-top">
            <span className="io-ico"><Icon name="mic" size={14} /></span>
            <span className="io-kind">Micro · entrée</span>
          </div>
          {mic ? (
            <>
              <div className="io-name">{mic.label}{mic.stereo ? <span className="pill small">Stéréo</span> : null}</div>
              <div className="io-sub">{mic.name || 'Voie sans nom'}</div>
            </>
          ) : <div className="io-name muted">{me.mic ? `${me.mic} introuvable` : 'Aucun micro'}</div>}
          {me.mic && (
            <div className="io-hears">
              {me.micMuted ? 'Coupé : personne ne vous entend' : heardBy.length ? `Entendu par ${listText(heardBy)}` : 'Personne ne vous entend pour l’instant'}
            </div>
          )}
          {me.mic && (
            <div className="io-setting">
              <span className="label">Niveau chez les autres</span>
              <Slider label="Niveau de mon micro chez les autres" value={me.micDb} min={-60} max={10} format={fmtDb}
                onChange={(micDb, final) => final && update({ micDb })} />
              <span className="value">{fmtDb(me.micDb)}</span>
            </div>
          )}
          {me.mic && (
            <div className="io-ctrl">
              <Mute big icon="mic" on={me.micMuted} label={me.micMuted ? 'Rétablir mon micro' : 'Couper mon micro'}
                onClick={() => update({ micMuted: !me.micMuted })} />
              <span className="secondary">{me.micMuted ? 'Micro coupé' : 'Micro ouvert'}</span>
            </div>
          )}
        </section>
        <section className={`io-card${ear?.muted ? ' off' : ''}`} aria-label="Mon écoute">
          <div className="io-top">
            <span className="io-ico"><Icon name="ear" size={14} /></span>
            <span className="io-kind">Écoute · sortie</span>
          </div>
          {ear ? (
            <>
              <div className="io-name">{ear.label}<span className="pill small">{ear.stereo ? 'Stéréo' : 'Mono'}</span></div>
              <div className="io-sub">{ear.name || 'Bus sans nom'}</div>
            </>
          ) : <div className="io-name muted">{me.ear ? `${me.ear} introuvable` : 'Aucune écoute'}</div>}
          {ear && (
            <div className="io-hears">
              {others.length ? `Vous entendez ${listText([...others, ...(selfHeard ? ['vous-même'] : [])])}` : selfHeard ? 'Vous n’entendez que vous-même' : 'Vous n’entendez personne pour l’instant'}
            </div>
          )}
          {ear && (
            <div className="io-setting">
              <span className="label grow">M’entendre moi-même</span>
              <Toggle label="M’entendre moi-même" on={me.hearSelf} disabled={!me.mic} onChange={(hearSelf) => update({ hearSelf })} />
            </div>
          )}
          {ear && (
            <div className="io-ctrl">
              <Slider label="Volume de mon écoute" value={ear.faderDb ?? -90} min={-90} max={10} curve="fader" format={fmtDb}
                disabled={!online || ear.faderDb === null}
                onChange={(db, final) => send({ t: 'mix.fader', id: ear.id, db: final && db <= -89.5 ? -144 : db })} />
              <span className="value">{fmtDb(ear.faderDb)}</span>
              <Mute on={ear.muted} label={ear.muted ? 'Rétablir mon écoute' : 'Couper mon écoute'} disabled={!online}
                onClick={() => send({ t: 'mix.mute', id: ear.id, muted: !ear.muted })} />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

// ───────────── toasts ─────────────

export function Toasts() {
  const toasts = useSnap((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="toast">
          <span className={`dot ${t.kind === 'error' ? 'red' : 'green'}`} />
          {t.text}
        </div>
      ))}
    </div>
  );
}
