import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ConsoleKind, Preset, Settings as S } from '../../shared/types.ts';
import { copyAddress, getIdentity, patchIdentity, send, setIdentity, subscribeLog, toast, updateSettings, useSnap } from './api.ts';
import { Icon, Segmented, Sheet, Toggle, consoleStatus, fmtClock, fmtDateTime } from './ui.tsx';
import { LevelRow } from './Controls.tsx';
import { UpdatePanel } from './Update.tsx';

type Tab = 'console' | 'routing' | 'presets' | 'access' | 'updates' | 'log';

export function Settings({ onClose }: { onClose: () => void }) {
  const role = useSnap((s) => s.role);
  if (role !== 'regie') return <Unlock onClose={onClose} />;
  return <RegieSettings onClose={onClose} />;
}

function RegieSettings({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('console');
  const state = useSnap((s) => s.state)!;
  return (
    <Sheet
      title="Options"
      fixed
      onClose={onClose}
      head={
        <Segmented tabs label="Rubrique" value={tab} onChange={setTab} options={[
          ['console', 'Console'], ['routing', 'Écoutes'], ['presets', 'Configurations'], ['access', 'Accès'], ['updates', 'Mises à jour'], ['log', 'Journal'],
        ]} />
      }
      footer={
        <>
          <button type="button" className="btn ghost" onClick={() => { becomeParticipant(); onClose(); }}>
            <Icon name="person" size={14} /> Passer en mode participant
          </button>
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={onClose}>OK</button>
        </>
      }
    >
      {tab === 'console' && <ConsoleTab settings={state.settings} />}
      {tab === 'routing' && <RoutingTab settings={state.settings} />}
      {tab === 'presets' && <PresetsTab />}
      {tab === 'access' && <AccessTab hasPin={state.settings.hasPin} />}
      {tab === 'updates' && <UpdatePanel settings={state.settings} />}
      {tab === 'log' && <LogTab />}
    </Sheet>
  );
}

export function ConsoleTab({ settings }: { settings: S }) {
  const con = useSnap((s) => s.console);
  const scan = useSnap((s) => s.scan);
  const [ip, setIp] = useState(settings.ip);
  useEffect(() => setIp(settings.ip), [settings.ip]);
  const info = con?.info;
  // Enter leaves the field; the blur that follows commits, once.
  const commitIp = (v: string) => v.trim() !== settings.ip && updateSettings({ ip: v.trim() });
  return (
    <>
      <div className="group">
        <div className="row">
          <span className="grow">Console</span>
          <Segmented<ConsoleKind> label="Type de console" value={settings.consoleKind} onChange={(consoleKind) => updateSettings({ consoleKind })}
            options={[['wing', 'WING'], ['x32', 'X32 / M32'], ['sim', 'Simulateur']]} />
        </div>
        {settings.consoleKind === 'sim' ? (
          <div className="row">
            <span className="grow">Simuler</span>
            <Segmented label="Modèle simulé" value={settings.simModel} onChange={(simModel) => updateSettings({ simModel })}
              options={[['wing', 'WING'], ['x32', 'X32']]} />
          </div>
        ) : (
          <div className="row">
            <span className="grow">Adresse IP</span>
            <span className="row-end">
              <input className="field tnum" placeholder="192.168.1.50" value={ip} inputMode="decimal"
                onChange={(e) => setIp(e.target.value)} onBlur={(e) => commitIp(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} aria-label="Adresse IP de la console" />
              <button type="button" className="btn" disabled={scan.running} onClick={() => send({ t: 'console.scan' })}>
                {scan.running ? 'Recherche…' : 'Rechercher'}
              </button>
            </span>
          </div>
        )}
        {settings.consoleKind !== 'sim' && scan.results.length > 0 && scan.results.map((r) => (
          <div className="row" key={r.ip}>
            <span className={`dot ${r.kind === 'wing' ? 'green' : 'yellow'}`} />
            <div className="stack grow">
              <span>{r.model}{r.name ? ` · ${r.name}` : ''}</span>
              <span className="hint tnum">{r.ip}{r.firmware ? ` · ${r.firmware}` : ''}</span>
            </div>
            <button type="button" className="btn small" onClick={() => updateSettings({ consoleKind: r.kind, ip: r.ip })}>Utiliser</button>
          </div>
        ))}
      </div>
      {info && (
        <div className="group">
          <div className="row">
            <span className="grow">État</span>
            <span className="secondary">
              {consoleStatus(info).text}
              {info.rttMs !== null && info.status === 'online' ? ` · ${info.rttMs} ms` : ''}
            </span>
          </div>
          {info.model && <div className="row"><span className="grow">Modèle</span><span className="secondary">{info.model}{info.name ? ` · ${info.name}` : ''}</span></div>}
          {info.firmware && <div className="row"><span className="grow">Firmware</span><span className="secondary tnum">{info.firmware}</span></div>}
          {info.error && <div className="row"><span className="grow">Erreur</span><span className="error-text">{info.error}</span></div>}
          <div className="row">
            <span className="grow">Voies lues</span>
            <span className="secondary tnum">{con.topology.sources.length} entrées · {con.topology.mixes.length} écoutes</span>
            <button type="button" className="btn small" onClick={() => send({ t: 'console.reconnect' })}>Reconnecter</button>
          </div>
        </div>
      )}
      <p className="note">
        {settings.consoleKind === 'wing'
          ? 'WING, WING Compact et WING Rack : OSC sur le port UDP 2223. Les 16 bus et les 8 matrices servent d’écoutes.'
          : settings.consoleKind === 'x32'
            ? 'X32 et M32 (toutes versions) : OSC sur le port UDP 10023. Les 16 bus servent d’écoutes ; des bus liés forment une écoute stéréo.'
            : 'Le simulateur imite une console pour préparer les groupes sans matériel. Rien ne part sur le réseau.'}
      </p>
    </>
  );
}

export function RoutingTab({ settings }: { settings: S }) {
  return (
    <>
      <div className="group">
        <div className="row">
          <div className="stack grow">
            <span>Chacun s’entend par défaut</span>
            <span className="hint">Pour les nouvelles personnes. Réglable ensuite pour chacune.</span>
          </div>
          <Toggle label="Chacun s’entend par défaut" on={settings.hearSelfDefault} onChange={(hearSelfDefault) => updateSettings({ hearSelfDefault })} />
        </div>
        <div className="row">
          <LevelRow label="Niveau par défaut" value={settings.defaultMicDb} onChange={(defaultMicDb, final) => final && updateSettings({ defaultMicDb })} />
        </div>
        <div className="row tall">
          <div className="stack grow">
            <span>Garder la console alignée</span>
            <span className="hint">Si un envoi géré par WingSpeak est modifié sur la table ou par une scène, il est remis aussitôt.</span>
          </div>
          <Toggle label="Garder la console alignée" on={settings.enforce} onChange={(enforce) => updateSettings({ enforce })} />
        </div>
        {settings.consoleKind === 'wing' && (
          <div className="row tall">
            <div className="stack grow">
              <span>Retour instantané (WING)</span>
              <span className="hint">
                Reçoit chaque changement de la table immédiatement. La WING n’accepte qu’un seul abonnement OSC :
                laissez désactivé si Companion ou une autre application OSC tourne en même temps.
              </span>
            </div>
            <Toggle label="Retour instantané" on={settings.wingSubscribe} onChange={(wingSubscribe) => updateSettings({ wingSubscribe })} />
          </div>
        )}
      </div>
      <div className="group">
        <div className="row tall">
          <div className="stack grow">
            <span>Passer les envois en pré-fader</span>
            <span className="hint">Règle en « PRE » chaque envoi micro → écoute utilisé, pour que les faders de la face n’agissent pas sur les écoutes.</span>
          </div>
          <button type="button" className="btn" onClick={() => send({ t: 'console.prepare' })}>Appliquer</button>
        </div>
      </div>
      <p className="note">
        WingSpeak ne touche qu’aux envois des micros vers les écoutes attribuées, au volume et au mute de ces écoutes.
        Les voies elles-mêmes, la face et la façade ne sont jamais modifiées.
      </p>
    </>
  );
}

const NO_PRESETS: Preset[] = [];

export function PresetsTab() {
  const presets = useSnap((s) => s.state?.presets ?? NO_PRESETS);
  const [name, setName] = useState('');
  return (
    <>
      <form className="group" onSubmit={(e) => { e.preventDefault(); send({ t: 'preset.save', name }); setName(''); }}>
        <div className="row">
          <input className="field grow" placeholder="Nom de la configuration" value={name} onChange={(e) => setName(e.target.value)} aria-label="Nom de la configuration" />
          <button type="submit" className="btn">Enregistrer</button>
        </div>
      </form>
      {presets.length > 0 && (
        <div className="group">
          {presets.map((p) => (
            <div className="row" key={p.id}>
              <div className="stack grow">
                <span>{p.name}</span>
                <span className="hint">{fmtDateTime.format(p.savedAt)}</span>
              </div>
              <button type="button" className="btn small" onClick={() => send({ t: 'preset.load', id: p.id })}>Charger</button>
              <button type="button" className="iconbtn" aria-label={`Supprimer ${p.name}`} onClick={() => send({ t: 'preset.delete', id: p.id })}>
                <Icon name="trash" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      <p className="note">Une configuration garde les personnes, leurs micros et écoutes, et les groupes. Charger remplace la disposition actuelle pour tout le monde.</p>
    </>
  );
}

export function AccessTab({ hasPin }: { hasPin: boolean }) {
  const urls = useSnap((s) => s.urls);
  const [pin, setPin] = useState('');
  return (
    <>
      <div className="group">
        {urls.map((u) => (
          <div className="row" key={u}>
            <span className="ico"><Icon name="link" size={14} /></span>
            <span className="grow tnum selectable">{u}</span>
            <button type="button" className="btn small" onClick={() => copyAddress(u)}><Icon name="copy" size={12} /> Copier</button>
          </div>
        ))}
        {!urls.length && <div className="row secondary">Aucune carte réseau détectée.</div>}
      </div>
      <p className="note">Ouvrez une de ces adresses sur un téléphone ou un ordinateur du même réseau.</p>
      <form className="group" onSubmit={(e) => {
        e.preventDefault();
        updateSettings({ pin });
        patchIdentity({ pin }); // keep this browser in régie with the new code
        setPin('');
        toast('info', pin ? 'Code régie enregistré' : 'Code régie retiré');
      }}>
        <div className="row">
          <div className="stack grow">
            <span>Code régie</span>
            <span className="hint">{hasPin ? 'Un code protège la régie.' : 'Aucun code : tout le monde a les droits de la régie.'}</span>
          </div>
          <span className="row-end">
            <input className="field" type="password" placeholder={hasPin ? 'Nouveau code' : 'Code'} value={pin}
              onChange={(e) => setPin(e.target.value)} aria-label="Nouveau code régie" />
            <button type="submit" className="btn">{pin || !hasPin ? 'Enregistrer' : 'Retirer'}</button>
          </span>
        </div>
      </form>
      <p className="note">Sans le code, chacun peut couper son micro, régler son écoute et se déplacer entre les groupes, mais pas les autres.</p>
    </>
  );
}

const LOG_TAGS: Record<string, string> = { out: 'Envoi', in: 'Console', info: 'Info', error: 'Erreur' };

/** Newest first. Stays on the newest lines, unless one scrolled down to read older ones. */
export function LogTab() {
  const log = useSnap((s) => s.log);
  const ref = useRef<HTMLDivElement>(null);
  const newest = useRef(0);
  useEffect(() => {
    subscribeLog(true);
    return () => subscribeLog(false);
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.scrollTop > 24) {
      // Reading older lines: the new ones come in above, push the view down by exactly their height.
      let added = 0;
      for (const row of el.children) {
        if (Number((row as HTMLElement).dataset.seq) <= newest.current) break;
        added += (row as HTMLElement).offsetHeight;
      }
      el.scrollTop += added;
    } else el.scrollTop = 0;
    newest.current = log[log.length - 1]?.seq ?? 0;
  }, [log]);
  const lines = [];
  for (let k = log.length - 1; k >= 0; k--) {
    const l = log[k]!;
    lines.push(
      <div key={l.seq} data-seq={l.seq} className={`l ${l.dir}`}>
        <span className="t tnum">{fmtClock.format(l.t)}</span>
        <span className="tag">{LOG_TAGS[l.dir] ?? l.dir}</span>
        <span className="msg">{l.text}</span>
      </div>,
    );
  }
  return (
    <div className="group log" ref={ref} aria-live="off">
      {lines.length ? lines : <div className="empty-log">Rien pour l’instant.</div>}
    </div>
  );
}

/** Back to the participant view on this browser (the régie code is forgotten here). */
function becomeParticipant() {
  const id = getIdentity();
  setIdentity({ name: id?.name ?? 'Invité', personId: id?.personId ?? null, pin: '', participant: true });
}

function Unlock({ onClose }: { onClose: () => void }) {
  const hasPin = useSnap((s) => s.state?.settings.hasPin ?? false);
  const [pin, setPin] = useState('');
  const submit = () => {
    const id = getIdentity();
    setIdentity({ name: id?.name ?? 'Régie', personId: id?.personId ?? null, pin: pin.trim(), participant: false });
    onClose();
  };
  return (
    <Sheet title="Passer en régie" narrow onClose={onClose} footer={
      <>
        <button type="button" className="btn" onClick={onClose}>Annuler</button>
        <button type="button" className="btn primary" onClick={submit}>{hasPin ? 'Déverrouiller' : 'Passer en régie'}</button>
      </>
    }>
      {hasPin && (
        <form className="group" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div className="row">
            <span className="grow">Code régie</span>
            <input className="field narrow" type="password" autoFocus value={pin} onChange={(e) => setPin(e.target.value)} aria-label="Code régie" />
          </div>
        </form>
      )}
      <p className="message">
        La régie crée les groupes, attribue les micros et les écoutes, et déplace tout le monde.
        {!hasPin && ' Aucun code n’est demandé : la régie n’est pas protégée.'}
      </p>
    </Sheet>
  );
}
