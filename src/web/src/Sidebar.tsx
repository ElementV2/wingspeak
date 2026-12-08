import { useMemo, useState } from 'react';
import { useDraggable } from '@dnd-kit/core';
import type { Strip } from '../../shared/types.ts';
import { send } from './api.ts';
import type { StripIndex } from './Person.tsx';
import { Icon, Segmented } from './ui.tsx';

/** The console's inputs and outputs, to drag onto people or into rooms. Régie only. */
export function Sidebar({ sources, mixes, strips }: { sources: Strip[]; mixes: Strip[]; strips: StripIndex }) {
  const [query, setQuery] = useState('');
  const anyNamed = sources.some((s) => s.name) || mixes.some((s) => s.name);
  const [filter, setFilter] = useState<'named' | 'all'>('named');
  const showAll = filter === 'all' || !anyNamed;
  const match = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (s: Strip) =>
      (showAll || !!s.name || strips.owner.has(s.id)) &&
      (!q || s.name.toLowerCase().includes(q) || s.label.toLowerCase().includes(q));
  }, [query, showAll, strips.owner]);
  const src = sources.filter(match);
  const mix = mixes.filter(match);

  return (
    <aside className="sidebar" aria-label="Console">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div className="section-title" style={{ margin: 0 }}>Console</div>
        {anyNamed && (
          <Segmented label="Voies affichées" value={filter} onChange={setFilter} options={[['named', 'Nommées'], ['all', 'Toutes']]} />
        )}
      </div>
      <div className="search">
        <Icon name="search" size={13} />
        <input className="field" placeholder="Rechercher une voie" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Rechercher une voie" />
      </div>
      <div className="strips">
        <div className="section-title">Micros et sources <span className="count">{src.length}</span></div>
        {src.map((s) => <StripItem key={s.id} strip={s} owner={strips.owner.get(s.id)?.name} />)}
        {!src.length && <div className="tertiary" style={{ padding: '4px 8px' }}>Aucune voie</div>}
        <div className="section-title">Écoutes <span className="count">{mix.length}</span></div>
        {mix.map((s) => <StripItem key={s.id} strip={s} owner={strips.owner.get(s.id)?.name} />)}
        {!mix.length && <div className="tertiary" style={{ padding: '4px 8px' }}>Aucune sortie</div>}
      </div>
      <div className="sidebar-foot">
        <span className="tertiary" style={{ fontSize: 12, padding: '0 2px' }}>
          Glissez une voie sur une personne pour la lui attribuer, ou dans un groupe pour créer quelqu’un.
        </span>
        <button type="button" className="btn" onClick={() => send({ t: 'auto.persons' })}>
          <Icon name="wand" size={14} /> Créer les personnes depuis les noms
        </button>
      </div>
    </aside>
  );
}

function StripItem({ strip, owner }: { strip: Strip; owner?: string }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `s:${strip.id}` });
  const output = strip.kind === 'bus' || strip.kind === 'mtx';
  return (
    <div ref={setNodeRef} className={`strip${owner ? ' used' : ''}${isDragging ? ' dragging' : ''}`} {...attributes} {...listeners}
      aria-label={`${strip.label} ${strip.name}`} aria-roledescription="voie déplaçable">
      <span className="bar" style={strip.color ? { background: strip.color } : undefined} />
      <span className="label tnum">{strip.label}</span>
      <span className="name">{strip.name || <span className="tertiary">Sans nom</span>}</span>
      {owner ? (
        <span className="owner" title={`Attribuée à ${owner}`}>
          <Icon name="person" size={11} style={{ verticalAlign: -1, marginRight: 3 }} />
          {strip.name.toLowerCase().includes(owner.toLowerCase()) ? '' : owner}
        </span>
      ) : (output || strip.stereo) && (
        <span className="pill" style={{ height: 18, fontSize: 11, padding: '0 6px' }}>{strip.stereo ? 'Stéréo' : 'Mono'}</span>
      )}
    </div>
  );
}
