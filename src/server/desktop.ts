import os from 'node:os';
import path from 'node:path';

/** The launcher window's title: how a second WingSpeak.exe finds the first one's window. */
export const WINDOW_TITLE = 'WingSpeak';

/** The launcher window's fixed size (its page is laid out for it: check every pane when changing it). */
export const LAUNCHER_SIZE = { width: 480, height: 680 };

/** This machine's own files (WebView2 profile, its DLL, window preferences), apart from the app's data. */
export const localDir = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'WingSpeak');

/** Opens a page in the user's default browser (the full interface, from the launcher or the tray). */
export function openBrowser(url: string) {
  const cmd = process.platform === 'win32' ? ['cmd', '/c', 'start', '', url] : [process.platform === 'darwin' ? 'open' : 'xdg-open', url];
  Bun.spawn(cmd, { stdout: 'ignore', stderr: 'ignore' });
}
