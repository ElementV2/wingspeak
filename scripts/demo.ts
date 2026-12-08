// Fills a running WingSpeak (simulator) with a realistic show layout, to try the app for real.
//   bun scripts/demo.ts --port=8097 --pin=1234
// Talks to the server like the interface does (régie), so the console sends are made as usual.
import type { AppState, ClientMsg, ServerMsg } from '../src/shared/types.ts';

const arg = (name: string, fallback: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const port = arg('port', '8080');
const pin = arg('pin', '');

const ws = new WebSocket(`ws://localhost:${port}/ws`);
let state: AppState | null = null;
const waiters: (() => void)[] = [];
ws.onmessage = (e) => {
  const m = JSON.parse(String(e.data)) as ServerMsg;
  if (m.t === 'state') {
    state = m.state;
    waiters.splice(0).forEach((w) => w());
  }
  if (m.t === 'welcome' && m.role !== 'regie') {
    console.error('Pas de droits régie : donnez le code avec --pin=…');
    process.exit(1);
  }
  if (m.t === 'toast' && m.kind === 'error') console.error('Serveur :', m.text);
};
const send = (m: ClientMsg) => ws.send(JSON.stringify(m));
const nextState = () => new Promise<void>((r) => waiters.push(r));
const step = async (m: ClientMsg) => {
  const p = nextState();
  send(m);
  await Promise.race([p, Bun.sleep(1500)]);
};

await new Promise((r) => (ws.onopen = r));
const first = nextState();
send({ t: 'hello', name: 'Démo', pin: pin || undefined });
await first;

const byName = (name: string) => Object.values(state!.persons).find((p) => p.name === name);

// A fresh install: everyone from the console's strip names first (« Créer depuis les noms »).
if (!Object.keys(state!.persons).length) await step({ t: 'auto.persons' });

// Test people left by earlier tries
for (const name of ['Ch 21']) {
  const p = byName(name);
  if (p) await step({ t: 'person.delete', id: p.id });
}

const layout: { name: string; color: number; people: string[] }[] = [
  { name: 'Plateau', color: 0, people: ['Réal', 'Présentateur', 'Invité 1', 'Invité 2', 'Plateau', 'Scripte'] },
  { name: 'Caméras', color: 1, people: ['Cadreur 1', 'Cadreur 2', 'Cadreur 3', 'Cadreur 4', 'Truquiste'] },
  { name: 'Technique', color: 2, people: ['Son', 'Lumière', 'Producteur'] },
];

for (const [k, g] of layout.entries()) {
  let room = state!.rooms.find((r) => r.name === g.name) ?? (k === 0 ? state!.rooms.find((r) => r.name === 'Groupe 1') : undefined);
  if (!room) {
    await step({ t: 'room.create', name: g.name });
    room = state!.rooms.find((r) => r.name === g.name);
  }
  if (!room) throw new Error(`Groupe ${g.name} non créé`);
  await step({ t: 'room.update', id: room.id, patch: { name: g.name, color: g.color } });
  await step({ t: 'room.move', id: room.id, index: k });
  for (const who of g.people) {
    const p = byName(who);
    if (!p) {
      console.warn(`  (personne « ${who} » absente)`);
      continue;
    }
    await step({ t: 'person.move', id: p.id, roomId: room.id });
    await step({ t: 'person.update', id: p.id, patch: { micMuted: false, broadcast: false } });
  }
}

// Talkback speaks to every group, like a régie order wire.
const tb = byName('Talkback');
if (tb) await step({ t: 'person.update', id: tb.id, patch: { broadcast: true, micMuted: false } });

// Groups nobody uses any more
for (const r of state!.rooms) {
  if (!layout.some((g) => g.name === r.name)) await step({ t: 'room.delete', id: r.id });
}

console.log(`WingSpeak :${port}`);
for (const r of state!.rooms) console.log(`  ${r.name} : ${r.members.map((id) => state!.persons[id]?.name).join(', ')}`);
console.log(`  Hors groupe : ${state!.lobby.map((id) => state!.persons[id]?.name).join(', ')}`);
ws.close();
process.exit(0);
