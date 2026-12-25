import { rm } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { unlinkNodeModules } from '../dependencies/nodeModules';
import { javascriptLocks } from '../dependencies/packageRoots';
import { git } from '../git/git';
import type { PullRequest } from '../github/client';
import { removeSettings, separateMavenProjects } from '../languages/maven';
import { parseBinaryPaths, parseNameStatus, type ChangedFile } from './changedFiles';
import type { Side } from './sideMap';

export type Versions = Pick<PullRequest, 'headSha' | 'mergeBaseSha'>;

export const shaOf = ({ headSha, mergeBaseSha }: Versions, side: Side) => (side === 'base' ? mergeBaseSha : headSha);

/** Runs git in the repository of a session, without hooks. */
export function sessionGit(root: string, signal?: AbortSignal) {
  return (args: string[], { cwd = join(root, 'repo.git'), env }: { cwd?: string; env?: Record<string, string> } = {}) =>
    git(['-c', `core.hooksPath=${join(root, 'no-hooks')}`, '-c', 'submodule.recurse=false', ...args], { cwd, signal, env });
}

type SessionGit = ReturnType<typeof sessionGit>;

export async function fetchVersions(run: SessionGit, { headSha, mergeBaseSha }: Versions, fetchUrl: string, env?: Record<string, string>): Promise<void> {
  await run(
    ['fetch', '--quiet', '--depth=1', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--end-of-options',
      fetchUrl, `+${headSha}:refs/review/head`, `+${mergeBaseSha}:refs/review/base`],
    { env },
  );
}

export async function readChangedFiles(run: SessionGit, { headSha, mergeBaseSha }: Versions): Promise<ChangedFile[]> {
  const files = parseNameStatus(await run(['diff', '--name-status', '-z', '--find-renames', mergeBaseSha, headSha]));
  const binary = parseBinaryPaths(
    await run(['diff', '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--find-renames', mergeBaseSha, headSha]));
  for (const file of files) if (binary.has(file.path)) file.binary = true;
  return files;
}

/** Where the files of one version went in another one. */
export async function readRenames(root: string, from: string, to: string): Promise<Map<string, string>> {
  if (from === to) return new Map();
  const files = parseNameStatus(await sessionGit(root)(['diff', '--name-status', '-z', '--find-renames', '--diff-filter=R', from, to]));
  return new Map(files.map(({ path, previousPath }) => [previousPath ?? path, path]));
}

/** Replaces everything the review shows on one side. Never interrupted halfway: git would leave its own locks behind. */
export async function checkOut(root: string, side: Side, sha: string): Promise<void> {
  const worktree = join(root, side);
  const run = sessionGit(root);
  // Left by a git that was killed. Whoever calls this is alone in the session.
  await rm(join(root, 'repo.git', 'worktrees', side, 'index.lock'), { force: true });
  // The new version may track a file where a link leads into the clone, and git could follow it.
  for (const dir of await packageFolders(run, worktree)) await unlinkNodeModules(worktree, dir);
  await removeSettings(worktree);
  await run(['checkout', '--quiet', '--force', '--detach', sha], { cwd: worktree });
  await separateMavenProjects(worktree, side);
}

async function packageFolders(run: SessionGit, worktree: string): Promise<string[]> {
  const names = ['package.json', ...javascriptLocks].map((name) => `:(glob)**/${name}`);
  const files = (await run(['ls-files', '-z', '--', ...names], { cwd: worktree })).split('\0').filter(Boolean);
  return [...new Set(files.map((file) => posix.dirname(file)))];
}
