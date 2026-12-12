import dgram from 'node:dgram';
import type { NetInterface, ScanResult } from '../shared/types.ts';
import { decode, encode, strArg } from './osc.ts';
import { broadcastOf, listInterfaces } from './network.ts';
import { isXairModel, parseWingId, parseXinfo } from './drivers/identity.ts';

/**
 * Looks for consoles on the local networks for `ms` milliseconds:
 * WING answers "WING?" on UDP 2222 and the OSC "/?" on 2223, X32/M32 answer the OSC "/xinfo" on UDP 10023,
 * X Air/MR (XR12, XR16, XR18, X18, MR12, MR18) the same "/xinfo" on UDP 10024.
 */
export function scanConsoles(ms = 1500, nic?: NetInterface): Promise<ScanResult[]> {
  return new Promise((resolve) => {
    const found = new Map<string, ScanResult>();
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', () => {
      /* an interface refusing broadcast is not fatal */
    });
    sock.on('message', (data, rinfo) => {
      // A WING answers "WING?" on 2222 in plain text, and an OSC /? on 2223 on /* (as Companion asks it).
      const m = decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      const wing = parseWingId(data.toString('latin1'))
        ?? (m && (m.address === '/*' || m.address === '/?') ? parseWingId(strArg(m.args) ?? '') : null);
      if (wing) {
        found.set(rinfo.address, { kind: 'wing', ...wing, ip: wing.ip || rinfo.address });
        return;
      }
      if (m?.address === '/xinfo') {
        // The port it answered from tells the family; the model says it too.
        const xair = rinfo.port === 10024 || isXairModel(strArg(m.args, 2) ?? '');
        const x = parseXinfo(m.args, xair ? 'X Air' : 'X32');
        found.set(rinfo.address, { kind: xair ? 'xair' : 'x32', ...x, ip: x.ip || rinfo.address });
      }
    });
    sock.bind(0, nic?.address, () => {
      sock.setBroadcast(true);
      const wing = Buffer.from('WING?');
      const wingOscQuery = encode('/?');
      const xinfo = encode('/xinfo');
      // The chosen card's network, or every card's, plus the global broadcast.
      const targets = new Set(['255.255.255.255', ...(nic ? [nic] : listInterfaces()).map(broadcastOf)]);
      for (const addr of targets) {
        sock.send(wing, 2222, addr);
        sock.send(wingOscQuery, 2223, addr);
        sock.send(xinfo, 10023, addr);
        sock.send(xinfo, 10024, addr);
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
