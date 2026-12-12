/** "1 envoi", "3 envois": French plural of a count and a regular noun. */
export function plural(n: number, word: string): string {
  return `${n} ${word}${n > 1 ? 's' : ''}`;
}

/** Text as names are compared: trimmed, lower case, without accents ("Réal " and "real" are the same). */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

/** Whether any of `texts` contains what was typed in a search field (accents and case ignored). */
export function matches(query: string, ...texts: string[]): boolean {
  const q = fold(query);
  return !q || texts.some((t) => fold(t).includes(q));
}

/** A dotted IPv4 address ("192.168.1.50"): four numbers from 0 to 255, no leading zeros. */
export function isIPv4(text: string): boolean {
  const parts = text.trim().split('.');
  return parts.length === 4 && parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
}

/** What went wrong, as a sentence, whatever was thrown. */
export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
