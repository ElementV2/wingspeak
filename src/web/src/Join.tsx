import { useMemo, useState, type ReactNode } from 'react';
import type { AppState, Person } from '../../shared/types.ts';
import { getIdentity, send, setIdentity, useSnap } from './api.ts';
import { Avatar } from './Person.tsx';
import { matches } from '../../shared/text.ts';
import { StripFields } from './Controls.tsx';
import { Unlock } from './Settings.tsx';
import { byName } from './format.ts';
import { buildStripIndex, routeSummary, type StripIndex } from './strips.ts';
import { FormGroup, NameRow, RowChevron, SearchField, Sheet } from './ui.tsx';

/** Past this many people, the list gets a search field. */
const SEARCH_FROM = 8;

/**
 * Arriving on WingSpeak. The régie has prepared everyone (a name, a mic, an ear): one picks oneself
 * in the list and that's all. Someone the régie did not prepare picks a mic and an ear instead.
 */
export function Join({ state, onDone }: { state: AppState; onDone?: () => void }) {
  const con = useSnap((s) => s.console);
  const presence = useSnap((s) => s.presence);
  const previous = getIdentity();
  const people = useMemo(() => Object.values(state.persons).sort((a, b) => byName.compare(a.name, b.name)), [state.persons]);
  const [step, setStep] = useState<'list' | 'new' | 'regie'>(people.length ? 'list' : 'new');
  const sources = con?.topology.sources ?? [];
  const mixes = con?.topology.mixes ?? [];
  const strips = useMemo(() => buildStripIndex(sources, mixes, state.persons), [sources, mixes, state.persons]);

  /** This browser is now this person (or nobody, for the régie). */
  const done = (name: string, personId: string | null) => {
    setIdentity({ name, pin: previous?.pin ?? '', personId, participant: previous?.participant });
    onDone?.();
  };
  // Where a code protects the régie, it is asked here: without it one would land nowhere.
  const regieButton = (
    <button type="button" className="btn ghost"
      onClick={() => (state.settings.hasPin ? setStep('regie') : done(previous?.name || 'Régie', null))}>Je suis à la régie</button>
  );

  if (step === 'regie') return <Unlock onClose={() => setStep(people.length ? 'list' : 'new')} onUnlocked={() => onDone?.()} />;

  if (step === 'list') {
    const online = new Set(presence.map((c) => c.personId));
    return (
      <Sheet title="Bienvenue sur WingSpeak" narrow onClose={() => onDone?.()} footer={
        <>
          {regieButton}
          <span className="spacer" />
          <button type="button" className="btn" onClick={() => setStep('new')}>Je ne suis pas dans la liste</button>
        </>
      }>
        <PeopleList people={people} online={online} strips={strips} onPick={(p) => done(p.name, p.id)} />
        <p className="note">Choisissez votre nom : la régie a déjà réglé votre micro et votre écoute.</p>
      </Sheet>
    );
  }
  return <NewSelf strips={strips} back={people.length ? () => setStep('list') : undefined} regieButton={regieButton}
    onCreate={(name) => done(name, null)} onClose={() => onDone?.()} />;
}

/** The people the régie prepared, to pick oneself in (with a search field when there are many). */
function PeopleList({ people, online, strips, onPick }: {
  people: Person[];
  online: Set<string | null>;
  strips: StripIndex;
  onPick: (p: Person) => void;
}) {
  const [query, setQuery] = useState('');
  const shown = people.filter((p) => matches(query, p.name));
  return (
    <>
      {people.length > SEARCH_FROM && (
        <SearchField autoFocus label="Rechercher mon nom" value={query} onChange={setQuery} />
      )}
      {/* A plain group of buttons: each keeps its role (a "listitem" role would hide that it can be pressed). */}
      <div className="group" role="group" aria-label="Qui êtes-vous ?">
        {shown.map((p) => (
          <button key={p.id} type="button" className="row tall" onClick={() => onPick(p)}>
            <Avatar person={p} size={28} />
            <span className="stack grow">
              <span className="trunc">{p.name}</span>
              <span className="hint trunc">{routeSummary(p, strips)}</span>
            </span>
            {online.has(p.id) && <span className="pill small quiet">Déjà connecté</span>}
            <RowChevron />
          </button>
        ))}
        {!shown.length && <div className="row secondary" role="status">Personne à ce nom.</div>}
      </div>
    </>
  );
}

/** Not in the régie's list: one's own mic, ear and name. Strips already someone's cannot be taken. */
function NewSelf({ strips, back, regieButton, onCreate, onClose }: {
  strips: StripIndex;
  back?: () => void;
  regieButton: ReactNode;
  onCreate: (name: string) => void;
  onClose: () => void;
}) {
  const [mic, setMic] = useState<string | null>(null);
  const [ear, setEar] = useState<string | null>(null);
  const [name, setName] = useState('');
  const strip = (mic && strips.sources.get(mic)) || (ear && strips.mixes.get(ear)) || undefined;
  const autoName = strip ? strip.name || strip.label : '';
  const ready = !!(mic || ear);
  const submit = () => {
    if (!ready) return;
    const finalName = name.trim() || autoName || 'Invité';
    onCreate(finalName);
    send({ t: 'person.create', self: true, name: finalName, mic, ear });
  };
  return (
    <Sheet title="Bienvenue sur WingSpeak" narrow onClose={onClose} footer={
      <>
        {back ? <button type="button" className="btn ghost" onClick={back}>Retour à la liste</button> : regieButton}
        <span className="spacer" />
        <button type="button" className="btn primary" disabled={!ready} onClick={submit}>C’est parti</button>
      </>
    }>
      <FormGroup onSubmit={submit}>
        <StripFields mic={mic} ear={ear} onMic={setMic} onEar={setEar} index={strips} lockTaken autoFocus
          labels={['Mon micro', 'Mon écoute']} none={['Choisir…', 'Choisir…']} />
        <NameRow value={name} onChange={setName} placeholder={autoName || 'Ex. Cadreur 1'} optional />
      </FormGroup>
      <p className="note">Le micro, c’est l’entrée de la console où il est branché ; l’écoute, le bus qui part dans votre casque.</p>
    </Sheet>
  );
}
