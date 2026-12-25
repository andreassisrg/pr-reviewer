import { randomUUID } from 'node:crypto';
import { readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const beat = 2000;

/** Says that this process is using something, until released. A process that dies stops saying so by itself. */
export interface Lease {
  release(): Promise<void>;
}

/** Announces the use with a file of its own, so removing the file of a dead process never removes someone else's. */
export async function hold(folder: string, prefix: string): Promise<Lease & { file: string }> {
  const file = `${prefix}${process.pid}-${randomUUID()}`;
  const path = join(folder, file);
  await writeFile(path, '');
  const timer = setInterval(() => {
    const now = new Date();
    utimes(path, now, now).catch(() => undefined);
  }, beat);
  timer.unref();
  return {
    file,
    release: async () => {
      clearInterval(timer);
      await rm(path, { force: true, maxRetries: 3 }).catch(() => undefined);
    },
  };
}

/** Whether a live process, other than through `own`, announced its use. Forgets the ones that died. */
export async function isHeld(folder: string, prefix: string, own?: string): Promise<boolean> {
  for (const file of await readdir(folder)) {
    if (!file.startsWith(prefix) || file === own) continue;
    if (await isAlive(join(folder, file), Number(/^\d+/.exec(file.slice(prefix.length))?.[0]))) return true;
    await rm(join(folder, file), { force: true }).catch(() => undefined);
  }
  return false;
}

async function isAlive(path: string, pid: number): Promise<boolean> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  const beaten = async () => (await stat(path).catch(() => undefined))?.mtimeMs;
  const last = await beaten();
  if (last === undefined) return false;
  if (Math.abs(Date.now() - last) < 3 * beat) return true;
  // The number may belong to another program by now, or this computer has just woken up: wait for a sign of life.
  await delay(4 * beat);
  const next = await beaten();
  return next !== undefined && next !== last;
}

/** Runs alone among all processes that use the same folder and name. Waits for its turn. */
export async function withLock<T>(folder: string, name: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const prefix = `${name}.lock-`;
  for (;;) {
    signal?.throwIfAborted();
    if (!(await isHeld(folder, prefix))) {
      const lease = await hold(folder, prefix);
      try {
        // Everyone announces first and looks afterwards, so of two at the same time at least one gives way.
        if (!(await isHeld(folder, prefix, lease.file))) return await work();
      } finally {
        await lease.release();
      }
    }
    await delay(50 + Math.random() * 150);
  }
}
