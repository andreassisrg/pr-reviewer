import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { git } from '../git/git';
import type { PullRequest } from '../github/client';
import { separateMavenProjects } from '../languages/maven';
import { parseBinaryPaths, parseNameStatus, type ChangedFile } from './changedFiles';

export interface ReviewSession {
  root: string;
  basePath: string;
  headPath: string;
  workspaceFile: string;
  /** The user's clone, only ever read from. */
  clonePath: string;
  pullRequest: PullRequest;
  files: ChangedFile[];
}

export interface SessionRequest {
  clonePath: string;
  fetchUrl: string;
  pullRequest: PullRequest;
  /** Extra environment for the fetch, used for credentials. */
  fetchEnv?: Record<string, string>;
  signal?: AbortSignal;
}

type StoredSession = Pick<ReviewSession, 'clonePath' | 'pullRequest' | 'files'>;

/**
 * Prepares and finds review sessions. Each one is a folder holding its own bare repository and two
 * worktrees, so the user's clone gains no refs, worktrees or configuration.
 */
export class SessionStore {
  private readonly preparing = new Map<string, Promise<ReviewSession>>();

  constructor(private readonly storagePath: string) {}

  async prepare(request: SessionRequest): Promise<ReviewSession> {
    await mkdir(this.storagePath, { recursive: true });
    // Language servers answer with real paths, so the session must be opened through its own.
    const root = join(await canonical(this.storagePath), await sessionName(request));
    let pending = this.preparing.get(root);
    if (!pending) {
      pending = this.load(root)
        .then((existing) => existing ?? create(root, request))
        .finally(() => this.preparing.delete(root));
      this.preparing.set(root, pending);
    }
    return pending;
  }

  async fromWorkspaceFile(workspaceFile: string): Promise<ReviewSession | undefined> {
    const root = dirname(workspaceFile);
    // Case and symlinks may differ between the path VS Code reports and the one we stored.
    const [parent, storage] = await Promise.all([canonical(dirname(root)), canonical(this.storagePath)]);
    if (relative(storage, parent) !== '') return undefined;
    return this.load(root);
  }

  private async load(root: string): Promise<ReviewSession | undefined> {
    try {
      const stored = JSON.parse(await readFile(join(root, 'session.json'), 'utf8')) as StoredSession;
      return describeSession(root, stored);
    } catch {
      return undefined;
    }
  }
}

function describeSession(root: string, { clonePath, pullRequest, files }: StoredSession): ReviewSession {
  return {
    root,
    basePath: join(root, 'base'),
    headPath: join(root, 'head'),
    workspaceFile: join(root, `PR ${pullRequest.number} - ${pullRequest.repo}.code-workspace`),
    clonePath,
    pullRequest,
    files,
  };
}

async function sessionName({ clonePath, pullRequest: { owner, repo, number } }: SessionRequest): Promise<string> {
  if (![owner, repo].every((name) => /^[\w.-]+$/.test(name) && !/^\.+$/.test(name)) || !Number.isSafeInteger(number) || number < 1) {
    throw new Error('This is not a valid GitHub repository or pull request number.');
  }
  const clone = createHash('sha256').update(await canonical(clonePath)).digest('hex').slice(0, 8);
  return `${owner}-${repo}-${number}-${clone}`.toLowerCase();
}

async function create(root: string, request: SessionRequest): Promise<ReviewSession> {
  const { clonePath, fetchUrl, pullRequest, fetchEnv, signal } = request;
  const { headSha, mergeBaseSha } = pullRequest;
  const repository = join(root, 'repo.git');
  const noHooks = ['-c', `core.hooksPath=${join(root, 'no-hooks')}`];
  const run = (args: string[], env?: Record<string, string>) =>
    git([...noHooks, ...args], { cwd: repository, signal, env });

  await rm(root, { recursive: true, force: true });
  try {
    signal?.throwIfAborted();
    await mkdir(join(root, 'no-hooks'), { recursive: true });
    await git([...noHooks, 'init', '--quiet', '--bare', '--template=', repository], { cwd: root, signal });
    // A pull request is untrusted: a symlink in it could expose files from outside the review.
    await run(['config', 'core.symlinks', 'false']);
    await run(['config', 'core.longpaths', 'true']);
    await borrowObjects(clonePath, repository, signal);
    await run(
      ['fetch', '--quiet', '--depth=1', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--end-of-options',
        fetchUrl, `+${headSha}:refs/review/head`, `+${mergeBaseSha}:refs/review/base`],
      fetchEnv,
    );
    await run(['worktree', 'add', '--quiet', '--detach', join(root, 'base'), mergeBaseSha]);
    await run(['worktree', 'add', '--quiet', '--detach', join(root, 'head'), headSha]);
    const files = parseNameStatus(await run(['diff', '--name-status', '-z', '--find-renames', mergeBaseSha, headSha]));
    await separateMavenProjects(join(root, 'base'), 'base', signal);
    await separateMavenProjects(join(root, 'head'), 'head', signal);
    const binary = parseBinaryPaths(
      await run(['diff', '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--find-renames', mergeBaseSha, headSha]));
    for (const file of files) if (binary.has(file.path)) file.binary = true;

    const stored: StoredSession = { clonePath, pullRequest, files };
    const session = describeSession(root, stored);
    await writeFile(session.workspaceFile, JSON.stringify(workspaceContents(pullRequest), null, 2));
    // Written last: a session without it is incomplete and gets rebuilt.
    await writeFile(join(root, 'session.json'), JSON.stringify(stored));
    return session;
  } catch (error) {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
    throw error;
  }
}

/** Lets the review repository read the clone's objects instead of downloading them again. */
async function borrowObjects(clonePath: string, repository: string, signal?: AbortSignal): Promise<void> {
  const inClone = async (...args: string[]) => (await git(args, { cwd: clonePath, signal })).trim();
  const common = resolve(clonePath, await inClone('rev-parse', '--git-common-dir'));
  // Shallow and partial clones lack objects git would assume are there.
  const shallow = await exists(join(common, 'shallow'));
  const partial = await inClone('config', '--get-regexp', '^remote\\..*\\.promisor$').catch(() => '');
  if (shallow || partial) return;
  await mkdir(join(repository, 'objects', 'info'), { recursive: true });
  await writeFile(join(repository, 'objects', 'info', 'alternates'), `${join(common, 'objects')}\n`);
}

function workspaceContents({ number }: PullRequest) {
  return {
    folders: [
      { path: 'head', name: `PR #${number}` },
      { path: 'base', name: 'Base' },
    ],
    settings: {
      'files.readonlyInclude': { '**': true },
      'git.enabled': false,
      'diffEditor.renderSideBySide': true,
      'diffEditor.useInlineViewWhenSpaceIsLimited': false,
      'diffEditor.hideUnchangedRegions.enabled': false,
      'diffEditor.ignoreTrimWhitespace': false,
    },
  };
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

async function canonical(path: string): Promise<string> {
  return realpath(path).catch(() => resolve(path));
}
