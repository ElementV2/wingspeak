import type { ConsoleIdentity } from '../../shared/types.ts';
import { strArg, type OscArg } from '../osc.ts';

const WING_MODELS: [RegExp, string][] = [
  [/compact/i, 'WING Compact'],
  [/rack/i, 'WING Rack'],
  [/bk/i, 'WING BK'],
];

const X32_MODELS: Record<string, string> = {
  X32: 'X32', X32C: 'X32 Compact', X32P: 'X32 Producer', X32RACK: 'X32 Rack', X32CORE: 'X32 Core',
  M32: 'M32', M32C: 'M32C', M32R: 'M32R', M32LIVE: 'M32 Live',
};

/** WING answers "WING,ip,name,model,serial,firmware" (to "WING?" on 2222 and to "/?" on 2223). */
export function parseWingId(text: string): ConsoleIdentity | null {
  if (!text.startsWith('WING,')) return null;
  const [, ip = '', name = '', model = '', , firmware = ''] = text.replace(/\0+$/, '').split(',');
  return { ip, name, model: WING_MODELS.find(([re]) => re.test(model))?.[1] ?? 'WING', firmware };
}

/** X Air (Behringer XR12, XR16, XR18, X18) and Midas MR (MR12, MR18) give their model as is. */
const XAIR_MODEL = /^(XR|MR|X)\d+/;

/** X32/M32 (UDP 10023) and X Air/MR (UDP 10024) answer /xinfo with ip, name, model, firmware. */
export function parseXinfo(args: OscArg[], fallback = 'X32'): ConsoleIdentity {
  const sv = (k: number) => strArg(args, k) ?? '';
  const model = sv(2).toUpperCase();
  return { ip: sv(0), name: sv(1), model: X32_MODELS[model] ?? (sv(2) || fallback), firmware: sv(3) };
}

/** An X Air or MR model string ("XR18", "X18", "MR12"…), as opposed to an X32/M32 one. */
export function isXairModel(model: string): boolean {
  return XAIR_MODEL.test(model.toUpperCase()) && !/^X32|^M32/i.test(model);
}
