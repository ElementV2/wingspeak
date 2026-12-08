/** "1 envoi", "3 envois": French plural of a count and a regular noun. */
export function plural(n: number, word: string): string {
  return `${n} ${word}${n > 1 ? 's' : ''}`;
}
