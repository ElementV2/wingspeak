import type { ConsoleInfo } from '../../shared/types.ts';

// How values read everywhere in the interface. Pure functions (no React, no socket): tested in test/web.test.ts.

const nf1 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** A level as it reads: "+3,0 dB", "0,0 dB", "−12,5 dB", "−∞ dB"; "—" when unknown. */
export function fmtDb(db: number | null | undefined): string {
  if (db === null || db === undefined || Number.isNaN(db)) return '—';
  if (db <= -90) return '−∞ dB';
  const v = nf1.format(Math.abs(db) < 0.05 ? 0 : db).replace('-', '−');
  return `${db >= 0.05 ? '+' : ''}${v} dB`;
}

/** Names sorted as one reads them: accents ignored, "Cadreur 2" before "Cadreur 10". */
export const byName = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });

export const fmtDateTime = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
export const fmtClock = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** The console's model as shown everywhere, even before it answered. */
export function consoleModel(info: Pick<ConsoleInfo, 'model' | 'kind'>): string {
  return info.model || (info.kind === 'wing' ? 'WING' : info.kind === 'x32' ? 'X32 / M32' : info.kind === 'xair' ? 'XR / MR' : 'Simulateur');
}

/** The console's state as shown everywhere: a coloured dot and a word. */
export function consoleStatus(info: Pick<ConsoleInfo, 'status' | 'ready' | 'error'>): { dot: string; text: string } {
  switch (info.status) {
    case 'online':
      return info.ready ? { dot: 'green', text: 'En ligne' } : { dot: 'yellow pulse', text: 'Lecture de la console…' };
    case 'connecting':
      return { dot: 'yellow pulse', text: 'Connexion…' };
    case 'lost':
      return { dot: 'red pulse', text: 'Injoignable' };
    default:
      return { dot: 'gray', text: info.error ?? 'Non connectée' };
  }
}

/** Two letters for an avatar: first and last word ("Jean Paul Réal" → "JR"), or the first two letters. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const first = [...parts[0]!];
  const a = first[0] ?? '';
  const b = parts.length > 1 ? [...parts[parts.length - 1]!][0] ?? '' : first[1] ?? '';
  return (a + b).toUpperCase();
}
