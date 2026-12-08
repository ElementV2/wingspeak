// The launcher window: a native window (WebView2, the engine of Edge already in Windows) showing
// the launcher page of the local server. It runs in its own process (`WingSpeak.exe --window <url>`)
// because webview.run() holds its thread until the window closes; the server watches it exit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SizeHint, Webview } from './webview/index.ts';
import iconFile from '../../assets/app.ico' with { type: 'file' };
import type { Pointer } from 'bun:ffi';
import { centerWindow, setIcon, styleWindow, systemIsDark } from './win32.ts';

export const WINDOW_TITLE = 'WingSpeak';

export async function runWindow(url: string): Promise<never> {
  const dark = systemIsDark();
  // No white flash while the page loads, and WebView2's profile out of the install folder.
  process.env.WEBVIEW2_DEFAULT_BACKGROUND_COLOR = dark ? 'FF1E1E1E' : 'FFECECEC';
  process.env.WEBVIEW2_USER_DATA_FOLDER = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'WingSpeak', 'WebView2');

  const icon = path.join(os.tmpdir(), 'wingspeak-app.ico');
  try {
    fs.writeFileSync(icon, new Uint8Array(await Bun.file(iconFile).arrayBuffer()));
  } catch {
    /* default icon */
  }

  const view = new Webview(false, { width: 400, height: 560, hint: SizeHint.MIN });
  view.size = { width: 480, height: 800, hint: SizeHint.NONE };
  view.title = WINDOW_TITLE;
  const hwnd = view.unsafeWindowHandle as Pointer;
  if (hwnd) {
    styleWindow(hwnd, dark);
    setIcon(hwnd, icon);
    centerWindow(hwnd);
  }
  view.navigate(url);
  view.run(); // returns when the window is closed
  process.exit(0);
}
