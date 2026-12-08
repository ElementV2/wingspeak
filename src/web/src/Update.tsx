import { useState } from 'react';
import type { Settings } from '../../shared/types.ts';
import { send, useSnap } from './api.ts';
import { Icon, Toggle } from './ui.tsx';

const dateTime = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

/** "A new version is out" at the top of the board, for the régie; "updating" for everyone. */
export function UpdateBanner() {
  const u = useSnap((s) => s.update);
  const role = useSnap((s) => s.role);
  const [later, setLater] = useState<string | null>(null);
  if (!u) return null;
  if (u.stage === 'installing') {
    return (
      <div className="banner" role="status">
        <span className="dot yellow pulse" /> Installation de WingSpeak {u.latest}… L’application redémarre et cette page se recharge toute seule.
      </div>
    );
  }
  if (role !== 'regie') return null;
  if (u.stage === 'downloading') {
    return (
      <div className="banner" role="status">
        <Icon name="download" size={15} />
        <span style={{ flex: 1 }}>Téléchargement de WingSpeak {u.latest}… {Math.round(u.progress * 100)} %</span>
        <div style={{ width: 160, height: 4, borderRadius: 2, background: 'var(--track)' }}>
          <div style={{ width: `${u.progress * 100}%`, height: 4, borderRadius: 2, background: 'var(--accent)' }} />
        </div>
      </div>
    );
  }
  if (u.stage !== 'available' || !u.latest || u.latest === u.skipped || u.latest === later) return null;
  return (
    <div className="banner" role="status" style={{ background: 'color-mix(in srgb, var(--accent) 12%, transparent)', borderColor: 'color-mix(in srgb, var(--accent) 30%, transparent)' }}>
      <Icon name="download" size={15} style={{ color: 'var(--accent)' }} />
      <span style={{ flex: 1 }}>
        <b style={{ fontWeight: 600 }}>WingSpeak {u.latest}</b> est disponible <span className="secondary">(vous avez la {u.current})</span>
      </span>
      <button type="button" className="btn small ghost" onClick={() => send({ t: 'update.skip' })}>Ignorer cette version</button>
      <button type="button" className="btn small" onClick={() => setLater(u.latest)}>Plus tard</button>
      {u.canInstall ? (
        <button type="button" className="btn small primary" onClick={() => send({ t: 'update.install' })}>Mettre à jour</button>
      ) : u.page ? (
        <a className="btn small primary" href={u.page} target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}>Voir la version</a>
      ) : null}
    </div>
  );
}

export function UpdatePanel({ settings, set }: { settings: Settings; set: (p: Partial<Settings>) => void }) {
  const u = useSnap((s) => s.update);
  const status = !u ? '' : {
    idle: 'Pas encore vérifié',
    checking: 'Recherche…',
    uptodate: 'WingSpeak est à jour',
    available: `WingSpeak ${u.latest} est disponible`,
    downloading: `Téléchargement… ${Math.round(u.progress * 100)} %`,
    installing: 'Installation…',
    error: u.error ?? 'La recherche a échoué',
  }[u.stage];
  return (
    <>
      <div className="group">
        <div className="row">
          <span className="grow">Version installée</span>
          <span className="secondary tnum">{u?.current ?? '—'}</span>
        </div>
        <div className="row tall">
          <div className="stack grow">
            <span style={u?.stage === 'error' ? { color: 'var(--red)' } : undefined}>{status}</span>
            {u?.checkedAt && <span className="hint">Dernière vérification : {dateTime.format(u.checkedAt)}</span>}
          </div>
          {u?.stage === 'available' && u.canInstall ? (
            <button type="button" className="btn primary" onClick={() => send({ t: 'update.install' })}>Mettre à jour</button>
          ) : (
            <button type="button" className="btn" disabled={u?.stage === 'checking' || u?.stage === 'downloading' || u?.stage === 'installing'}
              onClick={() => send({ t: 'update.check' })}>Rechercher</button>
          )}
        </div>
        {u?.stage === 'available' && u.notes && (
          <div className="row tall">
            <div className="secondary" style={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflow: 'auto', userSelect: 'text' }}>{u.notes}</div>
          </div>
        )}
        <div className="row">
          <div className="stack grow">
            <span>Rechercher au lancement</span>
            <span className="hint">Regarde les dernières versions publiées sur GitHub à chaque ouverture, puis toutes les 12 heures.</span>
          </div>
          <Toggle label="Rechercher au lancement" on={settings.autoUpdate} onChange={(autoUpdate) => set({ autoUpdate })} />
        </div>
      </div>
      <p className="note">
        {u && !u.canInstall
          ? 'WingSpeak tourne depuis les sources : la mise à jour automatique ne fonctionne qu’avec la version installée.'
          : 'La mise à jour télécharge l’installateur depuis les releases GitHub de WingSpeak, vérifie son empreinte, puis redémarre l’application. Les navigateurs ouverts se reconnectent seuls.'}
        {u?.page && <> <a href={u.page} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>Notes de version</a></>}
      </p>
    </>
  );
}
