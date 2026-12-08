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
  port: number;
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
  port: 8080,
};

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
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<Persisted>;
      return {
        ...empty,
        ...raw,
        version: 1,
        settings: { ...DEFAULT_SETTINGS, ...(raw.settings ?? {}) },
      };
    } catch {
      return empty;
    }
  }

  save() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), 300);
  }

  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  get path() {
    return this.file;
  }
}
