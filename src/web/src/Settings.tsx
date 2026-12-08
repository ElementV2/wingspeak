import { useEffect, useRef, useState } from 'react';
import type { ConsoleKind, Settings as S } from '../../shared/types.ts';
import { APP_VERSION, getIdentity, send, setIdentity, subscribeLog, toast, useSnap } from './api.ts';
import { Icon, Segmented, Sheet, Slider, Toggle, fmtDb } from './ui.tsx';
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
  const set = (patch: Partial<Omit<S, 'hasPin'>> & { pin?: string }) => send({ t: 'settings.update', patch });
  return (
    <Sheet
      title="Options"
      fixed
      onClose={onClose}
      head={
        <Segmented label="Rubrique" value={tab} onChange={setTab} options={[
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
      {tab === 'console' && <ConsoleTab settings={state.settings} set={set} />}
      {tab === 'routing' && <RoutingTab settings={state.settings} set={set} />}
      {tab === 'presets' && <PresetsTab />}
      {tab === 'access' && <AccessTab hasPin={state.settings.hasPin} set={set} />}
      {tab === 'updates' && <UpdatePanel settings={state.settings} set={set} />}
      {tab === 'log' && <LogTab />}
    </Sheet>
  );
}

export function ConsoleTab({ settings, set }: { settings: S; set: (p: Partial<S>) => void }) {
  const con = useSnap((s) => s.console);
  const scan = useSnap((s) => s.scan);
  const [ip, setIp] = useState(settings.ip);
  useEffect(() => setIp(settings.ip), [settings.ip]);
  const info = con?.info;
  const commitIp = (v: string) => v.trim() !== settings.ip && set({ ip: v.trim() });
  return (
    <>
      <div className="group">
        <div className="row">
          <span className="grow">Console</span>
          <Segmented<ConsoleKind> label="Type de console" value={settings.consoleKind} onChange={(consoleKind) => set({ consoleKind })}
            options={[['wing', 'WING'], ['x32', 'X32 / M32'], ['sim', 'Simulateur']]} />
        </div>
        {settings.consoleKind === 'sim' ? (
          <div className="row">
            <span className="grow">Simuler</span>
            <Segmented label="Modèle simulé" value={settings.simModel} onChange={(simModel) => set({ simModel })}
              options={[['wing', 'WING'], ['x32', 'X32']]} />
          </div>
        ) : (
          <div className="row">
            <span className="grow">Adresse IP</span>
            <input className="field narrow tnum" placeholder="192.168.1.50" value={ip} inputMode="decimal"
              onChange={(e) => setIp(e.target.value)} onBlur={(e) => commitIp(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && commitIp((e.target as HTMLInputElement).value)} aria-label="Adresse IP de la console" />
            <button type="button" className="btn" disabled={scan.running} onClick={() => send({ t: 'console.scan' })}>
              {scan.running ? 'Recherche…' : 'Rechercher'}
            </button>
          </div>
        )}
        {settings.consoleKind !== 'sim' && scan.results.length > 0 && scan.results.map((r) => (
          <div className="row" key={r.ip}>
            <span className={`dot ${r.kind === 'wing' ? 'green' : 'yellow'}`} />
            <div className="stack grow">
              <span>{r.model}{r.name ? ` · ${r.name}` : ''}</span>
              <span className="hint tnum">{r.ip}{r.firmware ? ` · ${r.firmware}` : ''}</span>
            </div>
            <button type="button" className="btn small" onClick={() => set({ consoleKind: r.kind, ip: r.ip })}>Utiliser</button>
          </div>
        ))}
      </div>
      {info && (
        <div className="group">
          <div className="row">
            <span className="grow">État</span>
            <span className="secondary">
              {info.status === 'online' ? (info.ready ? 'En ligne' : 'Lecture…') : info.status === 'connecting' ? 'Connexion…' : info.status === 'lost' ? 'Injoignable' : 'Arrêtée'}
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

export function RoutingTab({ settings, set }: { settings: S; set: (p: Partial<S>) => void }) {
  return (
    <>
      <div className="group">
        <div className="row">
          <div className="stack grow">
            <span>Chacun s’entend par défaut</span>
            <span className="hint">Pour les nouvelles personnes. Réglable ensuite pour chacune.</span>
          </div>
          <Toggle label="Chacun s’entend par défaut" on={settings.hearSelfDefault} onChange={(hearSelfDefault) => set({ hearSelfDefault })} />
        </div>
        <div className="row">
          <span className="label-col">Niveau par défaut</span>
          <Slider label="Niveau d’envoi par défaut" value={settings.defaultMicDb} min={-30} max={10} format={fmtDb}
            onChange={(defaultMicDb, final) => final && set({ defaultMicDb })} />
          <span className="value">{fmtDb(settings.defaultMicDb)}</span>
        </div>
        <div className="row tall">
          <div className="stack grow">
            <span>Garder la console alignée</span>
            <span className="hint">Si un envoi géré par WingSpeak est modifié sur la table ou par une scène, il est remis aussitôt.</span>
          </div>
          <Toggle label="Garder la console alignée" on={settings.enforce} onChange={(enforce) => set({ enforce })} />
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
            <Toggle label="Retour instantané" on={settings.wingSubscribe} onChange={(wingSubscribe) => set({ wingSubscribe })} />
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

export function PresetsTab() {
  const presets = useSnap((s) => s.state?.presets ?? []);
  const [name, setName] = useState('');
  const date = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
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
                <span className="hint">{date.format(p.savedAt)}</span>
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

export function AccessTab({ hasPin, set }: { hasPin: boolean; set: (p: { pin?: string }) => void }) {
  const urls = useSnap((s) => s.urls);
  const [pin, setPin] = useState('');
  const copy = (u: string) => {
    navigator.clipboard?.writeText(u).then(() => toast('info', 'Adresse copiée'), () => toast('error', 'Copie impossible'));
  };
  return (
    <>
      <div className="group">
        {urls.map((u) => (
          <div className="row" key={u}>
            <span className="ico"><Icon name="link" size={14} /></span>
            <span className="grow tnum selectable">{u}</span>
            <button type="button" className="btn small" onClick={() => copy(u)}><Icon name="copy" size={12} /> Copier</button>
          </div>
        ))}
        {!urls.length && <div className="row secondary">Aucune carte réseau détectée.</div>}
      </div>
      <p className="note">Ouvrez une de ces adresses sur un téléphone ou un ordinateur du même réseau.</p>
      <form className="group" onSubmit={(e) => {
        e.preventDefault();
        set({ pin });
        const id = getIdentity();
        if (id) setIdentity({ ...id, pin }); // keep this browser in régie with the new code
        setPin('');
        toast('info', pin ? 'Code régie enregistré' : 'Code régie retiré');
      }}>
        <div className="row">
          <div className="stack grow">
            <span>Code régie</span>
            <span className="hint">{hasPin ? 'Un code protège la régie.' : 'Aucun code : tout le monde a les droits de la régie.'}</span>
          </div>
          <input className="field narrow" type="password" placeholder={hasPin ? 'Nouveau code' : 'Code'} value={pin}
            onChange={(e) => setPin(e.target.value)} aria-label="Nouveau code régie" />
          <button type="submit" className="btn">{pin || !hasPin ? 'Enregistrer' : 'Retirer'}</button>
        </div>
      </form>
      <p className="note">Sans le code, chacun peut couper son micro, régler son écoute et se déplacer entre les groupes, mais pas les autres.</p>
    </>
  );
}

export function LogTab() {
  const log = useSnap((s) => s.log);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    subscribeLog(true);
    return () => subscribeLog(false);
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight;
  }, [log]);
  const time = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return (
    <>
      <div className="group log" ref={ref}>
        {log.map((l, k) => (
          <div key={k} className={`l ${l.dir}`}>
            <span className="t">{time.format(l.t)}</span>
            {l.dir === 'out' ? '→ ' : l.dir === 'in' ? '← ' : ''}{l.text}
          </div>
        ))}
        {!log.length && <div className="info">Rien pour l’instant.</div>}
      </div>
      <p className="note">→ ce que WingSpeak envoie à la console, ← ce qui a changé sur la console. Version {APP_VERSION}.</p>
    </>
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
