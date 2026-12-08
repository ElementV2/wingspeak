import { useState } from 'react';
import type { Settings } from '../../shared/types.ts';
import { send, updateSettings, useSnap } from './api.ts';
import { Icon, Toggle, fmtDateTime } from './ui.tsx';

/** "A new version is out" at the top of the board, for the régie; "updating" for everyone. */
export function UpdateBanner() {
  const u = useSnap((s) => s.update);
  const role = useSnap((s) => s.role);
  const [later, setLater] = useState<string | null>(null);
  if (!u) return null;
  if (u.stage === 'installing') {
    return (
      <div className="banner" role="status">
        <span className="dot yellow pulse" />
        <span className="text">Installation de WingSpeak {u.latest}… L’application redémarre et cette page se recharge toute seule.</span>
      </div>
    );
  }
  if (role !== 'regie') return null;
  if (u.stage === 'downloading') {
    return (
      // The percentage is a progress bar, not a stream of announcements.
      <div className="banner blue">
        <Icon name="download" size={15} />
        <span className="text">Téléchargement de WingSpeak {u.latest}…</span>
        <div className="progress" role="progressbar" aria-label={`Téléchargement de WingSpeak ${u.latest}`}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(u.progress * 100)}>
          <div style={{ width: `${u.progress * 100}%` }} />
        </div>
      </div>
    );
  }
  if (u.stage !== 'available' || !u.latest || u.latest === u.skipped || u.latest === later) return null;
  return (
    <div className={`banner ${u.error ? 'red' : 'blue'}`} role="status">
      <Icon name="download" size={15} style={{ color: u.error ? 'var(--red-text)' : 'var(--accent)', flex: 'none' }} />
      <span className="text">
        {u.error ? (
          <>{u.error}. <span className="secondary">WingSpeak {u.latest} reste disponible.</span></>
        ) : (
          <><b>WingSpeak {u.latest}</b> est disponible <span className="secondary">(vous avez la {u.current})</span></>
        )}
      </span>
      <span className="banner-actions">
        <button type="button" className="btn small ghost" onClick={() => send({ t: 'update.skip' })}>Ignorer cette version</button>
        <button type="button" className="btn small" onClick={() => setLater(u.latest)}>Plus tard</button>
        {u.canInstall ? (
          <button type="button" className="btn small primary" onClick={() => send({ t: 'update.install' })}>{u.error ? 'Réessayer' : 'Mettre à jour'}</button>
        ) : u.page ? (
          <a className="btn small primary" href={u.page} target="_blank" rel="noreferrer">Voir la version</a>
        ) : null}
      </span>
    </div>
  );
}

export function UpdatePanel({ settings }: { settings: Settings }) {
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
  // An install that failed: the update stays offered, the reason in red next to "Réessayer".
  const failed = u?.stage === 'error' || (u?.stage === 'available' && !!u.error);
  return (
    <>
      <div className="group">
        <div className="row">
          <span className="grow">Version installée</span>
          <span className="secondary tnum">{u?.current ?? '—'}</span>
        </div>
        <div className="row tall">
          <div className="stack grow">
            <span className={failed ? 'error-text' : undefined}>{u?.stage === 'available' && u.error ? u.error : status}</span>
            {u?.stage === 'available' && u.error && <span className="hint">WingSpeak {u.latest} reste disponible.</span>}
            {u?.checkedAt && <span className="hint">Dernière vérification : {fmtDateTime.format(u.checkedAt)}</span>}
          </div>
          {u?.stage === 'available' && u.canInstall ? (
            <button type="button" className="btn primary" onClick={() => send({ t: 'update.install' })}>{u.error ? 'Réessayer' : 'Mettre à jour'}</button>
          ) : (
            <button type="button" className="btn" disabled={u?.stage === 'checking' || u?.stage === 'downloading' || u?.stage === 'installing'}
              onClick={() => send({ t: 'update.check' })}>Rechercher</button>
          )}
        </div>
        {u?.stage === 'available' && u.notes && (
          <div className="row tall">
            <div className="secondary notes">{u.notes}</div>
          </div>
        )}
        <div className="row">
          <div className="stack grow">
            <span>Rechercher au lancement</span>
            <span className="hint">Regarde les dernières versions publiées sur GitHub à chaque ouverture, puis toutes les 12 heures.</span>
          </div>
          <Toggle label="Rechercher au lancement" on={settings.autoUpdate} onChange={(autoUpdate) => updateSettings({ autoUpdate })} />
        </div>
      </div>
      <p className="note">
        {u && !u.canInstall
          ? 'WingSpeak tourne depuis les sources : la mise à jour automatique ne fonctionne qu’avec la version installée.'
          : 'La mise à jour télécharge l’installateur depuis les releases GitHub de WingSpeak, vérifie son empreinte, puis redémarre l’application. Les navigateurs ouverts se reconnectent seuls.'}
        {u?.page && <> <a className="link" href={u.page} target="_blank" rel="noreferrer">Notes de version</a></>}
      </p>
    </>
  );
}
