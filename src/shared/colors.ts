/** WING strip colours 1..12 (gray blue … mauve), as named in the WING remote protocol appendix. */
export const WING_COLORS: Record<number, string> = {
  1: '#8E9AAF', 2: '#3B82F6', 3: '#4F5BD5', 4: '#2DD4BF', 5: '#34C759', 6: '#9BAA3B',
  7: '#FFD60A', 8: '#FF9F0A', 9: '#FF453A', 10: '#FF7F6E', 11: '#FF6FB5', 12: '#BF8CFF',
};

/** X32 colours 0..15: OFF RD GN YE BL MG CY WH, then the same inverted (8..15). */
const X32_BASE = [null, '#FF453A', '#30D158', '#FFD60A', '#0A84FF', '#E15BD6', '#40C8E0', '#D8D8DC'];
export function x32Color(n: number): string | null {
  return X32_BASE[n % 8] ?? null;
}

/** Colours the app gives to rooms and people (Apple system colours, dark variants). */
export const PALETTE = ['#0A84FF', '#30D158', '#FF9F0A', '#BF5AF2', '#FF375F', '#64D2FF', '#FFD60A', '#AC8E68', '#5E5CE6', '#FF453A'];
