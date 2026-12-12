// Minimal OSC 1.0 codec: messages only (neither console uses bundles), types i f s b.

export type OscArg =
  | { type: 'i'; value: number }
  | { type: 'f'; value: number }
  | { type: 's'; value: string }
  | { type: 'b'; value: Uint8Array };

export interface OscMessage {
  address: string;
  args: OscArg[];
}

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8');

const pad4 = (n: number) => (n + 3) & ~3;

function strSize(s: string): number {
  return pad4(enc.encode(s).length + 1);
}

export function encode(address: string, args: OscArg[] = []): Uint8Array {
  const tags = ',' + args.map((a) => a.type).join('');
  let size = strSize(address) + strSize(tags);
  const bytes: Uint8Array[] = [];
  for (const a of args) {
    if (a.type === 's') {
      const b = enc.encode(a.value);
      bytes.push(b);
      size += pad4(b.length + 1);
    } else if (a.type === 'b') {
      size += 4 + pad4(a.value.length);
    } else size += 4;
  }
  const buf = new Uint8Array(size);
  const view = new DataView(buf.buffer);
  let o = 0;
  const writeStr = (b: Uint8Array) => {
    buf.set(b, o);
    o += pad4(b.length + 1);
  };
  writeStr(enc.encode(address));
  writeStr(enc.encode(tags));
  let si = 0;
  for (const a of args) {
    switch (a.type) {
      case 'i': view.setInt32(o, a.value | 0); o += 4; break;
      case 'f': view.setFloat32(o, a.value); o += 4; break;
      case 's': writeStr(bytes[si++]!); break;
      case 'b':
        view.setInt32(o, a.value.length); o += 4;
        buf.set(a.value, o); o += pad4(a.value.length);
        break;
    }
  }
  return buf;
}

function readStr(buf: Uint8Array, o: number): [string, number] {
  let end = o;
  while (end < buf.length && buf[end] !== 0) end++;
  return [dec.decode(buf.subarray(o, end)), pad4(end + 1)];
}

/** Returns null for anything that is not a well formed OSC message. */
export function decode(data: Uint8Array): OscMessage | null {
  if (data.length < 4 || data[0] !== 0x2f /* '/' */) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  try {
    let [address, o] = readStr(data, 0);
    if (o >= data.length) return { address, args: [] }; // old style: no type tag
    let tags: string;
    [tags, o] = readStr(data, o);
    if (!tags.startsWith(',')) return { address, args: [] };
    const args: OscArg[] = [];
    for (const t of tags.slice(1)) {
      switch (t) {
        case 'i': args.push({ type: 'i', value: view.getInt32(o) }); o += 4; break;
        case 'f': args.push({ type: 'f', value: view.getFloat32(o) }); o += 4; break;
        case 's': {
          const [s, n] = readStr(data, o);
          args.push({ type: 's', value: s });
          o = n;
          break;
        }
        case 'b': {
          const len = view.getInt32(o);
          o += 4;
          if (len < 0 || o + len > data.length) return null;
          args.push({ type: 'b', value: data.slice(o, o + len) });
          o += pad4(len);
          break;
        }
        // True, False, Nil, Impulse carry no bytes: skipped, the arguments after them are still read.
        case 'T': case 'F': case 'N': case 'I':
          break;
        default:
          return { address, args }; // unknown tag: stop, keep what was read
      }
      if (o > data.length) return null;
    }
    return { address, args };
  } catch {
    return null;
  }
}

export const i = (value: number): OscArg => ({ type: 'i', value });
export const f = (value: number): OscArg => ({ type: 'f', value });
export const s = (value: string): OscArg => ({ type: 's', value });

/** The k-th argument as text, or undefined when it is not a string. */
export function strArg(args: OscArg[], k = 0): string | undefined {
  const a = args[k];
  return a?.type === 's' ? a.value : undefined;
}

/** The k-th argument as a number, or undefined when it is not an int or a float. */
export function numArg(args: OscArg[], k = 0): number | undefined {
  const a = args[k];
  return (a?.type === 'i' || a?.type === 'f') && Number.isFinite(a.value) ? a.value : undefined;
}

/** Readable one-line form for the log. */
export function describe(m: OscMessage): string {
  const args = m.args
    .map((a) => (a.type === 's' ? JSON.stringify(a.value.length > 80 ? a.value.slice(0, 80) + '…' : a.value)
      : a.type === 'f' ? +a.value.toFixed(3) : a.type === 'b' ? `<${a.value.length} B>` : a.value))
    .join(' ');
  return args ? `${m.address} ${args}` : m.address;
}
