// Types shared by the server and the web interface.

/** Which family of console the server drives. */
export type ConsoleKind = 'wing' | 'x32' | 'xair' | 'sim';
export type SimModel = 'wing' | 'x32' | 'xair';

export type StripKind = 'ch' | 'aux' | 'bus' | 'mtx';

/**
 * One console strip as the app sees it. A linked pair on X32 (channels 1-2, buses 3-4)
 * is a single stereo strip whose id is the odd member's.
 */
export interface Strip {
  id: string;            // "ch:1", "aux:3", "bus:5", "mtx:2"
  kind: StripKind;
  index: number;         // first physical index
  members: number[];     // physical indexes (two for an X32 linked pair)
  label: string;         // "Ch 1", "Bus 3-4", "Mtx 2"
  name: string;          // name typed on the console, may be empty
  color: string | null;  // css colour, null = no colour
  stereo: boolean;
  muted: boolean;
  faderDb: number | null; // outputs only
}

export interface Topology {
  sources: Strip[]; // inputs that can talk (channels, aux)
  mixes: Strip[];   // outputs that can be listened to (buses, matrices)
}

export type ConsoleStatus = 'off' | 'connecting' | 'online' | 'lost';

/** Who a console says it is (to a discovery scan and to the driver's ping). */
export interface ConsoleIdentity {
  ip: string;
  name: string;      // console name set by the user
  model: string;     // "WING Compact", "X32", "M32"…
  firmware: string;
}

export interface ConsoleInfo extends ConsoleIdentity {
  status: ConsoleStatus;
  kind: ConsoleKind;
  ready: boolean;    // first full read finished
  rttMs: number | null;
  error: string | null;
  /** How the app talks to it: OSC over UDP, or the WING's native TCP (null: not said, the simulator). */
  link: 'tcp' | 'osc' | null;
}

export interface Person {
  id: string;
  name: string;
  color: number;        // index in the app palette
  mic: string | null;   // source strip id
  ear: string | null;   // mix strip id
  micMuted: boolean;    // nobody hears this mic (sends off, the channel itself is untouched)
  hearSelf: boolean;    // their own mic in their own ear
  broadcast: boolean;   // heard in every room
  micDb: number;        // level of this mic in the ears of the others
  selfDb?: number;      // level of their own mic in their own ear (hearSelf); micDb when absent
  /** Whether the mic was muted before their ear was cut (Discord's deafen), to give it back as it was. */
  micBeforeDeaf?: boolean;
  /** Their own mix, as on Discord: other person id → dB added in this ear (≤ MUTE_DB: not heard). */
  listen?: Record<string, number>;
}

export interface Room {
  id: string;
  name: string;
  color: number;
  members: string[]; // person ids, in display order
}

export interface Settings {
  consoleKind: ConsoleKind;
  simModel: SimModel;
  ip: string;
  hearSelfDefault: boolean;
  defaultMicDb: number;
  enforce: boolean;           // put managed sends back when someone changes them on the desk
  wingNative: boolean;        // WING over its native TCP (instant feedback, OSC left to others); OSC if it fails
  wingSubscribe: boolean;     // WING over OSC only: instant feedback, takes the single OSC subscription
  autoUpdate: boolean;        // look for a new release when the app starts
  autostart: boolean;         // start WingSpeak with Windows (the Run key, read back at start-up)
  startMinimized: boolean;    // when started with Windows, only the icon in the notification area
  trayMinimize: boolean;      // minimising the launcher hides it in the notification area
  nic: string;                // network card (interface name) used for the console; '' = automatic
  port: number;               // the port of the interface and its live connection (changed from the launcher only)
  hasPin: boolean;            // read-only view of the régie PIN
}

export interface NetInterface {
  name: string;    // "Ethernet 2"
  address: string; // IPv4
  netmask: string;
}

export type UpdateStage = 'idle' | 'checking' | 'uptodate' | 'available' | 'downloading' | 'installing' | 'error';

export interface UpdateInfo {
  current: string;
  stage: UpdateStage;
  latest: string | null;
  notes: string;           // release notes, plain text
  page: string | null;     // GitHub release page
  progress: number;        // 0..1 while downloading
  error: string | null;
  canInstall: boolean;     // false when running from sources (no installer to replace)
  skipped: string | null;  // version the régie chose to ignore
  checkedAt: number | null;
}

export interface Preset {
  id: string;
  name: string;
  savedAt: number;
}

export interface AppState {
  rooms: Room[];
  lobby: string[]; // persons in no room, display order
  persons: Record<string, Person>;
  settings: Settings;
  presets: Preset[];
}

export type Role = 'regie' | 'participant';

export interface ClientPresence {
  id: string;
  name: string;
  role: Role;
  personId: string | null; // "who I am", for participants
  dragging: string | null; // person id being dragged
  launcher: boolean;       // WingSpeak's own window on the régie PC, not a person
}

export interface ScanResult extends ConsoleIdentity {
  kind: 'wing' | 'x32' | 'xair';
}

export interface LogLine {
  t: number;
  dir: 'out' | 'in' | 'info' | 'error';
  text: string;
}

/** Messages from a browser to the server. */
export type ClientMsg =
  | { t: 'hello'; name: string; pin?: string; personId?: string | null; launcher?: string; participant?: boolean }
  | { t: 'claim'; personId: string | null }
  | { t: 'drag'; personId: string | null }
  | { t: 'person.create'; name?: string; mic?: string | null; ear?: string | null; roomId?: string | null; self?: boolean }
  | { t: 'person.update'; id: string; patch: Partial<Omit<Person, 'id'>> }
  | { t: 'person.delete'; id: string }
  | { t: 'person.move'; id: string; roomId: string | null }
  | { t: 'room.create'; name?: string; join?: boolean }
  | { t: 'room.update'; id: string; patch: Partial<Pick<Room, 'name' | 'color'>> }
  | { t: 'room.delete'; id: string }
  | { t: 'room.move'; id: string; index: number }
  | { t: 'mix.fader'; id: string; db: number }
  | { t: 'listen.set'; listener: string; speaker: string; db: number | null }
  | { t: 'mix.mute'; id: string; muted: boolean }
  | { t: 'settings.update'; patch: Partial<Omit<Settings, 'hasPin'>> & { pin?: string } }
  | { t: 'console.scan' }
  | { t: 'console.reconnect' }
  | { t: 'console.prepare'; confirm?: boolean }
  | { t: 'auto.persons' }
  | { t: 'preset.save'; name: string }
  | { t: 'preset.load'; id: string }
  | { t: 'preset.delete'; id: string }
  | { t: 'log.subscribe'; on: boolean }
  | { t: 'update.check' }
  | { t: 'update.install' }
  | { t: 'update.skip' }
  | { t: 'open.browser' }
  | { t: 'system.check' }
  | { t: 'system.fix' };

/** One thing Windows needs for a show (firewall, network card), as the launcher shows it. */
export interface SystemCheck {
  id: string;
  /** null: could not be told. */
  ok: boolean | null;
  /** WingSpeak can fix it (as administrator, one prompt for all). */
  fixable: boolean;
  label: string;
  detail: string;
}

export interface SystemState {
  /** Windows only. */
  supported: boolean;
  checking: boolean;
  fixing: boolean;
  checks: SystemCheck[];
  /** The last fix's failure ("Autorisation administrateur refusée"…), cleared by the next one. */
  error: string | null;
}

/** Messages from the server to a browser. */
export type ServerMsg =
  | { t: 'welcome'; clientId: string; role: Role; version: string }
  | { t: 'state'; state: AppState }
  | { t: 'console'; info: ConsoleInfo; topology: Topology }
  | { t: 'presence'; clients: ClientPresence[] }
  | { t: 'scan'; running: boolean; results: ScanResult[] }
  | { t: 'log'; lines: LogLine[]; reset?: boolean }
  | { t: 'update'; info: UpdateInfo }
  | { t: 'created'; personId: string }
  /** Pre-fader would also change mixes nobody uses here (X32: the tap is shared by a pair of buses). */
  | { t: 'prepare.confirm'; sends: number; neighbours: string[] }
  | { t: 'network'; interfaces: NetInterface[]; urls: string[]; port: number; portTaken: number | null }
  | { t: 'system'; state: SystemState }
  | { t: 'toast'; kind: 'info' | 'error'; text: string };

/** Longest name of a person, a group or a configuration. */
export const NAME_MAX = 40;

export const MIN_DB = -144;
/** A per-listener volume at or below this means "I don't hear this person". */
export const LISTEN_MUTE_DB = -100;
export const MAX_SEND_DB = 10;

/** Any level the app sends to the console: −∞ (−144) to +10 dB; not a number counts as 0 dB. */
export function clampDb(db: number): number {
  return Math.max(MIN_DB, Math.min(MAX_SEND_DB, Number(db) || 0));
}
