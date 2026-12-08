import dgram from 'node:dgram';
import os from 'node:os';
import type { ScanResult } from '../shared/types.ts';
import { decode, encode } from './osc.ts';
import { broadcastOf } from './network.ts';
import type { NetInterface } from '../shared/types.ts';

/** Broadcast addresses of every IPv4 interface, plus the global one. */
function broadcasts(): string[] {
  const out = new Set<string>(['255.255.255.255']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      out.add(ip.map((b, k) => (b & mask[k]!) | (~mask[k]! & 255)).join('.'));
    }
  }
  return [...out];
}

/**
 * Looks for consoles on the local networks for `ms` milliseconds:
 * WING answers "WING?" on UDP 2222, X32/M32 answer the OSC "/xinfo" on UDP 10023.
 */
export function scanConsoles(ms = 1500, nic?: NetInterface): Promise<ScanResult[]> {
  return new Promise((resolve) => {
    const found = new Map<string, ScanResult>();
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', () => {
      /* an interface refusing broadcast is not fatal */
    });
    sock.on('message', (data, rinfo) => {
      const text = data.toString('latin1');
      if (text.startsWith('WING,')) {
        const [, ip, name, model, , fw] = text.replace(/\0+$/, '').split(',');
        found.set(rinfo.address, {
          kind: 'wing', ip: ip || rinfo.address, name: name ?? '',
          model: /compact/i.test(model ?? '') ? 'WING Compact' : /rack/i.test(model ?? '') ? 'WING Rack' : 'WING',
          firmware: fw ?? '',
        });
        return;
      }
      const m = decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      if (m?.address === '/xinfo') {
        const sv = (k: number) => (m.args[k]?.type === 's' ? String(m.args[k].value) : '');
        found.set(rinfo.address, { kind: 'x32', ip: sv(0) || rinfo.address, name: sv(1), model: sv(2) || 'X32', firmware: sv(3) });
      }
    });
    sock.bind(0, nic?.address, () => {
      sock.setBroadcast(true);
      const wing = Buffer.from('WING?');
      const xinfo = encode('/xinfo');
      // Only the chosen card's network, when there is one.
      for (const addr of nic ? [broadcastOf(nic), '255.255.255.255'] : broadcasts()) {
        sock.send(wing, 2222, addr);
        sock.send(xinfo, 10023, addr);
      }
    });
    setTimeout(() => {
      try {
        sock.close();
      } catch {
        /* closed */
      }
      resolve([...found.values()]);
    }, ms);
  });
}
