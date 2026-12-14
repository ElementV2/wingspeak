import {
  NAME_MAX, clampDb,
  type AppState, type ClientMsg, type ConsoleInfo, type LogLine, type Person, type Role, type Room, type ScanResult,
  type Settings, type Strip, type Topology,
} from '../shared/types.ts';
import { PALETTE } from '../shared/colors.ts';
import { Driver, type ConsoleChange, type DriverHost } from './drivers/driver.ts';
import { SimDriver } from './drivers/sim.ts';
import { WingDriver } from './drivers/wing.ts';
import { X32Driver } from './drivers/x32.ts';
import { XAirDriver } from './drivers/xair.ts';
import { scanConsoles } from './discovery.ts';
import { resolveNic } from './network.ts';
import { computeRouting, type Desired } from './routing.ts';
import { cleanSettings, type Store, type StoredSettings } from './store.ts';
import { fold, plural } from '../shared/text.ts';
import { samePin } from './pin.ts';

export interface Actor {
  role: Role;
  personId: string | null;
  /** The connection the request came from: its answers (toasts) go back there only. */
  clientId?: string;
}

/** Log lines kept, and sent to a journal that opens. */
export const LOG_HISTORY = 300;

/** What may be set on a person, and by whom: anyone on themselves, the régie on anyone. */
const SELF_FIELDS = ['micMuted', 'hearSelf', 'selfDb', 'name', 'mic', 'ear', 'color'] as const;
const REGIE_FIELDS = [...SELF_FIELDS, 'broadcast', 'micDb'] as const;

export interface EngineEvents {
  state(): void;
  console(): void;
  log(lines: LogLine[]): void;
  scan(running: boolean, results: ScanResult[]): void;
  toast(kind: 'info' | 'error', text: string, to?: Actor): void;
}

/** Deleted people whose name is remembered for the Stream Deck (oldest forgotten first). */
const FORMER_NAMES_KEPT = 300;
/** Far more than any crew: a client looping on « create » cannot fill the disk and every screen. */
export const MAX_PERSONS = 300;
export const MAX_ROOMS = 60;
const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 10);

/** Names of people, groups and configurations: trimmed, at most NAME_MAX characters, never empty. */
function cleanName(name: unknown, fallback: string): string {
  return (typeof name === 'string' && name.trim().slice(0, NAME_MAX)) || fallback;
}

export class PermissionError extends Error {}

export class Engine implements DriverHost {
  driver!: Driver;
  private managed = new Map<string, Desired>();
  private reconcileQueued = false;
  private enforceTimer: ReturnType<typeof setTimeout> | null = null;
  private logBuf: LogLine[] = [];
  private logTimer: ReturnType<typeof setTimeout> | null = null;
  readonly history: LogLine[] = [];
  scanResults: ScanResult[] = [];
  scanning = false;
  private wasReady = false;
  /** Which strips exist (ids and stereo members): what routing depends on. */
  private idsSignature = '';

  /** `simStartMs`: how long the simulator takes to come online (tests: 0). */
  constructor(private store: Store, private events: EngineEvents, private testing: { simStartMs?: number } = {}) {
    this.startDriver();
  }

  // ───────────── state views ─────────────

  get data() {
    return this.store.data;
  }

  appState(): AppState {
    const { pin, ...rest } = this.data.settings;
    const settings: Settings = { ...rest, hasPin: !!pin };
    return {
      rooms: this.data.rooms,
      lobby: this.data.lobby,
      persons: this.data.persons,
      settings,
      presets: this.data.presets.map(({ id, name, savedAt }) => ({ id, name, savedAt })),
    };
  }

  consoleView(): { info: ConsoleInfo; topology: Topology } {
    return { info: this.driver.info, topology: this.driver.topology };
  }

  roleFor(pin: string | undefined): Role {
    const want = this.data.settings.pin;
    return !want || samePin(pin ?? '', want) ? 'regie' : 'participant';
  }

  /** Their headphones are cut (their bus muted on the console): deafened, the mic cut with it. */
  isDeaf(p: Person): boolean {
    return !!(p.ear && this.driver.mix(p.ear)?.muted);
  }

  /** A person of the current layout (an own key only: "__proto__" or "constructor" are nobody). */
  hasPerson(id: unknown): id is string {
    return typeof id === 'string' && Object.hasOwn(this.data.persons, id);
  }

  // ───────────── driver ─────────────

  /**
   * (Re)starts the driver. The sends the app manages are forgotten only for another console: on the
   * same one, a reconnection still switches off the pairs of people deleted in the meantime.
   */
  private startDriver(otherConsole = true) {
    const s = this.data.settings;
    this.driver?.stop();
    if (otherConsole) this.managed.clear();
    this.idsSignature = '';
    this.wasReady = false;
    const nic = resolveNic(s.nic);
    if (s.nic && !nic) this.log('error', `Carte réseau « ${s.nic} » introuvable : toutes les cartes sont utilisées`);
    const opts = { ip: s.ip.trim(), wingNative: s.wingNative, wingSubscribe: s.wingSubscribe, localAddress: () => resolveNic(this.data.settings.nic)?.address };
    if (s.consoleKind === 'sim') this.driver = new SimDriver(this, s.simModel, this.testing.simStartMs);
    else if (s.consoleKind === 'wing') this.driver = new WingDriver(this, opts);
    else if (s.consoleKind === 'xair') this.driver = new XAirDriver(this, opts);
    else this.driver = new X32Driver(this, opts);
    if (s.consoleKind !== 'sim' && !opts.ip) {
      this.driver.info = { ...this.driver.info, status: 'off', error: 'Indiquez l’adresse IP de la console' };
    } else this.driver.start();
    this.events.console();
  }

  /** DriverHost: the console changed. */
  changed(what: ConsoleChange) {
    if (what !== 'sends' && what !== 'unapplied') this.events.console();
    // Names, colours, faders change often; routing only depends on which strips exist.
    if (what === 'topology') {
      const t = this.driver.topology;
      const ids = [...t.sources, ...t.mixes].map((st) => `${st.id}:${st.members.join('+')}`).join(',');
      if (ids === this.idsSignature) what = 'info';
      else this.idsSignature = ids;
    }
    const live = this.driver.info.status === 'online' && this.driver.info.ready;
    if (live && !this.wasReady) {
      this.wasReady = true;
      this.log('info', 'Console prête : application de la configuration');
      this.queueReconcile();
    } else if (!live) this.wasReady = false;
    if (what === 'topology') this.queueReconcile();
    // A write of ours that did not land is written again, whatever "keep aligned" says; with it,
    // so is a managed send someone touched on the desk (or a scene recalled).
    if (live && (what === 'unapplied' || (what === 'sends' && this.data.settings.enforce))) {
      if (this.enforceTimer) clearTimeout(this.enforceTimer);
      this.enforceTimer = setTimeout(() => this.reconcile(), 150);
    }
  }

  /** DriverHost: a log line. */
  log(dir: LogLine['dir'], text: string) {
    const line = { t: Date.now(), dir, text };
    this.history.push(line);
    if (this.history.length > LOG_HISTORY) this.history.splice(0, this.history.length - LOG_HISTORY);
    this.logBuf.push(line);
    if (!this.logTimer) {
      this.logTimer = setTimeout(() => {
        this.logTimer = null;
        const lines = this.logBuf;
        this.logBuf = [];
        this.events.log(lines);
      }, 150);
    }
  }

  // ───────────── routing ─────────────

  private queueReconcile() {
    if (this.reconcileQueued) return;
    this.reconcileQueued = true;
    queueMicrotask(() => {
      this.reconcileQueued = false;
      this.reconcile();
    });
  }

  /** Compares what the rooms want with what the console has, and writes only the differences. */
  reconcile() {
    const d = this.driver;
    if (d.info.status !== 'online' || !d.info.ready) return;
    // Every pair of a mic and an ear assigned to someone is the app's; the ones it no longer manages
    // (mic or ear unassigned, person deleted) are switched off once.
    const want = computeRouting(this.data.rooms, this.data.persons);
    const next = new Map<string, Desired>();
    for (const [key, old] of this.managed) {
      if (!want.has(key)) want.set(key, { ...old, on: false });
    }
    let writes = 0;
    // Two assigned strips may now be one send (channels linked at the desk): it is written once,
    // "on" first, so the pair does not flip between two people's wishes at every pass.
    const done = new Set<string>();
    const ordered = [...want].sort(([, x], [, y]) => Number(y.on) - Number(x.on));
    for (const [key, w] of ordered) {
      const src = d.source(w.mic);
      const mix = d.mix(w.ear);
      if (!src || !mix) continue;
      const pair = `${src.id}|${mix.id}`;
      const owned = this.managed.has(key) && !w.on && !this.isAssigned(w);
      if (done.has(pair)) {
        if (!owned) next.set(key, w);
        continue;
      }
      done.add(pair);
      const cur = d.getSend(src, mix);
      // The level follows the settings even while the send is off (someone in another group):
      // it is ready when they meet. A pair nobody owns any more is only switched off.
      const need = cur.on !== w.on || (!owned && (cur.db === undefined || !d.sameLevel(cur.db, w.db)));
      // A value the console keeps refusing is left alone a while (else "keep aligned" rewrites it forever).
      if (need && !d.refuses(src, mix, w.on, w.db)) {
        d.setSend(src, mix, w.on, w.db);
        writes++;
      }
      if (!owned) next.set(key, w);
    }
    this.managed = next;
    if (writes) this.log('info', `${plural(writes, 'envoi')} mis à jour`);
  }

  /** The pair still belongs to someone's mic and someone's ear (else: switched off once, then forgotten). */
  private isAssigned(w: Desired) {
    const persons = Object.values(this.data.persons);
    return persons.some((p) => p.mic === w.mic) && persons.some((p) => p.ear === w.ear);
  }

  // ───────────── intents ─────────────

  private changedState() {
    this.store.save();
    this.events.state();
    this.queueReconcile();
  }

  private requireRegie(a: Actor) {
    if (a.role !== 'regie') throw new PermissionError('Réservé à la régie');
  }

  private requireSelf(a: Actor, personId: string) {
    if (a.role !== 'regie' && a.personId !== personId) throw new PermissionError('Vous ne pouvez modifier que vous-même');
  }

  private person(id: unknown): Person {
    if (!this.hasPerson(id)) throw new Error('Personne introuvable');
    return this.data.persons[id]!;
  }

  private detach(personId: string) {
    for (const r of this.data.rooms) r.members = r.members.filter((m) => m !== personId);
    this.data.lobby = this.data.lobby.filter((m) => m !== personId);
  }

  private room(id: string): Room {
    const r = this.data.rooms.find((x) => x.id === id);
    if (!r) throw new Error('Groupe introuvable');
    return r;
  }

  /** Into a group, or out of every group with null. Groups are shown sorted by name: no position. */
  private place(personId: string, roomId: string | null) {
    if (roomId !== null) this.room(roomId); // an unknown group changes nothing
    this.detach(personId); // detach rebuilds the lists: take the target after it
    (roomId === null ? this.data.lobby : this.room(roomId).members).push(personId);
  }

  /** Who else uses this strip as their mic (or ear). */
  private otherOwner(field: 'mic' | 'ear', stripId: string | null | undefined, ownerId: string | null): Person | undefined {
    if (!stripId) return undefined;
    return Object.values(this.data.persons).find((p) => p.id !== ownerId && p[field] === stripId);
  }

  /** One strip belongs to one person: assigning it takes it from whoever had it. */
  private claimStrip(field: 'mic' | 'ear', stripId: string | null, ownerId: string) {
    const other = this.otherOwner(field, stripId, ownerId);
    if (!other) return;
    if (field === 'ear') this.releaseEar(other);
    other[field] = null;
  }

  /**
   * Someone leaves their ear (given to someone else, unassigned, deleted, another layout loaded): a
   * deafen does not stay behind on the bus, where the next person would be deaf with an open mic.
   */
  private releaseEar(p: Person) {
    const ear = p.ear ? this.driver.mix(p.ear) : undefined;
    if (ear?.muted) this.setDeaf(p, ear, false);
    else if (p.micBeforeDeaf !== undefined) {
      if (p.mic) p.micMuted = p.micBeforeDeaf;
      delete p.micBeforeDeaf;
    }
  }

  private stripName(id: string | null | undefined): string {
    if (!id) return '';
    const st = this.driver.source(id) ?? this.driver.mix(id);
    return st ? st.name || st.label : '';
  }

  private createPerson(init: { name?: string; mic?: string | null; ear?: string | null }, roomId: string | null): Person {
    if (roomId !== null) this.room(roomId); // checked first: a failure leaves nothing half done
    if (Object.keys(this.data.persons).length >= MAX_PERSONS) throw new Error(`Pas plus de ${MAX_PERSONS} personnes`);
    const s = this.data.settings;
    const p: Person = {
      id: uid(),
      name: cleanName(init.name, this.stripName(init.mic) || this.stripName(init.ear) || 'Nouvelle personne'),
      color: Object.keys(this.data.persons).length % PALETTE.length,
      mic: this.checkStrip('mic', init.mic),
      ear: this.checkStrip('ear', init.ear),
      micMuted: false,
      hearSelf: s.hearSelfDefault,
      broadcast: false,
      micDb: s.defaultMicDb,
      selfDb: s.defaultMicDb,
    };
    this.data.persons[p.id] = p;
    this.claimStrip('mic', p.mic, p.id);
    this.claimStrip('ear', p.ear, p.id);
    this.place(p.id, roomId);
    return p;
  }

  /** A mic must be a source of the console, an ear one of its mixes; null clears it. */
  private checkStrip(field: 'mic' | 'ear', id: unknown): string | null {
    if (id === null || id === undefined || id === '') return null;
    const ok = typeof id === 'string' && (field === 'mic' ? this.driver.source(id) : this.driver.mix(id));
    if (!ok) throw new Error(field === 'mic' ? 'Micro introuvable sur la console' : 'Écoute introuvable sur la console');
    return id as string;
  }

  /** A person patch as the app can trust it: allowed fields only, each of the right type and range. */
  private cleanPatch(p: Person, patch: Record<string, unknown>, regie: boolean): Partial<Person> {
    const allowed: readonly string[] = regie ? REGIE_FIELDS : SELF_FIELDS;
    const out: Partial<Person> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (!allowed.includes(k)) throw new PermissionError('Réservé à la régie');
      switch (k) {
        case 'micMuted': case 'hearSelf': case 'broadcast':
          if (typeof v === 'boolean') out[k] = v;
          break;
        case 'micDb': case 'selfDb':
          if (typeof v === 'number') out[k] = clampDb(v);
          break;
        case 'color':
          if (Number.isInteger(v)) out.color = Math.abs(v as number) % PALETTE.length;
          break;
        case 'name':
          if (typeof v === 'string') out.name = cleanName(v, p.name);
          break;
        case 'mic': case 'ear':
          out[k] = this.checkStrip(k, v);
          break;
      }
    }
    return out;
  }

  /**
   * Discord's rules, applied here once for everyone (the person, the régie, any device):
   * cutting someone's ear also cuts their mic; giving the ear back gives the mic back as it was
   * before; opening the mic of someone whose ear is cut gives the ear back too.
   */
  private setDeaf(p: Person, ear: Strip, deaf: boolean) {
    if (deaf) {
      if (!ear.muted) p.micBeforeDeaf = p.micMuted;
      if (p.mic) p.micMuted = true;
      this.driver.setMixMute(ear, true);
    } else {
      this.driver.setMixMute(ear, false);
      if (p.micBeforeDeaf !== undefined && p.mic) p.micMuted = p.micBeforeDeaf;
      delete p.micBeforeDeaf;
    }
  }

  /** For people setting themselves up: a strip somebody else uses is not theirs to take. */
  private ensureFree(field: 'mic' | 'ear', stripId: string | null | undefined, ownerId: string | null) {
    const other = this.otherOwner(field, stripId, ownerId);
    if (other) throw new PermissionError(`${field === 'mic' ? 'Ce micro' : 'Cette écoute'} est déjà à ${other.name}`);
  }

  /**
   * Returns what the server must tell the browser that asked: the person it created (it is now
   * them), or the question to ask before pre-fader changes mixes nobody uses here.
   */
  handle(msg: ClientMsg, a: Actor): { createdId?: string; prepareConfirm?: { sends: number; neighbours: string[] } } | void {
    switch (msg.t) {
      case 'person.create': {
        // Anyone may set themselves up (name, their mic, their ear); the régie may create anybody.
        if (a.role !== 'regie') {
          if (!msg.self) throw new PermissionError('Réservé à la régie');
          this.ensureFree('mic', msg.mic, null);
          this.ensureFree('ear', msg.ear, null);
        }
        const p = this.createPerson({ name: msg.name, mic: msg.mic, ear: msg.ear }, a.role === 'regie' ? msg.roomId ?? null : null);
        this.changedState();
        return { createdId: p.id };
      }
      case 'person.update': {
        const p = this.person(msg.id);
        // The level of one's mic in the others' ears, and talking to all, are the régie's call.
        this.requireSelf(a, p.id);
        const patch = this.cleanPatch(p, msg.patch as Record<string, unknown>, a.role === 'regie');
        if (a.role !== 'regie') {
          if ('mic' in patch) this.ensureFree('mic', patch.mic, p.id);
          if ('ear' in patch) this.ensureFree('ear', patch.ear, p.id);
        }
        if ('ear' in patch && patch.ear !== p.ear) this.releaseEar(p);
        Object.assign(p, patch);
        // Opening the mic while the ear is cut gives the ear back too, and the mic stays open.
        if (patch.micMuted === false) {
          const ear = p.ear ? this.driver.mix(p.ear) : undefined;
          if (ear?.muted) this.setDeaf(p, ear, false);
          p.micMuted = false;
          delete p.micBeforeDeaf;
        }
        if ('mic' in patch) this.claimStrip('mic', p.mic, p.id);
        if ('ear' in patch) this.claimStrip('ear', p.ear, p.id);
        return this.changedState();
      }
      case 'person.delete': {
        this.requireRegie(a);
        const gone = this.person(msg.id);
        this.releaseEar(gone);
        // Remembered, so that buttons made for them find them again if they come back under that name.
        const former = { ...(this.data.formerNames ?? {}), [msg.id]: gone.name };
        this.data.formerNames = Object.fromEntries(Object.entries(former).slice(-FORMER_NAMES_KEPT));
        this.detach(msg.id);
        delete this.data.persons[msg.id];
        for (const other of Object.values(this.data.persons)) if (other.listen) delete other.listen[msg.id];
        return this.changedState();
      }
      case 'person.move': {
        this.requireSelf(a, msg.id);
        this.person(msg.id);
        this.place(msg.id, msg.roomId);
        return this.changedState();
      }
      case 'room.create': {
        // Like Discord: anyone opens a group, and whoever opens it from their own seat goes in.
        const n = this.data.rooms.length;
        if (n >= MAX_ROOMS) throw new Error(`Pas plus de ${MAX_ROOMS} groupes`);
        const room: Room = { id: uid(), name: cleanName(msg.name, `Groupe ${n + 1}`), color: (n + 3) % PALETTE.length, members: [] };
        this.data.rooms.push(room);
        if (msg.join && this.hasPerson(a.personId)) this.place(a.personId, room.id);
        return this.changedState();
      }
      case 'room.update': {
        const r = this.room(msg.id);
        if (msg.patch.name !== undefined) r.name = cleanName(msg.patch.name, r.name);
        if (Number.isInteger(msg.patch.color)) r.color = Math.abs(msg.patch.color!) % PALETTE.length;
        return this.changedState();
      }
      case 'room.delete': {
        this.requireRegie(a);
        const r = this.data.rooms.find((x) => x.id === msg.id);
        if (!r) return;
        this.data.lobby.push(...r.members);
        this.data.rooms = this.data.rooms.filter((x) => x.id !== msg.id);
        return this.changedState();
      }
      case 'room.move': {
        this.requireRegie(a);
        const from = this.data.rooms.findIndex((x) => x.id === msg.id);
        if (from < 0 || !Number.isInteger(msg.index)) return;
        const [r] = this.data.rooms.splice(from, 1);
        this.data.rooms.splice(Math.max(0, Math.min(msg.index, this.data.rooms.length)), 0, r!);
        return this.changedState();
      }
      case 'listen.set': {
        // A listener's own volume for one speaker (Discord's right click on a user).
        this.requireSelf(a, msg.listener);
        const p = this.person(msg.listener);
        this.person(msg.speaker);
        const listen = { ...(p.listen ?? {}) };
        if (typeof msg.db !== 'number' || Math.abs(msg.db) < 0.05) delete listen[msg.speaker];
        else listen[msg.speaker] = clampDb(msg.db);
        p.listen = listen;
        return this.changedState();
      }
      case 'mix.fader':
      case 'mix.mute': {
        const owner = this.otherOwner('ear', msg.id, null);
        if (a.role !== 'regie' && (!owner || owner.id !== a.personId)) throw new PermissionError('Vous ne pouvez régler que votre écoute');
        const mix = this.driver.mix(msg.id);
        if (!mix) throw new Error('Sortie introuvable');
        if (msg.t === 'mix.fader') {
          if (typeof msg.db === 'number') this.driver.setMixFader(mix, clampDb(msg.db));
          return;
        }
        // A person's ear: the deafen rules (mic follows). Any other mix: a plain mute.
        if (owner) {
          this.setDeaf(owner, mix, !!msg.muted);
          return this.changedState();
        }
        this.driver.setMixMute(mix, !!msg.muted);
        return;
      }
      case 'settings.update': {
        this.requireRegie(a);
        const before = this.data.settings;
        const next: StoredSettings = { ...before, ...cleanSettings(msg.patch) };
        next.pin = next.pin.trim();
        this.data.settings = next;
        const otherConsole = (['consoleKind', 'simModel', 'ip'] as const).some((k) => before[k] !== next[k]);
        const restart = otherConsole || (['wingNative', 'wingSubscribe', 'nic'] as const).some((k) => before[k] !== next[k]);
        this.store.save();
        this.events.state();
        if (restart) this.startDriver(otherConsole);
        else if (before.enforce !== next.enforce || before.defaultMicDb !== next.defaultMicDb) this.queueReconcile();
        return;
      }
      case 'console.reconnect': {
        this.requireRegie(a);
        this.startDriver(false);
        return;
      }
      case 'console.scan': {
        this.requireRegie(a);
        if (this.scanning) return;
        this.scanning = true;
        this.events.scan(true, this.scanResults);
        scanConsoles(1500, resolveNic(this.data.settings.nic)).then((r) => {
          this.scanning = false;
          this.scanResults = r;
          this.events.scan(false, r);
        });
        return;
      }
      case 'console.prepare': {
        this.requireRegie(a);
        const pairs: [Strip, Strip][] = [];
        for (const w of computeRouting(this.data.rooms, this.data.persons).values()) {
          const src = this.driver.source(w.mic);
          const mix = this.driver.mix(w.ear);
          if (src && mix) pairs.push([src, mix]);
        }
        // Mixes that would change too without being anyone's ear: asked about first.
        const ears = new Set(pairs.map(([, mix]) => mix.id));
        const neighbours = new Map<string, Strip>();
        for (const id of ears) {
          const other = this.driver.tapNeighbour(this.driver.mix(id)!);
          if (other && !ears.has(other.id)) neighbours.set(other.id, other);
        }
        if (neighbours.size && !msg.confirm) {
          return { prepareConfirm: { sends: pairs.length, neighbours: [...neighbours.values()].map((st) => (st.name ? `${st.label} (${st.name})` : st.label)) } };
        }
        for (const [src, mix] of pairs) this.driver.prepareSend(src, mix);
        this.events.toast('info', `${plural(pairs.length, 'envoi')} ${pairs.length > 1 ? 'passés' : 'passé'} en pré-fader`, a);
        return;
      }
      case 'auto.persons': {
        this.requireRegie(a);
        const n = this.autoPersons();
        this.events.toast('info', n ? `${plural(n, 'personne')} ${n > 1 ? 'créées' : 'créée'}` : 'Aucune nouvelle voie nommée à associer', a);
        if (n) this.changedState();
        return;
      }
      case 'preset.save': {
        this.requireRegie(a);
        const snap = structuredClone({ rooms: this.data.rooms, lobby: this.data.lobby, persons: this.data.persons });
        const name = cleanName(msg.name, `Configuration ${this.data.presets.length + 1}`);
        const existing = this.data.presets.find((p) => p.name === name);
        if (existing) Object.assign(existing, snap, { savedAt: Date.now() });
        else this.data.presets.push({ id: uid(), name, savedAt: Date.now(), ...snap });
        this.events.toast('info', `« ${name} » enregistrée`, a);
        return this.changedState();
      }
      case 'preset.load': {
        this.requireRegie(a);
        const p = this.data.presets.find((x) => x.id === msg.id);
        if (!p) return;
        const snap = structuredClone({ rooms: p.rooms, lobby: p.lobby, persons: p.persons });
        // Nobody stays deaf on a bus from the layout being replaced; a layout saved while someone was
        // deaf comes back with their mic as it was before.
        for (const q of Object.values(this.data.persons)) this.releaseEar(q);
        for (const q of Object.values(snap.persons)) {
          if (q.micBeforeDeaf !== undefined) q.micMuted = q.micBeforeDeaf;
          delete q.micBeforeDeaf;
        }
        Object.assign(this.data, snap);
        this.events.toast('info', `« ${p.name} » chargée`, a);
        return this.changedState();
      }
      case 'preset.delete': {
        this.requireRegie(a);
        this.data.presets = this.data.presets.filter((x) => x.id !== msg.id);
        return this.changedState();
      }
      default:
        return;
    }
  }

  /**
   * Quick setup: one person per named source that nobody uses yet, with the free mix whose
   * name contains theirs ("Réal" ↔ "Ear Réal"), all placed in the lobby.
   */
  private autoPersons(): number {
    const persons = Object.values(this.data.persons);
    const usedMic = new Set(persons.map((p) => p.mic));
    const usedEar = new Set(persons.map((p) => p.ear));
    let n = 0;
    for (const src of this.driver.topology.sources) {
      if (!src.name || usedMic.has(src.id)) continue;
      const key = fold(src.name);
      const ear = this.driver.topology.mixes.find((m: Strip) => m.name && !usedEar.has(m.id) && fold(m.name).includes(key));
      if (ear) usedEar.add(ear.id);
      usedMic.add(src.id);
      this.createPerson({ name: src.name, mic: src.id, ear: ear?.id ?? null }, null);
      n++;
    }
    return n;
  }

  shutdown() {
    for (const t of [this.enforceTimer, this.logTimer]) if (t) clearTimeout(t);
    try {
      this.driver.stop();
    } finally {
      this.store.flush();
    }
  }
}
