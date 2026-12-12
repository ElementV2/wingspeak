import fs from 'node:fs';
import path from 'node:path';
import type { Person, Room, Settings } from '../shared/types.ts';

export interface Snapshot {
  rooms: Room[];
  lobby: string[];
  persons: Record<string, Person>;
}

export interface StoredSettings extends Omit<Settings, 'hasPin'> {
  pin: string;
}

export interface StoredPreset extends Snapshot {
  id: string;
  name: string;
  savedAt: number;
}

export interface Persisted extends Snapshot {
  version: 1;
  settings: StoredSettings;
  presets: StoredPreset[];
  skippedVersion?: string | null;
  /**
   * The names of deleted people, by their old id: a Stream Deck button still aimed at that id reaches
   * whoever is created again under that name (the most recent ones only).
   */
  formerNames?: Record<string, string>;
}

export const DEFAULT_SETTINGS: StoredSettings = {
  consoleKind: 'sim',
  simModel: 'wing',
  ip: '',
  hearSelfDefault: true,
  defaultMicDb: 0,
  enforce: true,
  wingSubscribe: false,
  autoUpdate: true,
  autostart: false,
  startMinimized: true,
  trayMinimize: true,
  nic: '',
  pin: '',
  // Not 8080 (vMix), 8000 (Companion) or 8088: a port the usual show tools leave free.
  port: 7300,
};

const ENUMS: Partial<Record<keyof StoredSettings, readonly unknown[]>> = {
  consoleKind: ['wing', 'x32', 'xair', 'sim'],
  simModel: ['wing', 'x32', 'xair'],
};

/**
 * Settings from outside (the data file, a client's patch) as the app can trust them: only known
 * keys, each with the type of its default, enums in range, numbers within bounds. Anything else is dropped.
 */
export function cleanSettings(patch: unknown): Partial<StoredSettings> {
  const out: Record<string, unknown> = {};
  if (!patch || typeof patch !== 'object') return out;
  for (const [k, v] of Object.entries(patch)) {
    const key = k as keyof StoredSettings;
    if (!(key in DEFAULT_SETTINGS) || typeof v !== typeof DEFAULT_SETTINGS[key]) continue;
    if (ENUMS[key] && !ENUMS[key]!.includes(v)) continue;
    if (typeof v === 'number' && !Number.isFinite(v)) continue;
    if (key === 'port' && !(Number.isInteger(v) && (v as number) >= 1024 && (v as number) <= 65535)) continue;
    if (key === 'defaultMicDb') out[key] = Math.max(-144, Math.min(10, v as number));
    else out[key] = typeof v === 'string' ? v.slice(0, 200) : v;
  }
  return out as Partial<StoredSettings>;
}

export function dataDir(dev: boolean): string {
  if (process.env.WINGSPEAK_DATA) return process.env.WINGSPEAK_DATA;
  if (dev) return path.resolve('data');
  const base = process.env.APPDATA || process.env.HOME || '.';
  return path.join(base, 'WingSpeak');
}

/** The whole app state in one JSON file, written atomically a moment after each change. */
export class Store {
  data: Persisted;
  private file: string;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'wingspeak.json');
    this.data = this.load();
  }

  private load(): Persisted {
    const empty: Persisted = { version: 1, rooms: [], lobby: [], persons: {}, settings: { ...DEFAULT_SETTINGS }, presets: [] };
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch {
      return empty; // first start
    }
    try {
      const raw = JSON.parse(text) as Partial<Persisted>;
      return {
        ...empty,
        ...raw,
        version: 1,
        settings: { ...DEFAULT_SETTINGS, ...cleanSettings(raw.settings) },
      };
    } catch {
      // Unreadable: kept aside rather than overwritten by the next save, so nothing is lost for good.
      try {
        fs.renameSync(this.file, `${this.file}.illisible-${Date.now()}`);
      } catch {
        /* left as is */
      }
      return empty;
    }
  }

  save() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), 300);
  }

  /** Written atomically. A failure (antivirus holding the file…) never stops the show: it is tried again. */
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const tmp = this.file + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('Enregistrement impossible, nouvel essai dans 2 s :', e);
      this.timer = setTimeout(() => this.flush(), 2000);
    }
  }

  get path() {
    return this.file;
  }
}
