import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { git } from '../git/git';
import type { PullRequest } from '../github/client';
import type { ChangedFile } from './changedFiles';
import { checkOut, fetchVersions, readAmbiguousFiles, readChangedFiles, sessionGit, shaOf } from './checkout';
import { reviewSettings } from './folderSettings';
import { hold, isHeld, withLock, type Lease } from './lease';
import type { Side } from './sideMap';

export interface ReviewSession {
  root: string;
  basePath: string;
  headPath: string;
  workspaceFile: string;
  /** The user's clone, only ever read from. */
  clonePath: string;
  pullRequest: PullRequest;
  files: ChangedFile[];
  /** Files that this computer cannot tell apart by name. What is on disk may belong to another one. */
  ambiguous: Record<Side, string[]>;
}

export interface UpdateRequest {
  fetchUrl: string;
  pullRequest: PullRequest;
  /** Extra environment for the fetch, used for credentials. */
  fetchEnv?: Record<string, string>;
  signal?: AbortSignal;
}

export interface SessionRequest extends UpdateRequest {
  clonePath: string;
}

export interface StoredReview {
  session: ReviewSession;
  /** Whether a window is showing it. */
  open: boolean;
}

/** The previous version could not be brought back after a failed update. */
export class RestoreError extends Error {
  constructor(cause: unknown, problem: unknown) {
    super(`The review was left halfway through an update (${messageOf(cause)}) and could not be restored (${messageOf(problem)}). ` +
      'Update it again, or reload this window.');
    this.name = 'RestoreError';
  }
}

type StoredSession = Pick<ReviewSession, 'clonePath' | 'pullRequest' | 'files' | 'ambiguous'>;

const sides = ['base', 'head'] as const;
/** Present in a session while its versions are being replaced, and until they are checked out for the first time. */
const updatingFile = 'updating';
/** Present once the user agreed to open the session in a trusted window. */
const trustedFile = 'trusted';
const finished = '.finished';
const removing = '.removing-';

/**
 * Prepares and finds review sessions. Each one is a folder holding its own bare repository and two
 * worktrees, so the user's clone gains no refs, worktrees or configuration.
 */
export class SessionStore {
  private readonly preparing = new Map<string, { session: Promise<ReviewSession>; signal?: AbortSignal }>();

  constructor(readonly storagePath: string) {}

  /** Gets everything ready except the files, which `enter` checks out once the window may have them. */
  async prepare(request: SessionRequest): Promise<ReviewSession> {
    await mkdir(this.storagePath, { recursive: true });
    // Language servers answer with real paths, so the session must be opened through its own.
    const storage = await canonical(this.storagePath);
    const name = await sessionName(request);
    const root = join(storage, name);
    let pending = this.preparing.get(root);
    if (!pending || pending.signal?.aborted) {
      const session = withLock(storage, name, async () => {
        await rm(root + finished, { force: true });
        return (await this.load(root)) ?? create(root, request);
      }, request.signal).finally(() => { if (this.preparing.get(root)?.session === session) this.preparing.delete(root); });
      pending = { session, signal: request.signal };
      this.preparing.set(root, pending);
    }
    return pending.session;
  }

  async fromWorkspaceFile(workspaceFile: string): Promise<ReviewSession | undefined> {
    const root = dirname(workspaceFile);
    // Case and symlinks may differ between the path VS Code reports and the one we stored.
    const [parent, storage] = await Promise.all([canonical(dirname(root)), canonical(this.storagePath)]);
    if (relative(storage, parent) !== '') return undefined;
    return this.load(root);
  }

  /** Marks the session as open in this window, which keeps it from being removed, and checks out its files when that was not done or was cut short. */
  async enter({ root }: ReviewSession): Promise<{ session: ReviewSession; lease: Lease; problem?: unknown } | undefined> {
    return withLock(dirname(root), basename(root), async () => {
      const session = await this.load(root);
      if (!session) return undefined;
      await rm(root + finished, { force: true });
      const lease = await hold(dirname(root), openPrefix(root));
      const problem = await restore(session).then(() => undefined, (error: unknown) => error);
      return { session, lease, problem };
    });
  }

  async isTrusted({ root }: ReviewSession): Promise<boolean> {
    return exists(join(root, trustedFile));
  }

  async trust({ root }: ReviewSession): Promise<void> {
    await writeFile(join(root, trustedFile), '');
  }

  /**
   * Moves a session to other commits. Everything that depends on the network happens before the files are touched, and
   * a failure afterwards brings the previous version back. `switching` runs around that second part.
   */
  async update(
    { root }: ReviewSession, { pullRequest, fetchUrl, fetchEnv, signal }: UpdateRequest,
    switching: (work: () => Promise<ReviewSession>) => Promise<void> = async (work) => { await work(); },
  ): Promise<void> {
    await withLock(dirname(root), basename(root), async () => {
      const current = await this.load(root);
      if (!current) throw new Error('This review no longer exists on disk. Open the pull request again.');
      const run = sessionGit(root, signal);
      await fetchVersions(root, run, pullRequest, fetchUrl, fetchEnv);
      const [files, ambiguous] = [await readChangedFiles(run, pullRequest), await readAmbiguousFiles(run, pullRequest)];
      const stored: StoredSession = { clonePath: current.clonePath, pullRequest, files, ambiguous };
      await switching(async () => {
        signal?.throwIfAborted();
        // Left by an update that could not be undone, when both sides are in an unknown state.
        const unknown = await exists(join(root, updatingFile));
        await writeFile(join(root, updatingFile), '');
        try {
          for (const side of sides) {
            if (unknown || shaOf(pullRequest, side) !== shaOf(current.pullRequest, side)) await checkOut(root, side, shaOf(pullRequest, side));
            signal?.throwIfAborted();
          }
          await store(root, stored);
        } catch (error) {
          await restore(current).catch((problem: unknown) => { throw new RestoreError(error, problem); });
          throw error;
        }
        // Staying behind only costs another checkout the next time.
        await rm(join(root, updatingFile), { force: true }).catch(() => undefined);
        return describeSession(root, stored);
      });
    }, signal);
  }

  /** The reviews on this computer that were not finished. */
  async list(): Promise<StoredReview[]> {
    const storage = await canonical(this.storagePath);
    const names = await readdir(storage).catch((): string[] => []);
    const reviews = await Promise.all(names.filter((name) => isSessionName(name) && !names.includes(name + finished)).map(async (name) => {
      const session = await this.load(join(storage, name));
      return session && { session, open: await isHeld(storage, openPrefix(name)) };
    }));
    return reviews.filter((review) => review !== undefined);
  }

  /** Has the session removed as soon as no window shows it. */
  async finish({ root }: Pick<ReviewSession, 'root'>): Promise<void> {
    await writeFile(root + finished, '');
  }

  async keep({ root }: ReviewSession): Promise<void> {
    await rm(root + finished, { force: true });
  }

  /** Removes a session, and nothing it links to. Files still in use are left for `sweep`. */
  async remove({ root }: ReviewSession): Promise<void> {
    const name = basename(root);
    const storage = await canonical(this.storagePath);
    if (relative(storage, await canonical(dirname(root))) !== '' || !isSessionName(name)) throw new Error('This is not a review.');
    await withLock(storage, name, async () => {
      if (await isHeld(storage, openPrefix(name))) throw new Error('This review is open in another window. Finish it there, or close that window first.');
      await this.finish({ root });
    });
    await this.sweep();
  }

  /** Removes the finished sessions that no window shows, and what earlier removals or language servers that ended later left behind. */
  async sweep(): Promise<void> {
    const storage = await canonical(this.storagePath);
    const names = await readdir(storage).catch((): string[] => []);
    for (const name of [...names]) {
      // Without this file nothing can open it. While it is being prepared, someone has the lock.
      const isRest = async () => !(await exists(join(storage, name, 'session.json')));
      if (!isSessionName(name) || !(await isRest()) || (await isHeld(storage, `${name}.lock-`))) continue;
      await withLock(storage, name, async () => { if (await isRest()) await this.finish({ root: join(storage, name) }); });
      names.push(name + finished);
    }
    await Promise.all(names.map(async (entry) => {
      const name = entry.slice(0, -finished.length);
      if (!entry.endsWith(finished) || !isSessionName(name)) return;
      const root = join(storage, name);
      if (await isHeld(storage, openPrefix(name))) return;
      await withLock(storage, name, async () => {
        // Opened again meanwhile, or still open.
        if (!(await exists(root + finished)) || (await isHeld(storage, openPrefix(name)))) return;
        try {
          // At once, so that nobody finds half a session. On Windows this fails while a program uses its files.
          if (await exists(root)) await rename(root, `${root}${removing}${randomUUID()}`);
          await rm(root + finished, { force: true });
        } catch {
          // Tried again later.
        }
      });
    }));
    for (const entry of await readdir(storage).catch((): string[] => [])) {
      const at = entry.indexOf(removing);
      if (at < 0 || !isSessionName(entry.slice(0, at))) continue;
      // Never follows links: they are removed themselves.
      await rm(join(storage, entry), { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    }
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

/** Goes back to what the session says it shows, when an update was interrupted. */
async function restore({ root, pullRequest }: ReviewSession): Promise<void> {
  if (!(await exists(join(root, updatingFile)))) return;
  for (const side of sides) await checkOut(root, side, shaOf(pullRequest, side));
  await rm(join(root, updatingFile), { force: true });
}

/** Written in one step, because it decides which version the session shows. */
async function store(root: string, stored: StoredSession): Promise<void> {
  const partial = join(root, 'session.json.new');
  await writeFile(partial, JSON.stringify(stored));
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(partial, join(root, 'session.json'));
    } catch (error) {
      // Windows refuses while another program, such as an antivirus, reads the file.
      if (attempt === 5) throw error;
      await delay(100 * attempt);
    }
  }
}

const openPrefix = (root: string) => `${basename(root)}.open-`;

function isSessionName(name: string): boolean {
  return /^[\w.-]+-\d+-[0-9a-f]{8}$/.test(name);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describeSession(root: string, { clonePath, pullRequest, files, ambiguous = { base: [], head: [] } }: StoredSession): ReviewSession {
  return {
    root,
    basePath: join(root, 'base'),
    headPath: join(root, 'head'),
    workspaceFile: join(root, `PR ${pullRequest.number} - ${pullRequest.repo}.code-workspace`),
    clonePath,
    pullRequest,
    files,
    ambiguous,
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
  const repository = join(root, 'repo.git');
  const run = sessionGit(root, signal);

  await rm(root, { recursive: true, force: true });
  try {
    signal?.throwIfAborted();
    await mkdir(join(root, 'no-hooks'), { recursive: true });
    await run(['init', '--quiet', '--bare', '--template=', repository], { cwd: root });
    // A pull request is untrusted: a symlink in it could expose files from outside the review.
    await run(['config', 'core.symlinks', 'false']);
    await run(['config', 'core.longpaths', 'true']);
    await borrowObjects(clonePath, repository, signal);
    await fetchVersions(root, run, pullRequest, fetchUrl, fetchEnv);
    for (const side of sides) await run(['worktree', 'add', '--quiet', '--detach', '--no-checkout', join(root, side), shaOf(pullRequest, side)]);
    await writeFile(join(root, updatingFile), '');
    const [files, ambiguous] = [await readChangedFiles(run, pullRequest), await readAmbiguousFiles(run, pullRequest)];

    const stored: StoredSession = { clonePath, pullRequest, files, ambiguous };
    const session = describeSession(root, stored);
    await writeFile(session.workspaceFile, JSON.stringify(workspaceContents(pullRequest), null, 2));
    // Written last: a session without it is incomplete and gets rebuilt.
    await store(root, stored);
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
    settings: reviewSettings,
  };
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

async function canonical(path: string): Promise<string> {
  return realpath(path).catch(() => resolve(path));
}
