import { useEffect, useState } from 'react';
import type { Settings as S } from '../../shared/types.ts';
import { APP_VERSION, send, toast, useSnap } from './api.ts';
import { Toasts } from './App.tsx';
import { AccessTab, ConsoleTab, LogTab, PresetsTab, RoutingTab } from './Settings.tsx';
import { UpdateBanner, UpdatePanel } from './Update.tsx';
import { Icon, Sheet, Toggle, type IconName } from './ui.tsx';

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
  const update = useSnap((s) => s.update);
  const set = (patch: Partial<Omit<S, 'hasPin'>> & { pin?: string }) => send({ t: 'settings.update', patch });

  if (!state || !con) {
    return (
      <div className="connecting">
        <img src="/icon.svg" width={56} height={56} alt="" />
        <div>{connected ? 'Chargement…' : 'Démarrage de WingSpeak…'}</div>
      </div>
    );
  }
  const updateDot = update?.stage === 'available' && update.latest !== update.skipped;
  return (
    <div className="launcher">
      <nav className="prefs-toolbar" aria-label="Rubriques">
        {PANES.map(([id, icon, label]) => (
          <button key={id} type="button" className={pane === id ? 'on' : ''} aria-current={pane === id ? 'page' : undefined} onClick={() => setPane(id)}>
            <span className="ico">
              <Icon name={icon} size={20} stroke={1.7} />
              {id === 'app' && updateDot && <span className="badge" aria-label="Mise à jour disponible" />}
            </span>
            {label}
          </button>
        ))}
      </nav>
      <main className="prefs-body">
        {!connected && <div className="banner red" role="alert"><span className="dot red pulse" /> Serveur arrêté ou en redémarrage…</div>}
        {pane === 'home' && <Home onPane={setPane} />}
        {pane === 'console' && <ConsoleTab settings={state.settings} set={set} />}
        {pane === 'routing' && <RoutingTab settings={state.settings} set={set} />}
        {pane === 'presets' && <PresetsTab />}
        {pane === 'access' && <AccessTab hasPin={state.settings.hasPin} set={set} />}
        {pane === 'app' && (
          <>
            <section className="section">
              <div className="section-title">Version et mises à jour</div>
              <UpdatePanel settings={state.settings} set={set} />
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
  const people = useSnap((s) => s.presence.filter((c) => c.name !== 'Lanceur').length);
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
      <p className="message tertiary">Réduire garde WingSpeak en marche dans la zone de notification.</p>
    </Sheet>
  );
}

function AppOptions() {
  const s = useSnap((x) => x.state!.settings);
  const set = (patch: Partial<S>) => send({ t: 'settings.update', patch });
  return (
    <div className="group">
      <div className="row">
        <span className="grow">Lancer WingSpeak au démarrage de Windows</span>
        <Toggle label="Lancer WingSpeak au démarrage de Windows" on={s.autostart} onChange={(autostart) => set({ autostart })} />
      </div>
      <div className={`row indent${s.autostart ? '' : ' off'}`}>
        <span className="grow">Démarrer réduit dans la zone de notification</span>
        <Toggle label="Démarrer réduit dans la zone de notification" on={s.startMinimized} disabled={!s.autostart}
          onChange={(startMinimized) => set({ startMinimized })} />
      </div>
      <div className="row">
        <span className="grow">Réduire la fenêtre dans la zone de notification</span>
        <Toggle label="Réduire la fenêtre dans la zone de notification" on={s.trayMinimize} onChange={(trayMinimize) => set({ trayMinimize })} />
      </div>
    </div>
  );
}

function Home({ onPane }: { onPane: (p: Pane) => void }) {
  const state = useSnap((s) => s.state)!;
  const con = useSnap((s) => s.console)!;
  const presence = useSnap((s) => s.presence);
  const urls = useSnap((s) => s.urls);
  const interfaces = useSnap((s) => s.interfaces);
  const url = urls[0] ?? '';
  const nicMissing = !!state.settings.nic && !interfaces.some((n) => n.name === state.settings.nic);
  const nicValue = state.settings.nic;
  const info = con.info;
  const people = Object.keys(state.persons).length;
  const others = presence.filter((c) => c.name !== 'Lanceur');
  const status = info.status === 'online'
    ? { dot: info.ready ? 'green' : 'yellow pulse', text: info.ready ? 'En ligne' : 'Lecture…' }
    : info.status === 'connecting' ? { dot: 'yellow pulse', text: 'Connexion…' }
      : info.status === 'lost' ? { dot: 'red pulse', text: 'Injoignable' } : { dot: 'gray', text: info.error ?? 'Non connectée' };
  const model = info.model || (info.kind === 'wing' ? 'WING' : info.kind === 'x32' ? 'X32 / M32' : 'Simulateur');
  const copy = () => navigator.clipboard?.writeText(url).then(() => toast('info', 'Adresse copiée'), () => toast('error', 'Copie impossible'));

  return (
    <>
      <UpdateBanner />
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
          <span className="secondary trail">{model}{info.kind !== 'sim' && info.ip ? ` · ${info.ip}` : ''} · {status.text}</span>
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
            <select className="select boxed nic" value={nicValue} aria-label="Carte réseau"
              onChange={(e) => send({ t: 'settings.update', patch: { nic: e.target.value } })}>
              <option value="">Automatique (toutes)</option>
              {interfaces.map((n) => <option key={n.name + n.address} value={n.name}>{`${n.name} · ${n.address}`}</option>)}
              {nicMissing && <option value={state.settings.nic}>{`${state.settings.nic} (déconnectée)`}</option>}
            </select>
          </div>
          <div className="row">
            <span className="ico"><Icon name="link" size={15} /></span>
            <span className="grow">Adresse à partager</span>
            <span className="secondary tnum trail selectable">{url ? url.replace('http://', '') : 'Aucun réseau'}</span>
            <button type="button" className="btn small" onClick={copy} disabled={!url}><Icon name="copy" size={12} /> Copier</button>
          </div>
        </div>
        <p className="note">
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
