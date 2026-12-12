// Another WingSpeak, for test/instance.test.ts: tries the lock named in argv[2], prints the result,
// then holds it (argv[3] = "hold", until killed or for argv[4] ms) or quits.
import { acquireInstanceLock } from '../../src/server/instance.ts';

const [name, mode, ms] = process.argv.slice(2);
console.log(acquireInstanceLock(name!));
if (mode === 'hold') await Bun.sleep(Number(ms) || 60_000);
