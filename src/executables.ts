import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';

/** Looks only in PATH: Windows would try the current folder first, which belongs to the pull request. */
export async function findExecutable(name: string): Promise<string | undefined> {
  const names = process.platform === 'win32' && !/\.\w+$/.test(name) ? ['.exe', '.cmd', '.bat'].map((extension) => name + extension) : [name];
  const folders = isAbsolute(name) ? [''] : (process.env['PATH'] ?? '').split(delimiter).filter((folder) => isAbsolute(folder));
  for (const folder of folders) {
    for (const candidate of names) {
      const path = folder ? join(folder, candidate) : candidate;
      const usable = await access(path, constants.X_OK).then(async () => (await stat(path)).isFile()).catch(() => false);
      if (usable) return path;
    }
  }
  return undefined;
}
