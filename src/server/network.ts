import os from 'node:os';
import type { NetInterface } from '../shared/types.ts';

// The network card WingSpeak talks to the console through (the VLAN of the desk), and whose
// address it gives to the people joining. '' = automatic: every card.

export function listInterfaces(): NetInterface[] {
  const out: NetInterface[] = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address, netmask: a.netmask });
    }
  }
  return out;
}

/** The selected card, by name (its address may change with DHCP); undefined = automatic or gone. */
export function resolveNic(name: string): NetInterface | undefined {
  if (!name) return undefined;
  return listInterfaces().find((n) => n.name === name);
}

/** Whether `ip` is on this card's network. */
export function onNetwork(nic: Pick<NetInterface, 'address' | 'netmask'>, ip: string): boolean {
  const a = nic.address.split('.').map(Number);
  const m = nic.netmask.split('.').map(Number);
  const b = ip.split('.').map(Number);
  return b.length === 4 && a.every((x, k) => (x & m[k]!) === (b[k]! & m[k]!));
}

export function broadcastOf(nic: Pick<NetInterface, 'address' | 'netmask'>): string {
  const ip = nic.address.split('.').map(Number);
  const mask = nic.netmask.split('.').map(Number);
  return ip.map((b, k) => (b & mask[k]!) | (~mask[k]! & 255)).join('.');
}

/**
 * Whether a browser's Origin header names the host it asked (a page of WingSpeak itself), and not
 * another site. A malformed Origin ("null", from a file or a sandbox) is another site.
 */
export function sameHost(origin: string, host: string | null): boolean {
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}
