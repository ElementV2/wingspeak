import { afterEach, describe, expect, test } from 'bun:test';
import { acquireInstanceLock, instanceLockName, releaseInstanceLock, waitForInstance } from '../src/server/instance.ts';
import { closeHandle, openProcess, processEnded } from '../src/server/win32.ts';

// Two WingSpeak at once both drive the console and both write wingspeak.json: the second must see
// the first however slow it is, and a crashed one must not block the next start.

const child = new URL('./fixtures/instance-child.ts', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const windows = process.platform === 'win32';
const uniqueName = () => instanceLockName(`C:/test/wingspeak-${crypto.randomUUID()}`);

/** Starts another process trying the lock; resolves with its answer once it gave it. */
async function other(name: string, hold = false, holdMs = 60_000) {
  const proc = Bun.spawn([process.execPath, child, name, hold ? 'hold' : 'try', String(holdMs)], { stdout: 'pipe', stderr: 'inherit' });
  const reader = proc.stdout.getReader();
  let text = '';
  while (!text.includes('\n')) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  return { proc, answer: text.trim() };
}

afterEach(() => releaseInstanceLock());

describe('instance lock name', () => {
  test('one per data folder, however the folder is written', () => {
    const a = instanceLockName('C:\\Users\\X\\AppData\\Roaming\\WingSpeak');
    expect(a).toMatch(/^Local\\WingSpeak-[0-9a-f]{16}$/); // one backslash only: the namespace's
    expect(instanceLockName('c:\\users\\x\\appdata\\roaming\\wingspeak\\')).toBe(a);
    expect(instanceLockName('C:\\Users\\X\\AppData\\Roaming\\WingSpeak-dev')).not.toBe(a);
  });

  test.if(!windows)('no lock outside Windows: starts as before', () => {
    expect(acquireInstanceLock(uniqueName())).toBe('unavailable');
  });
});

describe.if(windows)('instance lock', () => {
  test('a second process is refused while the first one holds it', async () => {
    const name = uniqueName();
    expect(acquireInstanceLock(name)).toBe('acquired');
    expect(acquireInstanceLock(name)).toBe('acquired'); // asking again in the same process: still ours
    const second = await other(name);
    expect(second.answer).toBe('busy');
    await second.proc.exited;
  });

  test('released, or its holder killed (a crash), the next one gets it', async () => {
    const name = uniqueName();
    const first = await other(name, true);
    expect(first.answer).toBe('acquired');
    expect(acquireInstanceLock(name)).toBe('busy');
    first.proc.kill(); // TerminateProcess: no clean-up code runs, as in a crash
    await first.proc.exited;
    expect(acquireInstanceLock(name)).toBe('acquired');
    releaseInstanceLock();
    const next = await other(name);
    expect(next.answer).toBe('acquired');
  });

  test('a slow instance is waited for and shown, never run beside', async () => {
    const name = uniqueName();
    const first = await other(name, true);
    let asked = 0;
    // The first one answers only on the third try (still starting): the second shows it, then stops.
    const mine = await waitForInstance(name, async () => ++asked >= 3, 5000, 50);
    expect(mine).toBe(false);
    expect(asked).toBe(3);
    expect(acquireInstanceLock(name)).toBe('busy');
    first.proc.kill();
    await first.proc.exited;
  });

  test('an instance quitting (update, restart) hands the lock over', async () => {
    const name = uniqueName();
    const first = await other(name, true, 600); // quits by itself 0.6 s later
    expect(first.answer).toBe('acquired');
    const t = Date.now();
    expect(await waitForInstance(name, async () => false, 10_000, 50)).toBe(true);
    expect(Date.now() - t).toBeLessThan(5000);
    await first.proc.exited;
  });

  test('never shown and never free: gives up after the wait', async () => {
    const name = uniqueName();
    const first = await other(name, true);
    const t = Date.now();
    expect(await waitForInstance(name, async () => false, 300, 50)).toBe(false);
    expect(Date.now() - t).toBeGreaterThanOrEqual(300);
    first.proc.kill();
    await first.proc.exited;
  });
});

describe.if(windows)('server watched by the launcher window', () => {
  test('a killed process is seen as ended', async () => {
    const proc = Bun.spawn([process.execPath, '-e', 'await Bun.sleep(60000)']);
    const handle = openProcess(proc.pid)!;
    expect(handle).toBeTruthy();
    expect(processEnded(handle)).toBe(false);
    proc.kill();
    await proc.exited;
    expect(processEnded(handle)).toBe(true);
    closeHandle(handle);
  });

  test('no process with that id: nothing to watch', () => {
    expect(openProcess(0x7ffffff0)).toBeNull();
  });
});
