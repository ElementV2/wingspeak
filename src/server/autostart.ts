// "Lancer WingSpeak au démarrage de Windows": the current user's Run key, like FluxOMT.
// The installer removes the value when WingSpeak is uninstalled.
import { spawnSync } from 'node:child_process';

const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const NAME = 'WingSpeak';

export function autostartEnabled(): boolean {
  if (process.platform !== 'win32') return false;
  const r = spawnSync('reg', ['query', KEY, '/v', NAME], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 && r.stdout.includes(NAME);
}

/** Only for the installed executable: a path to bun or to the sources would make no sense. */
export function setAutostart(on: boolean, exe: string): boolean {
  if (process.platform !== 'win32') return false;
  const args = on
    ? ['add', KEY, '/v', NAME, '/t', 'REG_SZ', '/d', `"${exe}" --startup`, '/f']
    : ['delete', KEY, '/v', NAME, '/f'];
  const r = spawnSync('reg', args, { encoding: 'utf8', windowsHide: true });
  return r.status === 0 || (!on && !autostartEnabled());
}
