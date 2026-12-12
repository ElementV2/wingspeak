import type { ClientMsg } from '../shared/types.ts';

/**
 * A browser's message, or null for anything else ("null", a number, a list, an object without a
 * type, text that is not JSON). Each field is then checked where it is used (engine.ts).
 */
export function parseClientMsg(raw: string | Uint8Array): ClientMsg | null {
  try {
    const m: unknown = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    return m !== null && typeof m === 'object' && !Array.isArray(m) && typeof (m as { t?: unknown }).t === 'string' ? (m as ClientMsg) : null;
  } catch {
    return null;
  }
}
