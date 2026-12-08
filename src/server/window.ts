// The launcher window: a native window (WebView2, the engine of Edge already in Windows) showing
// the launcher page of the local server. It runs in its own process (`WingSpeak.exe --window <url>`)
// because webview.run() holds its thread until the window closes; the server watches it exit.
//
// It behaves like FluxOMT's window: an icon in the notification area (click: show, right click:
// menu), minimising hides it there, the close box asks first (Annuler / Réduire / Quitter).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Pointer } from 'bun:ffi';
import { SizeHint, Webview } from './webview/index.ts';
import { lib } from './webview/ffi.ts';
import iconFile from '../../assets/app.ico' with { type: 'file' };
import {
  SC_MAXIMIZE, SC_MINIMIZE, TrayIcon, WM_CLOSE, WM_SYSCOMMAND, WM_TRAY,
  centerWindow, lockWindowSize, popupMenu, registerMessage, setIcon, showWindow, styleWindow, subclassWindow, systemIsDark,
} from './win32.ts';

export const WINDOW_TITLE = 'WingSpeak';

export interface WindowOptions {
  hidden: boolean;       // started with Windows, "démarrer réduit"
  trayMinimize: boolean; // minimising hides the window in the notification area
}

const appDir = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'WingSpeak');
const prefsFile = path.join(appDir, 'window.json');

function readPrefs(): { trayHintShown?: boolean } {
  try {
    return JSON.parse(fs.readFileSync(prefsFile, 'utf8'));
  } catch {
    return {};
  }
}

function writePrefs(p: { trayHintShown?: boolean }) {
  try {
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(prefsFile, JSON.stringify(p));
  } catch {
    /* not important */
  }
}

function openBrowser(url: string) {
  Bun.spawn(['cmd', '/c', 'start', '', url], { stdout: 'ignore', stderr: 'ignore' });
}

export async function runWindow(url: string, opts: WindowOptions): Promise<never> {
  const dark = systemIsDark();
  // No white flash while the page loads, and WebView2's profile out of the install folder.
  process.env.WEBVIEW2_DEFAULT_BACKGROUND_COLOR = dark ? 'FF1E1E1E' : 'FFECECEC';
  process.env.WEBVIEW2_USER_DATA_FOLDER = path.join(appDir, 'WebView2');

  const icon = path.join(os.tmpdir(), 'wingspeak-app.ico');
  try {
    fs.writeFileSync(icon, new Uint8Array(await Bun.file(iconFile).arrayBuffer()));
  } catch {
    /* default icon */
  }

  // Fixed size (no resizing, no maximise), like a preferences window: the Général pane fits exactly.
  const view = new Webview(false, { width: 480, height: 600, hint: SizeHint.FIXED });
  view.title = WINDOW_TITLE;
  const hwnd = view.unsafeWindowHandle as Pointer;
  styleWindow(hwnd, dark);
  lockWindowSize(hwnd);
  setIcon(hwnd, icon);
  centerWindow(hwnd);
  if (opts.hidden) showWindow(hwnd, false);

  const interfaceUrl = (() => {
    const u = new URL(url);
    return `${u.protocol}//localhost:${u.port}`;
  })();
  let ready = false; // the page answers: it can show the "quit?" question
  let trayMinimize = opts.trayMinimize;
  const tray = new TrayIcon(hwnd, icon, 'WingSpeak');
  tray.add();
  const taskbarCreated = registerMessage('TaskbarCreated');

  const quit = () => {
    tray.remove();
    lib.symbols.webview_terminate(view.unsafeHandle);
  };
  const hide = () => {
    showWindow(hwnd, false);
    const prefs = readPrefs();
    if (!prefs.trayHintShown) {
      writePrefs({ ...prefs, trayHintShown: true });
      tray.balloon('WingSpeak continue de tourner', 'La fenêtre est réduite dans la zone de notification. Cliquez sur l’icône pour la rouvrir.');
    }
  };

  // Kept referenced until the process ends: Windows calls it for every message of the window.
  const proc = subclassWindow(hwnd, (msg, wp, lp) => {
    if (msg === WM_CLOSE) {
      if (!ready) quit(); // the page never loaded: nothing to ask with
      else view.eval('window.__wingspeakClose && window.__wingspeakClose()');
      return 0n;
    }
    if (msg === WM_SYSCOMMAND && (Number(wp) & 0xfff0) === SC_MAXIMIZE) return 0n; // fixed size
    if (msg === WM_SYSCOMMAND && (Number(wp) & 0xfff0) === SC_MINIMIZE && trayMinimize) {
      hide();
      return 0n;
    }
    if (msg === WM_TRAY) {
      const event = Number(lp & 0xffffn);
      if (event === 0x400 || event === 0x401) showWindow(hwnd, true); // NIN_SELECT, NIN_KEYSELECT
      else if (event === 0x7b) { // WM_CONTEXTMENU
        const cmd = popupMenu(hwnd, [
          { id: 1, text: 'Ouvrir WingSpeak', default: true },
          { id: 2, text: 'Ouvrir l’interface' },
          null,
          { id: 3, text: 'Quitter' },
        ]);
        if (cmd === 1) showWindow(hwnd, true);
        else if (cmd === 2) openBrowser(interfaceUrl);
        else if (cmd === 3) quit();
      }
      return 0n;
    }
    if (msg === taskbarCreated) tray.add(); // Explorer restarted
    return null;
  });

  view.bind('wingspeakWindow', (action: string, value?: unknown) => {
    switch (action) {
      case 'ready': ready = true; break;
      case 'hide': hide(); break;
      case 'quit': quit(); break;
      case 'trayMinimize': trayMinimize = !!value; break;
    }
    return true;
  });

  view.navigate(url);
  view.run(); // returns when the window is gone
  tray.remove();
  void proc;
  process.exit(0);
}
