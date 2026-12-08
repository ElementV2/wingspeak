import { useMemo, useState } from 'react';
import type { AppState, Person } from '../../shared/types.ts';
import { getIdentity, send, setIdentity, updatePerson, useSnap } from './api.ts';
import { Sheet } from './ui.tsx';
import { StripOptions, buildStripIndex } from './strips.tsx';

/**
 * Arriving on WingSpeak: pick your mic (the console input) and your ear (the bus in your
 * headphones), that's all. A name is optional (the strip's name otherwise). Picking a mic that is
 * already somebody's means "that's me" (same person on another device), so nobody is doubled.
 */
export function Join({ state, onDone, current }: { state: AppState; onDone?: () => void; current?: Person }) {
  const con = useSnap((s) => s.console);
  const previous = getIdentity();
  // "Changer": start from what this person has now.
  const [mic, setMic] = useState(current?.mic ?? '');
  const [ear, setEar] = useState(current?.ear ?? '');
  const [name, setName] = useState(current?.name ?? '');
  const sources = con?.topology.sources ?? [];
  const mixes = con?.topology.mixes ?? [];
  const strips = useMemo(() => buildStripIndex(sources, mixes, state.persons), [sources, mixes, state.persons]);
  const micOwner = mic ? strips.owner.get(mic) : undefined;
  const earOwner = ear ? strips.owner.get(ear) : undefined;
  // Editing: always this person. Arriving: whoever already has this mic (or this ear) is "me".
  const me: Person | undefined = current ?? micOwner ?? (!mic ? earOwner : undefined);
  const conflict = current && micOwner && micOwner.id !== current.id
    ? `Ce micro est déjà celui de ${micOwner.name}.`
    : earOwner && (!me || earOwner.id !== me.id) && (mic || me)
      ? `Cette écoute est déjà celle de ${earOwner.name}.`
      : null;
  const changed = !current || mic !== (current.mic ?? '') || ear !== (current.ear ?? '') || (name.trim() || current.name) !== current.name;
  const ready = !!(mic || ear) && !conflict && changed;
  const strip = strips.sources.get(mic) ?? strips.mixes.get(ear);
  const autoName = me?.name ?? (strip ? strip.name || strip.label : '');

  const done = (personName: string, personId: string | null) => {
    setIdentity({ name: personName, pin: previous?.pin ?? '', personId, participant: previous?.participant });
    onDone?.();
  };

  const submit = () => {
    if (!ready) return;
    const finalName = name.trim() || autoName || 'Invité';
    if (me) {
      // Somebody already set up with this mic (or this ear), or the person editing: update them.
      done(name.trim() || me.name, me.id);
      const patch: Partial<Person> = {};
      if (current && mic !== (me.mic ?? '')) patch.mic = mic || null;
      if (current ? ear !== (me.ear ?? '') : ear && ear !== me.ear) patch.ear = ear || null;
      if (name.trim() && name.trim() !== me.name) patch.name = name.trim();
      if (Object.keys(patch).length) updatePerson(me.id, patch);
      return;
    }
    done(finalName, null);
    send({ t: 'person.create', self: true, name: finalName, mic: mic || null, ear: ear || null });
  };

  return (
    <Sheet
      title={current ? 'Mon micro et mon écoute' : 'Bienvenue sur WingSpeak'}
      narrow
      onClose={() => onDone?.()}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={() => done(previous?.name || 'Régie', null)}>
            Je suis à la régie
          </button>
          <span className="spacer" />
          {onDone && <button type="button" className="btn" onClick={onDone}>Annuler</button>}
          <button type="button" className="btn primary" disabled={!ready} onClick={submit}>{current ? 'Enregistrer' : 'C’est parti'}</button>
        </>
      }
    >
      <form className="form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="group">
          <div className="row">
            <span className="grow">Mon micro</span>
            <select className="select boxed wide" autoFocus value={mic} onChange={(e) => setMic(e.target.value)} aria-label="Mon micro">
              <StripOptions kind="mic" index={strips} self={current?.id} none="Choisir…" lockTaken={false} />
            </select>
          </div>
          <div className="row">
            <span className="grow">Mon écoute</span>
            <select className="select boxed wide" value={ear} onChange={(e) => setEar(e.target.value)} aria-label="Mon écoute">
              <StripOptions kind="ear" index={strips} self={current?.id} none="Choisir…" lockTaken={false} />
            </select>
          </div>
          <div className="row">
            <span className="grow">Nom <span className="hint">(facultatif)</span></span>
            <input className="field wide" value={name} maxLength={30} placeholder={autoName || 'Ex. Cadreur 1'}
              onChange={(e) => setName(e.target.value)} aria-label="Nom" />
          </div>
        </div>
        <button type="submit" hidden />
      </form>
      <p className={`note${conflict ? ' error-text' : ''}`}>
        {conflict ?? (current
          ? 'Changez votre micro ou votre écoute : vos groupes suivent, les envois sont refaits aussitôt.'
          : me
          ? `Ce micro est déjà enregistré : vous serez ${me.name}.`
          : 'Le micro, c’est l’entrée de la console où il est branché ; l’écoute, le bus qui part dans votre casque.')}
      </p>
    </Sheet>
  );
}
