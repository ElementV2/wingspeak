import type { Person, Strip } from '../../shared/types.ts';

/** The console's strips by id, and who uses each one (as mic or as ear). */
export interface StripIndex {
  sources: Map<string, Strip>;
  mixes: Map<string, Strip>;
  owner: Map<string, Person>;
}

export function buildStripIndex(sources: Strip[], mixes: Strip[], persons: Record<string, Person>): StripIndex {
  const owner = new Map<string, Person>();
  for (const p of Object.values(persons)) {
    if (p.mic) owner.set(p.mic, p);
    if (p.ear) owner.set(p.ear, p);
  }
  return { sources: new Map(sources.map((s) => [s.id, s])), mixes: new Map(mixes.map((s) => [s.id, s])), owner };
}

/** A strip in a list of choices: "Bus 1 — Réal" when someone has it, "Bus 16 — Ear invité" otherwise. */
export function stripChoice(st: Strip, owner?: string): string {
  const extra = owner ?? st.name.trim();
  return extra ? `${st.label} — ${extra}` : st.label;
}

/**
 * The options of every mic or ear list: an empty choice, then each strip with who has it.
 * `self` is the person choosing (their own strips show no name); with `lockTaken`, others' strips cannot be picked.
 */
export function StripOptions({ kind, index, self, none, lockTaken }: {
  kind: 'mic' | 'ear';
  index: StripIndex;
  self?: string;
  none: string;
  lockTaken: boolean;
}) {
  return (
    <>
      <option value="">{none}</option>
      {[...(kind === 'mic' ? index.sources : index.mixes).values()].map((st) => {
        const who = index.owner.get(st.id);
        const other = who && who.id !== self ? who : undefined;
        return <option key={st.id} value={st.id} disabled={!!other && lockTaken}>{stripChoice(st, other?.name)}</option>;
      })}
    </>
  );
}
