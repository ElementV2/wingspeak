import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NAME_MAX, type ConsoleKind, type Preset, type Settings as S } from '../../shared/types.ts';
import { isIPv4 } from '../../shared/text.ts';
import { COMPANION_MODULE_PATH } from '../../shared/ports.ts';
import { copyText, dismissPrepare, getIdentity, patchIdentity, prepareSends, send, setIdentity, subscribeLog, toast, updateSettings, useSnap } from './api.ts';
import { consoleStatus, fmtClock, fmtDateTime } from './format.ts';
import { ConfirmSheet, Icon, Segmented, SettingRow, Sheet, ToggleRow, useConfirm } from './ui.tsx';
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
  // Said at once, not after a failed connection: "192.168.1.5O" is not an address.
  const ipInvalid = ip.trim() !== '' && !isIPv4(ip);
  return (
    <>
      <div className="group">
        <SettingRow label="Console">
          <Segmented<ConsoleKind> label="Type de console" value={settings.consoleKind} onChange={(consoleKind) => updateSettings({ consoleKind })}
            options={[['wing', 'WING'], ['x32', 'X32 / M32'], ['xair', 'XR / MR'], ['sim', 'Simulateur']]} />
        </SettingRow>
        {settings.consoleKind === 'sim' ? (
          <SettingRow label="Simuler">
            <Segmented label="Modèle simulé" value={settings.simModel} onChange={(simModel) => updateSettings({ simModel })}
              options={[['wing', 'WING'], ['x32', 'X32'], ['xair', 'XR18']]} />
          </SettingRow>
        ) : (
          <SettingRow label="Adresse IP" hint={ipInvalid ? <span className="error-text" role="alert">Adresse IP invalide (ex. 192.168.1.50)</span> : undefined}>
            <span className="row-end">
              <input className={`field tnum${ipInvalid ? ' invalid' : ''}`} placeholder="192.168.1.50" value={ip} inputMode="decimal" maxLength={15}
                aria-invalid={ipInvalid} spellCheck={false} autoComplete="off"
                onChange={(e) => setIp(e.target.value)} onBlur={(e) => commitIp(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} aria-label="Adresse IP de la console" />
              <button type="button" className="btn" disabled={scan.running} onClick={() => send({ t: 'console.scan' })}>
                {scan.running ? 'Recherche…' : 'Rechercher'}
              </button>
            </span>
          </SettingRow>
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
      {settings.consoleKind === 'wing' && (
        <div className="group">
          <ToggleRow label="Liaison TCP native" on={settings.wingNative} onChange={(wingNative) => updateSettings({ wingNative })}
            hint="Envoi et retour instantané par le protocole natif de la WING, sans toucher à l’OSC : Companion garde son abonnement. Si le TCP ne passe pas, WingSpeak bascule en OSC et revient au TCP dès que possible." />
          <ToggleRow label="Retour instantané en OSC" on={settings.wingSubscribe}
            onChange={(wingSubscribe) => updateSettings({ wingSubscribe })}
            hint="Seulement quand la liaison passe par l’OSC. Prend l’unique abonnement OSC de la WING : laissez désactivé si Companion tourne en même temps (WingSpeak relit alors la console toutes les 3 s)." />
        </div>
      )}
      {info && (
        <div className="group">
          <SettingRow label="État">
            <span className="secondary" role="status">
              {consoleStatus(info).text}
              {info.rttMs !== null && info.status === 'online' ? ` · ${info.rttMs} ms` : ''}
            </span>
          </SettingRow>
          {info.kind === 'wing' && info.link && (
            <SettingRow label="Liaison">
              <span className="secondary">
                {info.link === 'tcp' ? 'TCP natif (port 2222)' : settings.wingNative ? 'OSC (repli, TCP indisponible)' : 'OSC (port 2223)'}
              </span>
            </SettingRow>
          )}
          {info.model && <SettingRow label="Modèle"><span className="secondary">{info.model}{info.name ? ` · ${info.name}` : ''}</span></SettingRow>}
          {info.firmware && <SettingRow label="Firmware"><span className="secondary tnum">{info.firmware}</span></SettingRow>}
          {info.error && <SettingRow label="Erreur"><span className="error-text">{info.error}</span></SettingRow>}
          <SettingRow label="Voies lues">
            <span className="secondary tnum">{con.topology.sources.length} entrées · {con.topology.mixes.length} écoutes</span>
            <button type="button" className="btn small" onClick={() => send({ t: 'console.reconnect' })}>Reconnecter</button>
          </SettingRow>
        </div>
      )}
      <p className="note">
        {settings.consoleKind === 'wing'
          ? 'WING, WING Compact et WING Rack : protocole natif sur le port TCP 2222 (16 clients au plus, WING Edit compris), OSC sur le port UDP 2223 en repli. Les 16 bus et les 8 matrices servent d’écoutes.'
          : settings.consoleKind === 'x32'
            ? 'X32 et M32 (toutes versions) : OSC sur le port UDP 10023. Les 16 bus servent d’écoutes ; des bus liés forment une écoute stéréo.'
            : settings.consoleKind === 'xair'
              ? 'Behringer XR12, XR16, XR18, X18 et Midas MR12, MR18 : OSC sur le port UDP 10024. Les bus (2, 4 ou 6 selon le modèle) servent d’écoutes ; des bus liés forment une écoute stéréo.'
            : 'Le simulateur imite une console pour préparer les groupes sans matériel. Rien ne part sur le réseau.'}
      </p>
    </>
  );
}

export function RoutingTab({ settings }: { settings: S }) {
  return (
    <>
      <div className="group">
        <ToggleRow label="Chacun s’entend par défaut" hint="Pour les nouvelles personnes. Réglable ensuite pour chacune."
          on={settings.hearSelfDefault} onChange={(hearSelfDefault) => updateSettings({ hearSelfDefault })} />
        <div className="row">
          <LevelRow label="Niveau par défaut" value={settings.defaultMicDb} onChange={(defaultMicDb, final) => final && updateSettings({ defaultMicDb })} />
        </div>
        <ToggleRow label="Garder la console alignée" on={settings.enforce} onChange={(enforce) => updateSettings({ enforce })}
          hint="Si un envoi géré par WingSpeak est modifié sur la table ou par une scène, il est remis aussitôt." />
      </div>
      <div className="group">
        <SettingRow label="Passer les envois en pré-fader"
          hint="Règle en « PRE » chaque envoi micro → écoute utilisé, pour que les faders de la face n’agissent pas sur les écoutes.">
          <button type="button" className="btn" onClick={() => prepareSends()}>Appliquer</button>
        </SettingRow>
      </div>
      <PrepareConfirm />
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
  const confirm = useConfirm();
  // Loading replaces everyone's groups at once, in the middle of a show perhaps: asked first.
  const load = (p: Preset) => confirm.ask({
    title: `Charger « ${p.name} » ?`,
    text: 'Les personnes, leurs micros et écoutes et les groupes actuels sont remplacés pour tout le monde. Enregistrez d’abord la disposition actuelle pour la retrouver.',
    confirm: 'Charger',
    onConfirm: () => send({ t: 'preset.load', id: p.id }),
  });
  const remove = (p: Preset) => confirm.ask({
    title: `Supprimer « ${p.name} » ?`,
    text: 'Cette configuration enregistrée sera supprimée définitivement.',
    confirm: 'Supprimer',
    danger: true,
    onConfirm: () => send({ t: 'preset.delete', id: p.id }),
  });
  return (
    <>
      <form className="group" onSubmit={(e) => { e.preventDefault(); send({ t: 'preset.save', name }); setName(''); }}>
        <div className="row">
          <input className="field grow" placeholder="Nom de la configuration" value={name} maxLength={NAME_MAX}
            onChange={(e) => setName(e.target.value)} aria-label="Nom de la configuration" />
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
              <button type="button" className="btn small" onClick={() => load(p)}>Charger…</button>
              <button type="button" className="iconbtn" aria-label={`Supprimer ${p.name}`} title="Supprimer" onClick={() => remove(p)}>
                <Icon name="trash" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      <p className="note">Une configuration garde les personnes, leurs micros et écoutes, et les groupes. Charger remplace la disposition actuelle pour tout le monde.</p>
      {confirm.sheet}
    </>
  );
}

/**
 * Before pre-fader also changes mixes nobody uses here: on an X32 the pre/post tap belongs to a pair
 * of buses, so an ear alone in its pair moves its neighbour's tap too (for the same mics only).
 */
function PrepareConfirm() {
  const ask = useSnap((s) => s.prepareConfirm);
  if (!ask) return null;
  const many = ask.neighbours.length > 1;
  return (
    <ConfirmSheet title="Passer en pré-fader ?" confirm="Appliquer quand même" onClose={dismissPrepare} onConfirm={() => prepareSends(true)} text={
      <>
        <p className="sheet-text">
          Sur cette console, le réglage pré/post se fait par paire de bus. {many ? 'Ces bus, qui ne sont' : 'Ce bus, qui n’est'} l’écoute
          de personne ici, {many ? 'passeront' : 'passera'} aussi en pré-fader pour les micros de WingSpeak :
        </p>
        <div className="group">
          {ask.neighbours.map((n) => <div className="row" key={n}>{n}</div>)}
        </div>
        <p className="note">Les autres entrées et leurs envois ne changent pas. Pour l’éviter, liez ces bus par paires sur la console, ou donnez les deux bus d’une paire comme écoutes.</p>
      </>
    } />
  );
}

/** The régie code. (The address to give out is in the launcher, next to the network card it belongs to.) */
export function AccessTab({ hasPin }: { hasPin: boolean }) {
  const [pin, setPin] = useState('');
  const confirm = useConfirm();
  // Spaces around do not count (the unlock sheet trims what is typed the same way).
  const code = pin.trim();
  const apply = (next: string) => {
    updateSettings({ pin: next });
    patchIdentity({ pin: next }); // keep this browser in régie with the new code
    setPin('');
    toast('info', next ? 'Code régie enregistré' : 'Code régie retiré');
  };
  // Removing it opens the régie to everyone: its own button, always asked first.
  const remove = () => confirm.ask({
    title: 'Retirer le code régie ?',
    text: 'Tous ceux qui ouvrent l’adresse auront les droits de la régie : déplacer tout le monde, attribuer les micros et les écoutes, changer les options.',
    confirm: 'Retirer le code',
    danger: true,
    onConfirm: () => apply(''),
  });
  return (
    <>
      <section className="section">
        <div className="section-title">Régie</div>
        <form className="group" onSubmit={(e) => {
          e.preventDefault();
          if (code) apply(code);
        }}>
          <SettingRow label={hasPin ? 'Changer le code' : 'Code régie'} hint={hasPin ? 'Un code protège la régie.' : 'Aucun code : tout le monde a les droits de la régie.'}>
            <span className="row-end">
              <input className="field" type="password" placeholder={hasPin ? 'Nouveau code' : 'Code'} value={pin} maxLength={64}
                autoComplete="new-password" onChange={(e) => setPin(e.target.value)} aria-label={hasPin ? 'Nouveau code régie' : 'Code régie'} />
              <button type="submit" className="btn" disabled={!code}>Enregistrer</button>
            </span>
          </SettingRow>
          {hasPin && (
            <SettingRow label="Retirer le code" hint="Tout le monde aura de nouveau les droits de la régie.">
              <button type="button" className="btn" onClick={remove}>Retirer le code…</button>
            </SettingRow>
          )}
        </form>
        {confirm.sheet}
        <p className="note">
          Chacun gère tout seul ce qui le concerne : son micro, son casque, le volume de chacun, ses groupes.
          Le code régie donne en plus la main sur tout le monde : déplacer, attribuer les micros et les écoutes, et les options.
        </p>
      </section>
      <section className="section">
        <div className="section-title">Stream Deck (Companion)</div>
        <CompanionSection hasPin={hasPin} />
      </section>
    </>
  );
}

/** How to drive WingSpeak from a Stream Deck: the WingSpeak module for Bitfocus Companion. */
function CompanionSection({ hasPin }: { hasPin: boolean }) {
  const urls = useSnap((s) => s.urls);
  const port = useSnap((s) => s.port);
  const host = urls[0] ? new URL(urls[0]).hostname : '127.0.0.1';
  return (
    <>
      <div className="group">
        <SettingRow label="1. Module WingSpeak" hint="Companion → Modules → Import module package">
          <a className="btn" href={COMPANION_MODULE_PATH} download>
            <Icon name="download" size={14} /> Télécharger
          </a>
        </SettingRow>
        <SettingRow label="2. Connexion « WingSpeak »" hint="Companion → Connections → ajouter WingSpeak" />
        <CopyRow label="Adresse IP" text={host} />
        {port !== null && <CopyRow label="Port" text={String(port)} />}
        {hasPin && <SettingRow label="Code régie"><span className="secondary">celui de l’onglet Accès</span></SettingRow>}
      </div>
      <p className="note">
        Ensuite, Presets → WingSpeak : micros, sourdines, parler à tous et groupes, couleurs déjà réglées.
      </p>
    </>
  );
}

function CopyRow({ label, text }: { label: string; text: string }) {
  return (
    <SettingRow label={label}>
      <code className="cmd">{text}</code>
      <button type="button" className="iconbtn" aria-label={`Copier : ${label}`} title="Copier" onClick={() => copyText(text, `${label} copié${label === 'Adresse IP' ? 'e' : ''}`)}>
        <Icon name="copy" size={15} />
      </button>
    </SettingRow>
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

/** Asking for the régie code (from Options, or « Je suis à la régie » on arriving). */
export function Unlock({ onClose, onUnlocked = onClose }: { onClose: () => void; onUnlocked?: () => void }) {
  const hasPin = useSnap((s) => s.state?.settings.hasPin ?? false);
  const [pin, setPin] = useState('');
  const submit = () => {
    const id = getIdentity();
    setIdentity({ name: id?.name ?? 'Régie', personId: id?.personId ?? null, pin: pin.trim(), participant: false });
    onUnlocked();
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
          <SettingRow label="Code régie">
            <input className="field narrow" type="password" autoFocus value={pin} maxLength={64} autoComplete="current-password"
              onChange={(e) => setPin(e.target.value)} aria-label="Code régie" />
          </SettingRow>
        </form>
      )}
      <p className="message">
        La régie crée les groupes, attribue les micros et les écoutes, et déplace tout le monde.
        {!hasPin && ' Aucun code n’est demandé : la régie n’est pas protégée.'}
      </p>
    </Sheet>
  );
}
