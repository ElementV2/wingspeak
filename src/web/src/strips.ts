import type { Person, Strip } from '../../shared/types.ts';
import type { SelectOption } from './ui.tsx';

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

/**
 * The choices of every mic or ear list: an empty choice, then each strip with who has it
 * ("Bus 1 — Réal") or else its console name ("Bus 16 — Ear invité").
 * `self` is the person choosing (their own strips show no name); with `lockTaken`, others' strips cannot be picked.
 */
export function stripOptions({ kind, index, self, none, lockTaken }: {
  kind: 'mic' | 'ear';
  index: StripIndex;
  self?: string;
  none: string;
  lockTaken: boolean;
}): SelectOption[] {
  return [
    { value: '', label: none },
    ...[...(kind === 'mic' ? index.sources : index.mixes).values()].map((st) => {
      const who = index.owner.get(st.id);
      const other = who && who.id !== self ? who : undefined;
      return { value: st.id, label: st.label, detail: other?.name ?? (st.name.trim() || undefined), disabled: !!other && lockTaken };
    }),
  ];
}

const NONE = { mic: 'Aucun micro', ear: 'Aucune écoute' } as const;
const WORD = { mic: 'Micro', ear: 'Écoute' } as const;

/** What a person's mic or ear reads as: "Ch 3", "Aucun micro", or a strip the console does not have. */
export function routeLabel(kind: 'mic' | 'ear', id: string | null, strip: Strip | undefined): string {
  if (!id) return NONE[kind];
  return strip ? strip.label : `${id} introuvable`;
}

/** The same, spelled out (tooltips): "Micro : Ch 3". */
export function routeText(kind: 'mic' | 'ear', id: string | null, strip: Strip | undefined): string {
  return id ? `${WORD[kind]} : ${routeLabel(kind, id, strip)}` : NONE[kind];
}
