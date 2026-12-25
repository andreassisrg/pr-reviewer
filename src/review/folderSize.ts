import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

/** Adds up the files below a folder without following links. Stops counting in very large ones, where it is a minimum. */
export async function folderSize(folder: string, limit = 20_000): Promise<{ bytes: number; complete: boolean }> {
  let bytes = 0;
  let left = limit;
  const folders = [folder];
  for (let next; left > 0 && (next = folders.pop()) !== undefined; ) {
    const entries = await readdir(next, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) if (entry.isDirectory()) folders.push(join(next, entry.name));
    const files = entries.filter((entry) => entry.isFile()).slice(0, left);
    left -= entries.length;
    const sizes = await Promise.all(files.map((file) => lstat(join(next, file.name)).then(({ size }) => size, () => 0)));
    bytes = sizes.reduce((sum, size) => sum + size, bytes);
  }
  return { bytes, complete: left > 0 };
}

export function describeSize({ bytes, complete }: { bytes: number; complete: boolean }): string {
  const megabytes = bytes / 1_000_000;
  const text = megabytes >= 1000 ? `${(megabytes / 1000).toFixed(1)} GB` : `${Math.max(1, Math.round(megabytes))} MB`;
  return complete ? text : `over ${text}`;
}
