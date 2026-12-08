import { useState } from 'react';
import type { AppState } from '../../shared/types.ts';
import { setIdentity } from './api.ts';
import { Sheet } from './ui.tsx';

/** First visit from this browser: a name, optionally "who I am", and the régie code if there is one. */
export function Join({ state }: { state: AppState }) {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const [name, setName] = useState(local ? 'Régie' : '');
  const [personId, setPersonId] = useState('');
  const [pin, setPin] = useState('');
  const people = Object.values(state.persons).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const hasPin = state.settings.hasPin;
  const submit = () => {
    const person = people.find((p) => p.id === personId);
    setIdentity({ name: name.trim() || person?.name || 'Invité', pin: pin.trim(), personId: personId || null });
  };
  return (
    <Sheet
      title="Bienvenue sur WingSpeak"
      narrow
      onClose={() => undefined}
      footer={<button type="button" className="btn primary" onClick={submit}>Entrer</button>}
    >
      <form className="group" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="row">
          <span className="grow">Votre nom</span>
          <input className="field" style={{ width: 190 }} autoFocus value={name} maxLength={30} placeholder="Ex. Marie"
            onChange={(e) => setName(e.target.value)} aria-label="Votre nom" />
        </div>
        <div className="row">
          <span className="grow">Je suis</span>
          <select className="select" value={personId} onChange={(e) => setPersonId(e.target.value)} aria-label="Je suis">
            <option value="">Personne (régie, observateur)</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        {hasPin && (
          <div className="row">
            <span className="grow">Code régie <span className="hint">(facultatif)</span></span>
            <input className="field" style={{ width: 120 }} type="password" inputMode="numeric" value={pin}
              onChange={(e) => setPin(e.target.value)} aria-label="Code régie" />
          </div>
        )}
        <button type="submit" hidden />
      </form>
      <p className="note" style={{ margin: '-6px 4px 0' }}>
        {hasPin
          ? 'Sans le code régie, vous pourrez couper votre micro, régler votre écoute et vous déplacer entre les groupes.'
          : 'Aucun code régie n’est défini : tout le monde peut tout modifier. Vous pouvez en ajouter un dans Options › Accès.'}
      </p>
    </Sheet>
  );
}
