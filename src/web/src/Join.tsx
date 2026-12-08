import { useState } from 'react';
import type { AppState, Strip } from '../../shared/types.ts';
import { getIdentity, send, setIdentity, useSnap } from './api.ts';
import { Sheet } from './ui.tsx';

const NEW = '__new__';
const NOBODY = '';

/**
 * Who is at this computer: their name, then either "me, with my mic and my ear" (they pick the
 * input of their microphone and the output that feeds their headphones), someone already set up,
 * or nobody in particular (régie, observer).
 */
export function Join({ state, onDone }: { state: AppState; onDone?: () => void }) {
  const con = useSnap((s) => s.console);
  const previous = getIdentity();
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const [name, setName] = useState(previous?.name ?? (local ? 'Régie' : ''));
  const people = Object.values(state.persons).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const [who, setWho] = useState<string>(local && !previous ? NOBODY : NEW);
  const [mic, setMic] = useState('');
  const [ear, setEar] = useState('');
  const [pin, setPin] = useState(previous?.pin ?? '');
  const hasPin = state.settings.hasPin;
  const owner = new Map<string, string>();
  for (const p of people) {
    if (p.mic) owner.set(p.mic, p.name);
    if (p.ear) owner.set(p.ear, p.name);
  }
  const sources = con?.topology.sources ?? [];
  const mixes = con?.topology.mixes ?? [];
  const isNew = who === NEW;
  const ready = !isNew || (!!name.trim() && !!(mic || ear));

  const submit = () => {
    if (!ready) return;
    const person = people.find((p) => p.id === who);
    const finalName = name.trim() || person?.name || 'Invité';
    setIdentity({ name: finalName, pin: pin.trim(), personId: person ? person.id : null });
    if (isNew) send({ t: 'person.create', self: true, name: finalName, mic: mic || null, ear: ear || null });
    onDone?.();
  };

  const option = (st: Strip) => {
    const taken = owner.get(st.id);
    const output = st.kind === 'bus' || st.kind === 'mtx';
    return (
      <option key={st.id} value={st.id} disabled={!!taken}>
        {`${st.label}${st.name ? ' · ' + st.name : ''}${output ? (st.stereo ? ' (stéréo)' : ' (mono)') : ''}${taken ? ' — ' + taken : ''}`}
      </option>
    );
  };

  return (
    <Sheet
      title="Bienvenue sur WingSpeak"
      narrow
      onClose={() => onDone?.()}
      footer={
        <>
          {onDone && <button type="button" className="btn" onClick={onDone}>Annuler</button>}
          <button type="button" className="btn primary" disabled={!ready} onClick={submit}>Entrer</button>
        </>
      }
    >
      <form className="form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="group">
          <div className="row">
            <span className="grow">Votre nom</span>
            <input className="field wide" autoFocus value={name} maxLength={30} placeholder="Ex. Cadreur 1"
              onChange={(e) => setName(e.target.value)} aria-label="Votre nom" />
          </div>
          <div className="row">
            <span className="grow">Je suis</span>
            <select className="select boxed wide" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Je suis">
              <option value={NEW}>Nouvelle personne</option>
              {people.length > 0 && (
                <optgroup label="Déjà enregistré">
                  {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </optgroup>
              )}
              <option value={NOBODY}>Régie ou observateur</option>
            </select>
          </div>
        </div>

        {isNew && (
          <div className="group">
            <div className="row">
              <div className="stack grow">
                <span>Mon micro</span>
                <span className="hint">Son entrée sur la console</span>
              </div>
              <select className="select boxed wide" value={mic} onChange={(e) => setMic(e.target.value)} aria-label="Mon micro">
                <option value="">Aucun</option>
                {sources.map(option)}
              </select>
            </div>
            <div className="row">
              <div className="stack grow">
                <span>Mon écoute</span>
                <span className="hint">Le bus de mon casque</span>
              </div>
              <select className="select boxed wide" value={ear} onChange={(e) => setEar(e.target.value)} aria-label="Mon écoute">
                <option value="">Aucune</option>
                {mixes.map(option)}
              </select>
            </div>
          </div>
        )}

        {hasPin && (
          <div className="group">
            <div className="row">
              <span className="grow">Code régie <span className="hint">(facultatif)</span></span>
              <input className="field wide" type="password" inputMode="numeric" value={pin}
                onChange={(e) => setPin(e.target.value)} aria-label="Code régie" />
            </div>
          </div>
        )}
        <button type="submit" hidden />
      </form>
      <p className="note">
        {isNew
          ? 'Ensuite, rejoignez un groupe : tout le monde dans le même groupe s’entend.'
          : hasPin
            ? 'Sans le code régie, vous pourrez couper votre micro, régler votre écoute et vous déplacer entre les groupes.'
            : 'Aucun code régie n’est défini : tout le monde peut tout modifier.'}
      </p>
    </Sheet>
  );
}
