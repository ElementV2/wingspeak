import fs from 'node:fs';
import path from 'node:path';
import type { Person, Room, Settings } from '../shared/types.ts';
import { isIPv4 } from '../shared/text.ts';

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
  wingNative: true,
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
    // The console answers from its address as typed: a name or a mistyped address would never connect.
    if (key === 'ip' && (v as string).trim() !== '' && !isIPv4(v as string)) continue;
    if (key === 'defaultMicDb') out[key] = Math.max(-144, Math.min(10, v as number));
    else out[key] = typeof v === 'string' ? v.slice(0, 200) : v;
  }
  return out as Partial<StoredSettings>;
}

function emptyData(): Persisted {
  return { version: 1, rooms: [], lobby: [], persons: {}, settings: { ...DEFAULT_SETTINGS }, presets: [] };
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/**
 * The data file as the app can trust it, or null when it is not JSON at all. A part of the wrong
 * shape (edited by hand, from another version) is replaced by its empty value instead of crashing
 * the server at start-up; people and groups that do not look like one are left out.
 */
export function parseData(text: string): Persisted | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(raw)) return null;
  const out = emptyData();
  if (isObject(raw.persons)) {
    for (const [id, p] of Object.entries(raw.persons)) {
      if (isObject(p) && p.id === id && typeof p.name === 'string') out.persons[id] = p as unknown as Person;
    }
  }
  if (Array.isArray(raw.rooms)) {
    out.rooms = raw.rooms.filter((r): r is Room => isObject(r) && typeof r.id === 'string' && typeof r.name === 'string' && isStringList(r.members));
  }
  if (isStringList(raw.lobby)) out.lobby = raw.lobby;
  if (Array.isArray(raw.presets)) {
    out.presets = raw.presets.filter((p): p is StoredPreset =>
      isObject(p) && typeof p.id === 'string' && typeof p.name === 'string' && isObject(p.persons) && Array.isArray(p.rooms) && isStringList(p.lobby));
  }
  out.settings = { ...DEFAULT_SETTINGS, ...cleanSettings(raw.settings) };
  if (typeof raw.skippedVersion === 'string') out.skippedVersion = raw.skippedVersion;
  if (isObject(raw.formerNames)) {
    out.formerNames = Object.fromEntries(Object.entries(raw.formerNames).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  }
  // Each person in exactly one place: unknown members dropped, doubles kept once, the forgotten in the lobby.
  const placed = new Set<string>();
  const once = (id: string) => Object.hasOwn(out.persons, id) && !placed.has(id) && !!placed.add(id);
  for (const r of out.rooms) {
    r.members = r.members.filter(once);
    if (!Number.isInteger(r.color)) r.color = 0;
  }
  out.lobby = out.lobby.filter(once);
  for (const id of Object.keys(out.persons)) if (!placed.has(id)) out.lobby.push(id);
  return out;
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
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch {
      // First start, or the moment between the two renames of a save: the previous copy, if any.
      return this.read(`${this.file}.bak`) ?? emptyData();
    }
    const data = parseData(text);
    if (data) return data;
    // Unreadable (a power cut in the middle of a write…): kept aside rather than overwritten by the
    // next save, so nothing is lost for good, and the previous copy takes over.
    try {
      fs.renameSync(this.file, `${this.file}.illisible-${Date.now()}`);
    } catch {
      /* left as is */
    }
    console.error('wingspeak.json illisible : mis de côté, reprise de la copie précédente');
    return this.read(`${this.file}.bak`) ?? emptyData();
  }

  private read(file: string): Persisted | null {
    try {
      return parseData(fs.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  }

  save() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), 300);
  }

  /**
   * Written so that a power cut at any moment leaves a readable file: the new content goes to disk
   * first (flushed), the current file becomes the .bak, then the new one takes its name.
   * A failure (antivirus holding the file…) never stops the show: it is tried again.
   */
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const tmp = this.file + '.tmp';
    try {
      const fd = fs.openSync(tmp, 'w');
      try {
        fs.writeFileSync(fd, JSON.stringify(this.data, null, 2));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      if (fs.existsSync(this.file)) fs.renameSync(this.file, `${this.file}.bak`);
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
