import { useEffect, useState } from 'react';
import { APP_VERSION, copyAddress, send, updateSettings, useSnap } from './api.ts';
import { AccessTab, ConsoleTab, LogTab, PresetsTab, RoutingTab } from './Settings.tsx';
import { UpdateBanner, UpdatePanel } from './Update.tsx';
import { Connecting, Icon, Notices, Select, ServerLost, Sheet, Toasts, Toggle, consoleModel, consoleStatus, useLasting, type IconName } from './ui.tsx';

// Functions the native window exposes to this page (window.ts). Absent in a normal browser.
declare global {
  interface Window {
    wingspeakWindow?: (action: 'ready' | 'hide' | 'quit' | 'trayMinimize', value?: unknown) => Promise<unknown>;
    __wingspeakClose?: () => void;
  }
}
const native = (action: 'ready' | 'hide' | 'quit' | 'trayMinimize', value?: unknown) => {
  void window.wingspeakWindow?.(action, value);
};

// The window WingSpeak.exe opens: a macOS-style preferences window for the person running the
// régie PC. It is always régie (the server trusts its token), without a code.

type Pane = 'home' | 'console' | 'routing' | 'presets' | 'access' | 'app' | 'log';

const PANES: [Pane, IconName, string][] = [
  ['home', 'house', 'Général'],
  ['console', 'sliders', 'Console'],
  ['routing', 'ear', 'Écoutes'],
  ['presets', 'bookmark', 'Configs'],
  ['access', 'lock', 'Accès'],
  ['app', 'gear', 'Application'],
  ['log', 'list', 'Journal'],
];

export function Launcher() {
  const [pane, setPane] = useState<Pane>('home');
  const [confirmQuit, setConfirmQuit] = useState(false);
  const state = useSnap((s) => s.state);
  const trayMinimize = state?.settings.trayMinimize;

  // The window's close box asks this page; the page answers through the native functions.
  useEffect(() => {
    window.__wingspeakClose = () => setConfirmQuit(true);
    native('ready');
    return () => {
      window.__wingspeakClose = undefined;
    };
  }, []);
  useEffect(() => {
    if (trayMinimize !== undefined) native('trayMinimize', trayMinimize);
  }, [trayMinimize]);
  const con = useSnap((s) => s.console);
  const connected = useSnap((s) => s.connected);
  const serverLost = useLasting(!connected);
  const update = useSnap((s) => s.update);

  if (!state || !con) return <Connecting size={56} text={connected ? 'Chargement…' : 'Démarrage de WingSpeak…'} />;
  const updateDot = update?.stage === 'available' && update.latest !== update.skipped;
  return (
    <div className="launcher">
      {/* Over the page, like the app's: they never move the panes. The update notice is not needed
          in Application, which shows the update itself. */}
      <Notices>
        {serverLost && <ServerLost text="Serveur arrêté ou en redémarrage…" />}
        {pane !== 'app' && <UpdateBanner />}
      </Notices>
      <nav className="prefs-toolbar" aria-label="Rubriques">
        {PANES.map(([id, icon, label]) => (
          <button key={id} type="button" className={pane === id ? 'on' : ''} aria-current={pane === id ? 'page' : undefined} onClick={() => setPane(id)}>
            <span className="ico">
              <Icon name={icon} size={20} stroke={1.7} />
              {id === 'app' && updateDot && <span className="badge" role="img" aria-label="Mise à jour disponible" />}
            </span>
            {label}
          </button>
        ))}
      </nav>
      <main className="prefs-body">
        {pane === 'home' && <Home onPane={setPane} />}
        {pane === 'console' && <ConsoleTab settings={state.settings} />}
        {pane === 'routing' && <RoutingTab settings={state.settings} />}
        {pane === 'presets' && <PresetsTab />}
        {pane === 'access' && <AccessTab hasPin={state.settings.hasPin} />}
        {pane === 'app' && (
          <>
            <section className="section">
              <div className="section-title">Version et mises à jour</div>
              <UpdatePanel settings={state.settings} />
            </section>
            <section className="section">
              <div className="section-title">Démarrage et fenêtre</div>
              <AppOptions />
            </section>
          </>
        )}
        {pane === 'log' && <LogTab />}
      </main>
      {confirmQuit && <QuitSheet onClose={() => setConfirmQuit(false)} />}
      <Toasts />
    </div>
  );
}

/** FluxOMT's "quit?" alert: cancelling, hiding in the notification area, or quitting. */
function QuitSheet({ onClose }: { onClose: () => void }) {
  const people = useSnap((s) => s.presence.filter((c) => !c.launcher).length);
  return (
    <Sheet
      title="Quitter WingSpeak ?"
      narrow
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Annuler</button>
          <span className="spacer" />
          <button type="button" className="btn" onClick={() => { onClose(); native('hide'); }}>Réduire</button>
          <button type="button" className="btn danger" autoFocus onClick={() => native('quit')}>Quitter</button>
        </>
      }
    >
      <p className="message">
        {people
          ? `${people} personne${people > 1 ? 's' : ''} connectée${people > 1 ? 's' : ''} perdr${people > 1 ? 'ont' : 'a'} l’interface.`
          : 'Plus personne ne pourra changer les groupes.'}{' '}
        La console garde ses réglages : les écoutes restent comme elles sont.
      </p>
      <p className="message">Réduire garde WingSpeak en marche dans la zone de notification.</p>
    </Sheet>
  );
}

function AppOptions() {
  const s = useSnap((x) => x.state!.settings);
  return (
    <div className="group">
      <div className="row">
        <span className="grow">Lancer WingSpeak au démarrage de Windows</span>
        <Toggle label="Lancer WingSpeak au démarrage de Windows" on={s.autostart} onChange={(autostart) => updateSettings({ autostart })} />
      </div>
      <div className={`row indent${s.autostart ? '' : ' off'}`}>
        <span className="grow">Démarrer réduit dans la zone de notification</span>
        <Toggle label="Démarrer réduit dans la zone de notification" on={s.startMinimized} disabled={!s.autostart}
          onChange={(startMinimized) => updateSettings({ startMinimized })} />
      </div>
      <div className="row">
        <span className="grow">Réduire la fenêtre dans la zone de notification</span>
        <Toggle label="Réduire la fenêtre dans la zone de notification" on={s.trayMinimize} onChange={(trayMinimize) => updateSettings({ trayMinimize })} />
      </div>
    </div>
  );
}

/**
 * The port of the interface and its live connection (vMix keeps 8080, Companion 8000…). Applying
 * moves the server there, and this window with it; participants open the new address.
 */
function PortRow() {
  const port = useSnap((s) => s.port);
  const [text, setText] = useState<string | null>(null);
  const value = text ?? String(port ?? '');
  const n = Number(value);
  const valid = /^\d+$/.test(value) && n >= 1024 && n <= 65535;
  const apply = () => {
    if (valid && n !== port) updateSettings({ port: n });
    setText(null);
  };
  return (
    <div className="row">
      <span className="ico"><Icon name="plug" size={15} /></span>
      <span className="grow">Port</span>
      <span className="row-end">
        <input className={`field tnum${valid ? '' : ' invalid'}`} inputMode="numeric" maxLength={5} aria-label="Port"
          aria-invalid={!valid} value={value} onChange={(e) => setText(e.target.value.replace(/\D/g, ''))}
          onKeyDown={(e) => e.key === 'Enter' && apply()} />
        <button type="button" className="btn small" disabled={!valid || n === port} onClick={apply}>Appliquer</button>
      </span>
    </div>
  );
}

function Home({ onPane }: { onPane: (p: Pane) => void }) {
  const state = useSnap((s) => s.state)!;
  const con = useSnap((s) => s.console)!;
  const presence = useSnap((s) => s.presence);
  const urls = useSnap((s) => s.urls);
  const interfaces = useSnap((s) => s.interfaces);
  const port = useSnap((s) => s.port);
  const portTaken = useSnap((s) => s.portTaken);
  const url = urls[0] ?? '';
  const nicMissing = !!state.settings.nic && !interfaces.some((n) => n.name === state.settings.nic);
  const nicValue = state.settings.nic;
  const info = con.info;
  const people = Object.keys(state.persons).length;
  const others = presence.filter((c) => !c.launcher);
  const status = consoleStatus(info);

  return (
    <>
      <div className="hero">
        <img src="/icon.svg" alt="" />
        <div className="stack">
          <span className="title">WingSpeak</span>
          <span className="secondary">Version {APP_VERSION} · serveur en marche</span>
        </div>
      </div>

      <div className="group">
        <button type="button" className="row link" onClick={() => onPane('console')}>
          <span className="ico"><Icon name="sliders" size={15} /></span>
          <span className="grow">Console</span>
          <span className={`dot ${status.dot}`} />
          <span className="secondary trail">{consoleModel(info)}{info.kind !== 'sim' && info.ip ? ` · ${info.ip}` : ''} · {status.text}</span>
          <Icon name="chevron" size={13} style={{ color: 'var(--tertiary)', flex: 'none' }} />
        </button>
        <div className="row">
          <span className="ico"><Icon name="person" size={15} /></span>
          <span className="grow">Personnes et groupes</span>
          <span className="secondary tnum trail">{people} personne{people > 1 ? 's' : ''} · {state.rooms.length} groupe{state.rooms.length > 1 ? 's' : ''}</span>
          <span className="chev-spacer" />
        </div>
        <div className="row">
          <span className="ico"><Icon name="globe" size={15} /></span>
          <span className="grow">Connectés</span>
          <span className="secondary trail">{others.length ? others.map((c) => c.name).join(', ') : 'Personne pour l’instant'}</span>
          <span className="chev-spacer" />
        </div>
        <button type="button" className="row link" onClick={() => onPane('access')}>
          <span className="ico"><Icon name="lock" size={15} /></span>
          <span className="grow">Code régie</span>
          <span className="secondary trail">{state.settings.hasPin ? 'Activé' : 'Aucun'}</span>
          <Icon name="chevron" size={13} style={{ color: 'var(--tertiary)', flex: 'none' }} />
        </button>
      </div>

      <section className="section">
        <div className="section-title">Réseau</div>
        <div className="group">
          <div className="row">
            <span className="ico"><Icon name="globe" size={15} /></span>
            <span className="grow">Carte réseau</span>
            <Select className="boxed wide" value={nicValue} label="Carte réseau" onChange={(nic) => updateSettings({ nic })}
              options={[
                { value: '', label: 'Automatique', detail: 'toutes' },
                ...interfaces.map((n) => ({ value: n.name, label: n.name, detail: n.address })),
                ...(nicMissing ? [{ value: state.settings.nic, label: state.settings.nic, detail: 'déconnectée' }] : []),
              ]} />
          </div>
          <PortRow />
          <div className="row">
            <span className="ico"><Icon name="link" size={15} /></span>
            <span className="grow">Adresse à partager</span>
            <span className="row-end">
              <span className="row-end-text secondary tnum selectable">{url ? url.replace('http://', '') : 'Aucun réseau'}</span>
              <button type="button" className="btn small" onClick={() => copyAddress(url)} disabled={!url}><Icon name="copy" size={12} /> Copier</button>
            </span>
          </div>
        </div>
        <p className="note">
          {portTaken !== null && <>Le port {portTaken} est utilisé par une autre application : WingSpeak a pris le {port}. </>}
          {state.settings.nic
            ? 'La console est jointe et cherchée par cette carte ; c’est son adresse que les participants ouvrent.'
            : 'Choisissez la carte du réseau (ou du VLAN) de la console et des participants.'}
        </p>
      </section>

      <section className="section">
        <button type="button" className="btn primary large" onClick={() => send({ t: 'open.browser' })}>
          Ouvrir l’interface
        </button>
        <p className="caption">Les groupes se gèrent dans l’interface, ouverte dans votre navigateur.</p>
      </section>

    </>
  );
}
