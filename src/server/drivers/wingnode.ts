import { MIN_DB } from '../../shared/types.ts';

// WING node strings, as returned by "<node> ,s *":
//   1.on=0,lvl=-oo,mode=PRE,.2.on=1,lvl=0.0,..flt.lc=0,name='a,b'
// Each leading '.' climbs one level from the current node, a path "a.b.c=v" enters a.b and sets c.

/** Splits on commas that are not inside quotes. */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (const ch of s) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function unquote(v: string): string {
  if (v.length >= 2 && (v[0] === "'" || v[0] === '"') && v[v.length - 1] === v[0]) return v.slice(1, -1);
  return v;
}

/** Returns every [relative path, raw value] in the node string. */
export function parseNodeDump(text: string): [string[], string][] {
  const out: [string[], string][] = [];
  let node: string[] = [];
  for (const raw of splitTop(text.replace(/[\r\n]/g, ''))) {
    let tok = raw.trim();
    if (!tok) continue;
    if (tok.startsWith('/')) {
      node = [];
      tok = tok.slice(1);
    }
    let up = 0;
    while (tok[up] === '.') up++;
    tok = tok.slice(up);
    if (up) node = node.slice(0, Math.max(0, node.length - up));
    const eq = tok.indexOf('=');
    if (eq < 0) continue;
    const path = tok.slice(0, eq).split('.').filter(Boolean);
    const value = unquote(tok.slice(eq + 1));
    if (!path.length) continue;
    const leaf = path.pop()!;
    node = [...node, ...path];
    out.push([[...node, leaf], value]);
  }
  return out;
}

/** A number in WING text ("-oo" is −∞, sent as −144 dB); undefined when it is not one. */
export function parseNumber(v: string): number | undefined {
  const t = v.trim().toLowerCase();
  if (t === '-oo' || t === 'oo' || t === '-inf') return MIN_DB;
  const n = parseFloat(t);
  return Number.isFinite(n) ? n : undefined;
}

/** WING level text: "-oo", "-3.0", "0.0", "10"; anything else is −∞. */
export function parseDb(v: string): number {
  return parseNumber(v) ?? MIN_DB;
}
