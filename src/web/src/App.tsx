import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, closestCorners, pointerWithin, useDroppable, useSensor, useSensors,
  type CollisionDetection, type DragEndEvent, type DragOverEvent, type DragStartEvent,
} from '@dnd-kit/core';
import { type AppState, type ClientPresence, type ConsoleInfo, type Person, type Room, type Strip } from '../../shared/types.ts';
import { PALETTE } from '../../shared/colors.ts';
import { movePerson, send, updatePerson, useIdentity, useSnap } from './api.ts';
import { Avatar, PersonRow } from './Person.tsx';
import { buildStripIndex, type StripIndex } from './strips.ts';
import { StripFields } from './Controls.tsx';
import { Settings } from './Settings.tsx';
import { Join } from './Join.tsx';
import { Sidebar, StripTag } from './Sidebar.tsx';
import { UpdateBanner } from './Update.tsx';
import { MeBar, SelfVolume, UserVolume } from './Me.tsx';
import { byName, consoleModel, consoleStatus } from './format.ts';
import { Connecting, FormGroup, Icon, Menu, NameRow, Notices, Select, ServerLost, SettingRow, Sheet, Toasts, useConfirm, useLasting, type Confirmation, type MenuItem } from './ui.tsx';

type Layout = Record<string, string[]>; // 'lobby' | room id → person ids

function baseLayout(state: AppState): Layout {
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

/** What is dragged and what it is over, as "p:" person, "s:" strip or "c:" container ids. */
function dragIds(e: DragOverEvent | DragEndEvent): { a: string; o: string | null } {
  return { a: String(e.active.id), o: e.over ? String(e.over.id) : null };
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

  if (!state || !con) return <Connecting text={everConnected ? 'Reconnexion au serveur WingSpeak…' : 'Connexion au serveur WingSpeak…'} />;
  const regie = role === 'regie';
  return (
    <div className="app">
      <TitleBar info={con.info} connected={connected} regie={regie} onOptions={() => setSettingsOpen(true)} />
      <Board state={state} sources={con.topology.sources} mixes={con.topology.mixes} info={con.info} regie={regie}
        meId={identity?.personId ?? null} connected={connected} onOptions={() => setSettingsOpen(true)} onJoin={() => setJoinOpen(true)} />
      {(!identity || joinOpen) && (
        <Join state={state} onDone={identity ? () => setJoinOpen(false) : undefined} />
      )}
      {settingsOpen && <Settings onClose={() => setSettingsOpen(false)} />}
      <Toasts />
    </div>
  );
}

// ───────────── title bar ─────────────

function TitleBar({ info, connected, regie, onOptions }: { info: ConsoleInfo; connected: boolean; regie: boolean; onOptions: () => void }) {
  // Without the server, the console's last known state means nothing.
  const st = connected ? consoleStatus(info) : { dot: 'gray', text: 'Serveur injoignable' };
  const model = consoleModel(info);
  // Discreet: a dot and the console's name; the details on hover.
  const details = [model, info.kind !== 'sim' ? info.ip : '', st.text, info.status === 'online' && info.rttMs !== null ? `${info.rttMs} ms` : '']
    .filter(Boolean).join(' · ');
  return (
    <header className="titlebar">
      <div className="brand">
        <img src="/icon.svg" alt="" />
        <span>WingSpeak</span>
      </div>
      <div className="right">
        <span className="console-state" role="img" title={details} aria-label={`${model} : ${st.text}`}>
          <span className={`dot ${st.dot}`} />
          <span className="name">{model}</span>
        </span>
        <button type="button" className="btn" onClick={onOptions}>
          {regie ? 'Options…' : <><Icon name="lock" size={13} /> Régie…</>}
        </button>
      </div>
    </header>
  );
}

/** Connection and update notices, over the board (they never move it). */
function BoardNotices({ info, regie, connected, onOptions }: { info: ConsoleInfo; regie: boolean; connected: boolean; onOptions: () => void }) {
  const serverLost = useLasting(!connected);
  const consoleDown = useLasting(info.status !== 'online');
  return (
    <Notices>
      {serverLost && <ServerLost text="Connexion au serveur perdue, reconnexion…" />}
      <UpdateBanner />
      {!serverLost && consoleDown && (
        <div className="banner" role="status">
          <span className={`dot ${consoleStatus(info).dot}`} />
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
    </Notices>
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
  const presence = useSnap((s) => s.presence);
  const clientId = useSnap((s) => s.clientId);
  const [active, setActive] = useState<string | null>(null);
  const [overPerson, setOverPerson] = useState<string | null>(null);
  // Where the last drop landed ("p:" person or "c:" group), lit up a moment to show it worked.
  const [landed, setLanded] = useState<string | null>(null);
  const landedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const land = (id: string) => {
    clearTimeout(landedTimer.current);
    setLanded(id);
    landedTimer.current = setTimeout(() => setLanded(null), 1000);
  };
  const [overRoom, setOverRoom] = useState<string | null>(null);
  const layout = useMemo(() => baseLayout(state), [state]);
  const online = info.status === 'online';

  const strips = useMemo(() => buildStripIndex(sources, mixes, state.persons), [state.persons, sources, mixes]);

  const draggedBy = useMemo(() => {
    const m = new Map<string, ClientPresence>();
    for (const c of presence) if (c.dragging && c.id !== clientId) m.set(c.dragging, c);
    return m;
  }, [presence, clientId]);

  // Mouse: a drag starts after 5 px. Finger: a short hold picks someone up, a swipe scrolls the page.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor),
  );

  const collision: CollisionDetection = (args) => {
    const hits = pointerWithin(args);
    const people = hits.filter((h) => String(h.id).startsWith('p:'));
    if (String(args.active.id).startsWith('s:')) return people.length ? people : hits;
    if (hits.length) return hits;
    return closestCorners(args);
  };


  // While someone is carried on a phone, the finger moves them, not the page (the drag's own
  // scrolling near the edges still works: it scrolls by script).
  useEffect(() => {
    if (!active) return;
    const hold = (e: TouchEvent) => e.preventDefault();
    document.body.classList.add('dragging');
    document.addEventListener('touchmove', hold, { passive: false });
    return () => {
      document.body.classList.remove('dragging');
      document.removeEventListener('touchmove', hold);
    };
  }, [active]);

  const onDragStart = (e: DragStartEvent) => {
    const id = String(e.active.id);
    setActive(id);
    if (id.startsWith('p:')) send({ t: 'drag', personId: id.slice(2) });
  };

  // Only moving someone to another group: inside a group people stay in alphabetical order.
  const onDragOver = (e: DragOverEvent) => {
    const { a, o } = dragIds(e);
    if (a.startsWith('s:')) {
      setOverPerson(o?.startsWith('p:') ? o.slice(2) : null);
      setOverRoom(o?.startsWith('c:') ? o.slice(2) : null);
      return;
    }
    const to = o ? containerOf(layout, o) : null;
    setOverRoom(to && to !== containerOf(layout, a) ? to : null);
  };

  const finish = () => {
    setActive(null);
    setOverPerson(null);
    setOverRoom(null);
  };

  const onDragEnd = (e: DragEndEvent) => {
    const { a, o } = dragIds(e);
    if (a.startsWith('s:')) {
      const stripId = a.slice(2);
      const isMic = strips.sources.has(stripId);
      if (o?.startsWith('p:')) {
        updatePerson(o.slice(2), isMic ? { mic: stripId } : { ear: stripId });
        land(o);
      } else if (o?.startsWith('c:')) {
        const room = o.slice(2);
        send({ t: 'person.create', ...(isMic ? { mic: stripId } : { ear: stripId }), roomId: room === 'lobby' ? null : room });
        land(o);
      }
      return finish();
    }
    send({ t: 'drag', personId: null });
    const from = containerOf(layout, a);
    const to = o ? containerOf(layout, o) : null;
    if (to && to !== from) {
      movePerson(a.slice(2), to === 'lobby' ? null : to);
      land(a);
    }
    finish();
  };

  const activePerson = active?.startsWith('p:') ? state.persons[active.slice(2)] : undefined;
  const activeStrip = active?.startsWith('s:') ? strips.sources.get(active.slice(2)) ?? strips.mixes.get(active.slice(2)) : undefined;
  const me = meId ? state.persons[meId] : undefined;

  const [roomSheet, setRoomSheet] = useState<{ room: Room | null } | null>(null);
  const [personSheet, setPersonSheet] = useState(false);
  const [userVolume, setUserVolume] = useState<{ id: string; x: number; y: number } | null>(null);
  const meIsPerson = !!meId && !!state.persons[meId];
  const roomProps = { state, layout, strips, regie, meId, draggedBy, overPerson, landed, online, onRename: (room: Room) => setRoomSheet({ room }),
    onUserVolume: (id: string, x: number, y: number) => setUserVolume({ id, x, y }) };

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
      <BoardNotices info={info} regie={regie} connected={connected} onOptions={onOptions} />
      <div className={`body${regie ? '' : ' solo'}`}>
        {regie && <Sidebar sources={sources} mixes={mixes} strips={strips} />}
        <main className="rooms-area">
          {!regie && <MePanel me={me} state={state} strips={strips} online={online} onJoin={onJoin} />}
          <section className="section">
            <div className="head-row section-head">
              <div className="section-title">Groupes</div>
              <span className="head-actions">
                {regie && (
                  <button type="button" className="btn small" onClick={() => setPersonSheet(true)}>
                    <Icon name="person" size={13} /> Nouvelle personne
                  </button>
                )}
                <button type="button" className="btn small" onClick={() => setRoomSheet({ room: null })}>
                  <Icon name="plus" size={13} /> Nouveau groupe
                </button>
              </span>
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
              {/* "Hors groupe" is just one more group, at the end of the list, as on Discord. */}
              <RoomColumn room={null} index={-1} count={0} over={overRoom === 'lobby'} {...roomProps} />
            </div>
          </section>
        </main>
      </div>
      {userVolume && me && userVolume.id === me.id && (
        <SelfVolume me={me} x={userVolume.x} y={userVolume.y} onClose={() => setUserVolume(null)} />
      )}
      {userVolume && me && userVolume.id !== me.id && state.persons[userVolume.id] && (
        <UserVolume me={me} person={state.persons[userVolume.id]!} rooms={state.rooms} x={userVolume.x} y={userVolume.y} onClose={() => setUserVolume(null)} />
      )}
      {personSheet && <PersonSheet rooms={state.rooms} strips={strips} onClose={() => setPersonSheet(false)} />}
      {roomSheet && (
        <RoomSheet room={roomSheet.room} count={state.rooms.length} joining={!roomSheet.room && meIsPerson} onClose={() => setRoomSheet(null)} />
      )}
      {/* No flying back on drop: what was dropped lights up where it landed instead. */}
      <DragOverlay dropAnimation={null}>
        {activePerson ? (
          <div className="overlay-card"><Avatar person={activePerson} /> {activePerson.name}</div>
        ) : activeStrip ? (
          <div className="overlay-card strip">
            <StripTag strip={activeStrip} /> {activeStrip.name || 'Sans nom'}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

function RoomColumn({ room, index, count, state, layout, strips, regie, meId, draggedBy, overPerson, landed, online, over, onRename, onUserVolume }: {
  room: Room | null;
  index: number;
  count: number;
  state: AppState;
  layout: Layout;
  strips: StripIndex;
  regie: boolean;
  meId: string | null;
  draggedBy: Map<string, ClientPresence>;
  overPerson: string | null;
  landed: string | null;
  online: boolean;
  over: boolean;
  onRename: (room: Room) => void;
  onUserVolume: (id: string, x: number, y: number) => void;
}) {
  const key = room?.id ?? 'lobby';
  const { setNodeRef } = useDroppable({ id: `c:${key}` });
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const confirm = useConfirm();
  // Alphabetical, like a Discord channel ("Cadreur 2" before "Cadreur 10").
  const members = useMemo(() => (layout[key] ?? []).filter((id) => state.persons[id])
    .sort((x, y) => byName.compare(state.persons[x]!.name, state.persons[y]!.name)), [layout, key, state.persons]);
  const here = !!meId && members.includes(meId);
  const myself = meId ? state.persons[meId] : undefined;
  const canJoin = !!meId && !!state.persons[meId] && !here;
  const join = () => canJoin && movePerson(meId!, room ? room.id : null);
  const items: MenuItem[] = room ? [
    { label: 'Renommer…', icon: 'pencil' as const, onClick: () => onRename(room) },
    { swatches: { colors: PALETTE, current: room.color % PALETTE.length, onPick: (color) => send({ t: 'room.update', id: room.id, patch: { color } }) } },
    ...(regie ? [
      { separator: true },
      ...(index > 0 ? [{ label: 'Déplacer vers la gauche', icon: 'arrowLeft' as const, onClick: () => send({ t: 'room.move', id: room.id, index: index - 1 }) }] : []),
      ...(index < count - 1 ? [{ label: 'Déplacer vers la droite', icon: 'arrowRight' as const, onClick: () => send({ t: 'room.move', id: room.id, index: index + 1 }) }] : []),
      { separator: true },
      { label: members.length ? 'Supprimer le groupe…' : 'Supprimer le groupe', icon: 'trash' as const, danger: true, onClick: () => deleteRoom(room, members.length, confirm.ask) },
    ] : []),
  ] : [];
  // Like Discord: a double click on a group takes you into it (not on its buttons or settings).
  const onDoubleClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, input, select, .details, .menu')) return;
    join();
  };
  return (
    <section className={`room section${over ? ' over' : ''}${here ? ' here' : ''}${canJoin ? ' joinable' : ''}${landed === `c:${key}` ? ' landed' : ''}`}
      aria-label={room ? room.name : 'Hors groupe'} aria-current={here ? 'location' : undefined} onDoubleClick={onDoubleClick}
      title={canJoin ? (room ? 'Double-cliquez pour rejoindre ce groupe' : 'Double-cliquez pour sortir de votre groupe') : undefined}>
      <div className="section-title room-head">
        {room ? <span className="swatch" style={{ background: PALETTE[room.color % PALETTE.length] }} /> : <Icon name="person" size={13} style={{ color: 'var(--tertiary)', flex: 'none' }} />}
        <span className="room-name">{room ? room.name : 'Hors groupe'}</span>
        <span className="grow" />
        {room && (
          <button type="button" className="iconbtn" aria-label="Options du groupe" onClick={(e) => setMenu(e.currentTarget.getBoundingClientRect())}>
            <Icon name="more" size={15} />
          </button>
        )}
      </div>
      <div className="group" ref={setNodeRef}>
          {members.map((id) => (
            <PersonRow key={id} person={state.persons[id]!} strips={strips} regie={regie} me={id === meId}
              mine={myself && id !== meId ? myself.listen?.[id] ?? 0 : undefined}
              onContext={myself?.ear && state.persons[id]!.mic ? (x, y) => onUserVolume(id, x, y) : undefined}
              // Only the régie moves people around; a participant joins a group with "Rejoindre le groupe".
              canDrag={regie} draggedBy={draggedBy.get(id)} dropTarget={overPerson === id} landed={landed === `p:${id}`} online={online} />
          ))}
        {/* The next place in the group, to take it: a double click (or Enter) and you are in. */}
        {canJoin && (
          <div className="join-row" role="button" tabIndex={0} aria-label={room ? `Rejoindre ${room.name}` : 'Sortir de mon groupe'}
            title="Double-cliquez pour y aller" onDoubleClick={join}
            // A finger: one tap (a double tap is not reliable on phones).
            onClick={() => matchMedia('(pointer: coarse)').matches && join()}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), join())}>
            <Icon name={room ? 'plus' : 'leave'} size={14} />
            {room ? 'Rejoindre le groupe' : 'Sortir de mon groupe'}
          </div>
        )}
        {!members.length && !canJoin && (
          <div className="empty">
            {room
              ? regie ? 'Groupe vide : glissez des personnes ici, elles s’entendront entre elles.' : 'Groupe vide.'
              : 'Personne n’attend ici. Hors groupe, on n’entend personne.'}
          </div>
        )}
      </div>
      {menu && <Menu anchor={menu} items={items} onClose={() => setMenu(null)} />}
      {confirm.sheet}
    </section>
  );
}

/**
 * The régie prepares someone: a name, their mic, their ear, their group. On arriving, they only pick
 * their name in the list (Join). A strip somebody else has is taken from them.
 */
function PersonSheet({ rooms, strips, onClose }: { rooms: Room[]; strips: StripIndex; onClose: () => void }) {
  const [name, setName] = useState('');
  const [mic, setMic] = useState<string | null>(null);
  const [ear, setEar] = useState<string | null>(null);
  const [roomId, setRoomId] = useState('');
  const strip = (mic && strips.sources.get(mic)) || (ear && strips.mixes.get(ear)) || undefined;
  const placeholder = strip ? strip.name || strip.label : 'Ex. Cadreur 1';
  const ready = !!(name.trim() || mic || ear);
  const submit = () => {
    if (!ready) return;
    send({ t: 'person.create', name: name.trim() || undefined, mic, ear, roomId: roomId || null });
    onClose();
  };
  return (
    <Sheet title="Nouvelle personne" narrow onClose={onClose} footer={
      <>
        <button type="button" className="btn" onClick={onClose}>Annuler</button>
        <button type="button" className="btn primary" disabled={!ready} onClick={submit}>Créer</button>
      </>
    }>
      <FormGroup onSubmit={submit}>
        <NameRow value={name} onChange={setName} placeholder={placeholder} autoFocus />
        <StripFields mic={mic} ear={ear} onMic={setMic} onEar={setEar} index={strips} lockTaken={false}
          labels={['Micro', 'Écoute']} none={['Aucun', 'Aucune']} />
        <SettingRow label="Groupe">
          <Select className="boxed wide" value={roomId} label="Groupe" onChange={setRoomId}
            options={[{ value: '', label: 'Hors groupe' }, ...rooms.map((r) => ({ value: r.id, label: r.name }))]} />
        </SettingRow>
      </FormGroup>
      <p className="note">En arrivant, la personne choisit simplement son nom dans la liste : tout est déjà réglé.</p>
    </Sheet>
  );
}

/** A group with people in it goes only once confirmed: they would all stop hearing each other. */
function deleteRoom(room: Room, members: number, ask: (c: Confirmation) => void) {
  const go = () => send({ t: 'room.delete', id: room.id });
  if (!members) return go();
  ask({
    title: `Supprimer « ${room.name} » ?`,
    text: members > 1
      ? `Les ${members} personnes du groupe passent hors groupe et n’entendent plus personne.`
      : 'La personne du groupe passe hors groupe et n’entend plus personne.',
    confirm: 'Supprimer',
    danger: true,
    onConfirm: go,
  });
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
      <FormGroup onSubmit={submit}>
        <NameRow value={name} onChange={setName} placeholder={placeholder} autoFocus ariaLabel="Nom du groupe" />
      </FormGroup>
      {!room && (
        <p className="note">
          {joining ? 'Vous y entrez directement. Les autres le rejoignent d’un double-clic.' : 'Tout le monde le rejoint d’un double-clic, ou y est glissé par la régie.'}
        </p>
      )}
    </Sheet>
  );
}

// ───────────── participant panel ─────────────

function MePanel({ me, state, strips, online, onJoin }: {
  me: Person | undefined;
  state: AppState;
  strips: StripIndex;
  online: boolean;
  onJoin: () => void;
}) {
  if (!me) {
    return (
      <div className="group me-panel empty">
        <div className="who">
          <div className="big">Qui êtes-vous ?</div>
          <div className="secondary">Choisissez votre nom pour couper votre micro, régler votre casque et rejoindre un groupe.</div>
        </div>
        <button type="button" className="btn primary" onClick={onJoin}>Choisir</button>
      </div>
    );
  }
  return <MeBar me={me} state={state} strips={strips} online={online} />;
}


