import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { isInside, resolveInside } from './paths';

const marker = '.pr-reviewer';
// Executables and caches are of no use to code navigation, and tools may write to them.
const ignored = new Set(['.bin', '.cache', '.pnpm', '.store', '.vite', '.vite-temp', marker]);

export interface LinkRequest {
  clonePath: string;
  worktree: string;
  /** The folder that holds `node_modules`, relative to both. */
  dir: string;
  /** Changes when the links have to be rebuilt. */
  version: string;
  /** A folder of the session, on the same disk as the worktree. */
  scratch: string;
}

/**
 * Builds a `node_modules` whose entries link to the packages installed in the clone. Packages of the
 * repository itself link to the worktree, so that they resolve to the version under review.
 *
 * Installed packages resolve their own imports from the clone. One that depends on a package of the
 * repository therefore still sees the clone's version of it.
 */
export async function linkNodeModules(request: LinkRequest): Promise<'missing' | 'unchanged' | 'linked'> {
  const { clonePath, worktree, dir, scratch } = request;
  const source = await resolveInside(clonePath, join(dir, 'node_modules'));
  const parent = await resolveInside(worktree, dir);
  if (!source || !parent) return 'missing';
  const target = join(parent, 'node_modules');
  const version = `${request.version} ${(await stat(source)).mtimeMs}`;
  const current = await readFile(join(target, marker), 'utf8').catch(() => undefined);
  if (current === version) return 'unchanged';
  // Without the marker it was not created here: the repository tracks it, or it was installed.
  if (current === undefined && (await stat(target).catch(() => undefined))) return 'unchanged';

  await mkdir(scratch, { recursive: true });
  const partial = await mkdtemp(join(scratch, 'links-'));
  try {
    const clone = await realpath(clonePath);
    const { found, linked } = await linkEntries(source, partial, clone, worktree);
    if (found > 0 && linked === 0) return 'missing';
    await writeFile(join(partial, marker), version);
    await rm(target, { recursive: true, force: true });
    await rename(partial, target);
    return 'linked';
  } finally {
    await rm(partial, { recursive: true, force: true });
  }
}

async function linkEntries(source: string, target: string, clone: string, worktree: string) {
  let found = 0;
  let linked = 0;
  await Promise.all((await readdir(source, { withFileTypes: true })).map(async (entry) => {
    if (ignored.has(entry.name) || entry.isFile()) return;
    const path = join(source, entry.name);
    if (entry.name.startsWith('@') && entry.isDirectory()) {
      await mkdir(join(target, entry.name));
      const scope = await linkEntries(path, join(target, entry.name), clone, worktree);
      found += scope.found;
      linked += scope.linked;
      return;
    }
    found++;
    const real = entry.isSymbolicLink() ? await realpath(path).catch(() => undefined) : path;
    if (!real || !isInside(clone, real)) return;
    const location = relative(clone, real);
    const destination = location.split(sep).includes('node_modules') ? real : await resolveInside(worktree, location);
    if (!destination || !(await stat(destination)).isDirectory()) return;
    // Windows needs no special permission for junctions. Other systems ignore the type.
    await symlink(destination, join(target, entry.name), 'junction');
    linked++;
  }));
  return { found, linked };
}

/** Removes the links, never what they point to. Leaves any other `node_modules` alone. */
export async function unlinkNodeModules(worktree: string, dir: string): Promise<void> {
  const parent = await resolveInside(worktree, dir);
  if (!parent) return;
  const target = join(parent, 'node_modules');
  if (await stat(join(target, marker)).catch(() => undefined)) await rm(target, { recursive: true, force: true });
}
