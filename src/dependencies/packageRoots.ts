import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { git } from '../git/git';
import { resolveInside } from './paths';

/** A folder whose dependencies are pinned, and installed, together. */
export interface PackageRoot {
  language: 'javascript' | 'python';
  /** Relative to the repository, with forward slashes; empty for the repository itself. */
  dir: string;
  /** The files that pin the dependencies, relative to `dir`. The first one decides which tool installs them. */
  lockfiles: string[];
  /** The folders that may hold a `node_modules` filled from these lockfiles. */
  packages: string[];
}

export const javascriptLocks = ['pnpm-lock.yaml', 'yarn.lock', 'npm-shrinkwrap.json', 'package-lock.json'];
const pythonLocks = ['uv.lock', 'poetry.lock', 'Pipfile.lock'];
const requirements = /^requirements[\w.-]*\.txt$/;

export async function findPackageRoots(worktree: string): Promise<PackageRoot[]> {
  const folders = new Map<string, Set<string>>();
  for (const file of (await git(['ls-files', '-z'], { cwd: worktree })).split('\0')) {
    if (!file || file.toLowerCase().split('/').includes('node_modules')) continue;
    const dir = posix.dirname(file) === '.' ? '' : posix.dirname(file);
    let names = folders.get(dir);
    if (!names) folders.set(dir, (names = new Set()));
    names.add(posix.basename(file));
  }
  return [...javascriptRoots(folders), ...(await pythonRoot(folders, worktree))];
}

function javascriptRoots(folders: Map<string, Set<string>>): PackageRoot[] {
  const roots = new Map<string, PackageRoot>();
  for (const [dir, names] of folders) {
    const lockfiles = javascriptLocks.filter((name) => names.has(name));
    if (lockfiles.length > 0) roots.set(dir, { language: 'javascript', dir, lockfiles, packages: [dir] });
  }
  for (const [dir, names] of folders) {
    if (!names.has('package.json') || roots.has(dir)) continue;
    // A workspace package belongs to the closest lockfile above it.
    let owner = dir;
    while (owner && !roots.has(owner)) owner = parentOf(owner);
    roots.get(owner)?.packages.push(dir);
  }
  return [...roots.values()].sort(byDepth);
}

/** VS Code uses one interpreter per folder, so only the topmost Python project of each side counts. */
async function pythonRoot(folders: Map<string, Set<string>>, worktree: string): Promise<PackageRoot[]> {
  const roots: PackageRoot[] = [];
  for (const [dir, names] of folders) {
    let lockfiles = pythonLocks.filter((name) => names.has(name));
    const direct = [...names].filter((name) => requirements.test(name)).sort();
    if (lockfiles.length === 0 && direct.length > 0) {
      // Files in a requirements folder are usually included by the ones next to it.
      const included = [...(folders.get(posix.join(dir, 'requirements')) ?? [])].filter((name) => /^[\w.-]+\.txt$/.test(name));
      lockfiles = [...direct, ...included.sort().map((name) => `requirements/${name}`)];
    }
    if (lockfiles.length > 0) roots.push({ language: 'python', dir, lockfiles, packages: [] });
  }
  const [first] = roots.sort(byDepth);
  if (first) return [first];
  return (await isPythonProject(folders.get(''), worktree)) ? [{ language: 'python', dir: '', lockfiles: [], packages: [] }] : [];
}

async function isPythonProject(names: Set<string> | undefined, worktree: string): Promise<boolean> {
  if (names?.has('setup.py')) return true;
  if (!names?.has('pyproject.toml')) return false;
  // Many repositories only keep tool settings in this file.
  return /^\s*\[(project|build-system|tool\.poetry)\]/m.test(await readFile(join(worktree, 'pyproject.toml'), 'utf8'));
}

function byDepth(a: PackageRoot, b: PackageRoot): number {
  const depth = ({ dir }: PackageRoot) => (dir ? dir.split('/').length : 0);
  return depth(a) - depth(b) || (a.dir < b.dir ? -1 : 1);
}

export function parentOf(dir: string): string {
  return dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
}

/** Identifies the pinned dependencies, or `undefined` when nothing pins them or a file is missing. */
export async function fingerprint(repository: string, { dir, lockfiles }: PackageRoot): Promise<string | undefined> {
  if (lockfiles.length === 0) return undefined;
  const hash = createHash('sha256');
  for (const name of lockfiles) {
    const path = await resolveInside(repository, join(dir, name));
    const content = path && (await readFile(path, 'utf8').catch(() => undefined));
    if (content === undefined) return undefined;
    hash.update(JSON.stringify([name, content.replaceAll('\r\n', '\n')]));
  }
  return hash.digest('hex');
}
