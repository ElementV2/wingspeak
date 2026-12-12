import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { UpdateInfo } from '../shared/types.ts';
import { errorText } from '../shared/text.ts';

// Same scheme as FluxOMT: releases of this repository only, the installer is the asset named
// WingSpeak-Setup-x.y.z.exe, checked against the size and SHA-256 GitHub publishes, then run with
//   /SILENT /NORESTART /RELAUNCH=WingSpeak.exe
// which closes WingSpeak, replaces its files and starts it again.

const REPO = 'ElementV2/wingspeak';
const LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;
const DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;
const EXE = 'WingSpeak.exe';
/** No byte received for this long: the download is given up. */
const STALL_MS = 30_000;

interface Asset {
  url: string;
  size: number;
  sha256: string | null;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let k = 0; k < Math.max(pa.length, pb.length, 3); k++) {
    const d = (pa[k] ?? 0) - (pb[k] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** GitHub release notes are Markdown: keep the text, drop the syntax. */
export function plainNotes(md: string): string {
  return md
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.replace(/^#{1,6}\s*/, '').replace(/^\s*[-*]\s+/, '• ').replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Starts the downloaded installer. A file just written is often locked a moment by the antivirus
 * scanning it (EBUSY, EPERM, EACCES): tried again for a while rather than failing the update.
 */
export async function launchInstaller(file: string, args: string[], tries = 30, waitMs = 500): Promise<void> {
  for (let k = 1; ; k++) {
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(file, args, { detached: true, stdio: 'ignore' });
        child.once('error', reject);
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      });
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (k >= tries || !['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY'].includes(code)) throw e;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

function updateFolder() {
  return path.join(os.tmpdir(), 'WingSpeak-Update');
}

export class Updater {
  info: UpdateInfo;
  private asset: Asset | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private firstCheck: ReturnType<typeof setTimeout> | null = null;

  constructor(
    current: string,
    skipped: string | null,
    private onChange: (info: UpdateInfo) => void,
    private onInstalling: () => void,
  ) {
    this.info = {
      current, stage: 'idle', latest: null, notes: '', page: null, progress: 0, error: null,
      canInstall: Updater.installed(), skipped, checkedAt: null,
    };
    // Installers of past updates are not needed any more. Right after an update the installer may
    // still hold its file: never a reason not to start.
    try {
      fs.rmSync(updateFolder(), { recursive: true, force: true });
    } catch {
      /* removed next time */
    }
  }

  /** Running the installed WingSpeak.exe (not bun, not a copy without its uninstaller). */
  static installed(): boolean {
    const exe = process.execPath;
    if (path.basename(exe).toLowerCase() !== EXE.toLowerCase()) return false;
    return fs.existsSync(path.join(path.dirname(exe), 'unins000.exe'));
  }

  private set(patch: Partial<UpdateInfo>) {
    this.info = { ...this.info, ...patch };
    this.onChange(this.info);
  }

  setAutomatic(on: boolean) {
    if (this.timer) clearInterval(this.timer);
    if (this.firstCheck) clearTimeout(this.firstCheck);
    this.timer = this.firstCheck = null;
    if (!on) return;
    this.firstCheck = setTimeout(() => this.check(true), 4000);
    this.timer = setInterval(() => this.check(true), 12 * 3600 * 1000);
  }

  skip(version: string | null) {
    this.set({ skipped: version });
  }

  async check(quiet = false): Promise<void> {
    if (this.info.stage === 'checking' || this.info.stage === 'downloading' || this.info.stage === 'installing') return;
    this.set({ stage: 'checking', error: null });
    try {
      const res = await fetch(LATEST, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': `WingSpeak/${this.info.current}` },
        signal: AbortSignal.timeout(15000),
      });
      if (res.status === 404) {
        this.set({ stage: 'uptodate', checkedAt: Date.now(), latest: null });
        return;
      }
      if (!res.ok) throw new Error(`GitHub a répondu ${res.status}`);
      const json = (await res.json()) as {
        tag_name?: string; body?: string; html_url?: string;
        assets?: { name: string; browser_download_url: string; size: number; digest?: string | null }[];
      };
      const latest = (json.tag_name ?? '').replace(/^v/i, '');
      if (!latest) throw new Error('Version publiée illisible');
      const a = json.assets?.find((x) =>
        /^WingSpeak-Setup-.*\.exe$/i.test(x.name) && x.browser_download_url.startsWith(DOWNLOAD_PREFIX));
      this.asset = a ? { url: a.browser_download_url, size: a.size, sha256: a.digest?.startsWith('sha256:') ? a.digest.slice(7).toLowerCase() : null } : null;
      const page = json.html_url?.startsWith('https://github.com/') ? json.html_url : RELEASES_PAGE;
      const newer = compareVersions(latest, this.info.current) > 0;
      this.set({
        stage: newer ? 'available' : 'uptodate',
        latest,
        notes: plainNotes(json.body ?? ''),
        page,
        checkedAt: Date.now(),
        // Only an installer whose fingerprint GitHub published is ever run (else: « Voir la version »).
        canInstall: Updater.installed() && !!this.asset?.sha256,
      });
    } catch (e) {
      const msg = errorText(e);
      // An automatic check without Internet (a show network often has none) is not worth an error.
      this.set({ stage: quiet ? 'idle' : 'error', error: `Recherche impossible : ${msg}`, checkedAt: quiet ? this.info.checkedAt : Date.now() });
    }
  }

  async install(): Promise<void> {
    if (this.info.stage !== 'available' || !this.asset || !this.info.latest) return;
    if (!this.info.canInstall) {
      this.set({ stage: 'error', error: 'Cette copie de WingSpeak ne peut pas se mettre à jour seule' });
      return;
    }
    const asset = this.asset;
    const version = this.info.latest;
    this.set({ stage: 'downloading', progress: 0, error: null });
    // A download that stops moving for this long is given up (the user can try again).
    const stalled = new AbortController();
    let idle = setTimeout(() => stalled.abort(), STALL_MS);
    const folder = updateFolder();
    const file = path.join(folder, `WingSpeak-Setup-${version}.exe`);
    try {
      const res = await fetch(asset.url, { headers: { 'User-Agent': `WingSpeak/${this.info.current}` }, redirect: 'follow', signal: stalled.signal });
      if (!res.ok || !res.body) throw new Error(`téléchargement refusé (${res.status})`);
      const total = asset.size || Number(res.headers.get('content-length')) || 0;
      const hasher = new Bun.CryptoHasher('sha256');
      fs.mkdirSync(folder, { recursive: true });
      // Written as it arrives (the installer never sits in memory), with Node's stream: Bun's own
      // file writer leaves the file unrunnable for a moment after it closes (EBUSY on Windows).
      const out = fs.createWriteStream(file);
      // A disk full or a locked file: an error of the download, never one that stops the server.
      let failed: Error | null = null;
      out.on('error', (e) => { failed = e; });
      /** Room again in the stream, or the reason there will be none (an error, the stall timer). */
      const drained = () => new Promise<void>((resolve, reject) => {
        const finish = (e?: Error) => {
          out.off('drain', ok);
          out.off('error', finish);
          stalled.signal.removeEventListener('abort', aborted);
          if (e) reject(e);
          else resolve();
        };
        const ok = () => finish();
        const aborted = () => finish(new Error('le téléchargement ne progresse plus'));
        out.once('drain', ok);
        out.once('error', finish);
        stalled.signal.addEventListener('abort', aborted, { once: true });
      });
      let done = 0;
      let lastReport = 0;
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          clearTimeout(idle);
          idle = setTimeout(() => stalled.abort(), STALL_MS);
          if (failed) throw failed;
          if (!out.write(chunk)) await drained();
          hasher.update(chunk);
          done += chunk.length;
          if (total && Date.now() - lastReport > 200) {
            lastReport = Date.now();
            this.set({ progress: Math.min(1, done / total) });
          }
        }
      } finally {
        // 'close' comes after the last write or after an error: never waited for in vain.
        await new Promise<void>((resolve) => {
          if (out.closed) return resolve();
          out.once('close', () => resolve());
          out.end();
        });
      }
      if (failed) throw failed;
      if (asset.size && done !== asset.size) throw new Error('le fichier reçu est incomplet');
      if (asset.sha256 && hasher.digest('hex') !== asset.sha256) throw new Error('le fichier reçu ne correspond pas à celui qui a été publié');
      this.set({ stage: 'installing', progress: 1 });
      await launchInstaller(file, ['/SILENT', '/NORESTART', `/RELAUNCH=${EXE}`]);
      this.onInstalling();
    } catch (e) {
      const why = stalled.signal.aborted ? 'le téléchargement ne progresse plus' : errorText(e);
      // Still available: the error is shown next to the button, which tries again.
      this.set({ stage: 'available', progress: 0, error: `La mise à jour a échoué : ${why}` });
      try {
        fs.rmSync(file, { force: true });
      } catch {
        /* held by the antivirus: overwritten by the next try */
      }
    } finally {
      clearTimeout(idle);
    }
  }
}
