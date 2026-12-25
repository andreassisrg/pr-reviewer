import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Dependencies } from '../../src/dependencies/dependencies';
import { findMovedLines } from '../../src/comments/movedLines';
import { git as runGit } from '../../src/git/git';
import { readRenames } from '../../src/review/checkout';
import { hold, isHeld, withLock } from '../../src/review/lease';
import { RestoreError, SessionStore, type ReviewSession, type SessionRequest } from '../../src/review/session';
import { createFixture, type Fixture, forcePush, git, openSession, push, type Push, removeFixture, write } from '../fixtures';
import { createMonorepo, linkFolder, monorepoRequest } from '../monorepo';

let fixture: Fixture;
let second: Push;
let rewritten: Push;
let storage: string;
let store: SessionStore;
let count = 0;

beforeAll(() => {
  fixture = createFixture();
  second = push(fixture);
  rewritten = forcePush(fixture);
});
afterAll(() => removeFixture(fixture));
beforeEach(() => {
  storage = join(fixture.root, `storage${count++}`);
  store = new SessionStore(storage);
});

const request = ({ headSha, baseSha }: Push = fixture): SessionRequest => ({
  clonePath: fixture.clone,
  fetchUrl: fixture.remote,
  pullRequest: {
    owner: 'octo', repo: 'demo', number: 7, title: 'Modernize', author: 'someone',
    url: 'https://github.com/octo/demo/pull/7', headSha, mergeBaseSha: baseSha,
  },
});
/** What a side shows, including files git does not know about. */
const state = ({ basePath, headPath }: ReviewSession) => [basePath, headPath].map((path) => ({
  sha: git(path, 'rev-parse', 'HEAD'), status: git(path, 'status', '--porcelain'),
  settings: readFileSync(join(path, '.vscode/settings.json'), 'utf8'), files: readdirSync(join(path, 'src')).sort(),
}));
const stored = async (session: ReviewSession) => (await store.fromWorkspaceFile(session.workspaceFile))!;
/** Runs something in the middle of an update, between fetching and replacing the files. */
const during = (hook: () => void) => async (work: () => Promise<ReviewSession>) => { hook(); await work(); };

describe('updating a session', () => {
  it('moves to new commits and back to what a fresh session would show', async () => {
    const session = await openSession(store, request());
    const { root } = session;
    for (const version of [second, rewritten, fixture]) {
      await store.update(session, request(version));
      const fresh = await openSession(new SessionStore(join(storage, `fresh-${version.headSha}`)), request(version));
      const now = await stored(session);
      expect(state(now)).toEqual(state(fresh));
      expect(now.files).toEqual(fresh.files);
      expect(now).toMatchObject({ root, workspaceFile: session.workspaceFile, pullRequest: { headSha: version.headSha, mergeBaseSha: version.baseSha } });
    }
  });

  it('leaves the clone untouched', async () => {
    const snapshot = () => [git(fixture.clone, 'status', '--porcelain', '--branch'), git(fixture.clone, 'for-each-ref'), git(fixture.clone, 'worktree', 'list')];
    const before = snapshot();
    const session = await openSession(store, request());
    await store.update(session, request(rewritten));
    expect(snapshot()).toEqual(before);
  });

  it.each([
    ['the network fails', { fetchUrl: 'missing' }],
    ['it is cancelled at the start', { signal: AbortSignal.abort() }],
  ])('keeps the previous version when %s', async (_name, overrides) => {
    const session = await openSession(store, request());
    const before = state(session);
    await expect(store.update(session, { ...request(rewritten), ...overrides })).rejects.toThrow();
    expect(state(session)).toEqual(before);
    expect(await stored(session)).toEqual(session);
  });

  it('brings the previous version back when the new one cannot be recorded', async () => {
    const session = await openSession(store, request());
    const before = state(session);
    const block = join(session.root, 'session.json.new');
    await expect(store.update(session, request(rewritten), during(() => mkdirSync(block)))).rejects.toThrow(/EISDIR|EPERM/);
    expect(state(session)).toEqual(before);
    expect(await stored(session)).toEqual(session);
    rmSync(block, { recursive: true });
    await store.update(session, request(rewritten));
    expect(git(session.headPath, 'rev-parse', 'HEAD')).toBe(rewritten.headSha);
  });

  it.skipIf(process.platform === 'win32')('restores the previous version later when that is not possible right away', async () => {
    const session = await openSession(store, request());
    const before = state(session);
    const folder = join(session.headPath, 'src');
    // The base side comes first and has already changed when this one fails.
    const both = { headSha: second.headSha, baseSha: rewritten.baseSha };
    await expect(store.update(session, request(both), during(() => chmodSync(folder, 0o555)))).rejects.toThrow(RestoreError);
    chmodSync(folder, 0o755);
    const entered = await store.enter(session);
    expect(entered?.problem).toBeUndefined();
    await entered?.lease.release();
    expect(state(session)).toEqual(before);
  });

  it('brings the previous version back when cancelled while the files change', async () => {
    const session = await openSession(store, request());
    const before = state(session);
    const controller = new AbortController();
    const cancelling = store.update(session, { ...request(rewritten), signal: controller.signal }, async (work) => {
      const working = work();
      controller.abort();
      await working;
    });
    await expect(cancelling).rejects.toThrow();
    expect(state(session)).toEqual(before);
  });

  it('repairs a session whose update was cut short, when its window opens', async () => {
    const session = await openSession(store, request());
    const before = state(session);
    writeFileSync(join(session.root, 'updating'), '');
    git(session.basePath, 'checkout', '-qf', fixture.headSha);
    writeFileSync(join(session.root, 'repo.git', 'worktrees', 'head', 'index.lock'), '');
    rmSync(join(session.headPath, 'src'), { recursive: true });
    const entered = await store.enter(session);
    expect(entered?.problem).toBeUndefined();
    expect(state(session)).toEqual(before);
    await entered?.lease.release();
  });

  it('opens an existing session as it is when the pull request moved on', async () => {
    const session = await openSession(store, request());
    expect(await openSession(store, request(second))).toEqual(session);
  });

  it('finds where files and lines went', async () => {
    const session = await openSession(store, request());
    await store.update(session, request(second));
    expect(await readRenames(session.root, fixture.headSha, second.headSha)).toEqual(new Map([['src/modern.ts', 'src/latest.ts']]));
    const [from, to] = [`${fixture.headSha}:src/modern.ts`, `${second.headSha}:src/latest.ts`];
    expect(await findMovedLines(session.root, from, to, { start: 81, end: 81 })).toEqual({ start: 86, end: 86 });
    expect(await findMovedLines(session.root, from, to, { start: 81, end: 82 })).toBeUndefined();
  });
});

describe('dependencies across updates', () => {
  let mono: Fixture;
  beforeEach(() => { mono = createMonorepo(); });
  const cleanup = () => removeFixture(mono);

  it('never writes through its links into the clone, and links the new version again', async () => {
    try {
      git(mono.remote, 'checkout', '-q', '--detach', mono.headSha);
      write(mono.remote, { 'node_modules/left/index.d.ts': 'evil', 'packages/greet/index.ts': 'export const greet = 2;\n' });
      git(mono.remote, 'add', '-Af');
      git(mono.remote, 'commit', '-qm', 'tracks a package');
      const headSha = git(mono.remote, 'rev-parse', 'HEAD');
      const session = await openSession(store, monorepoRequest(mono));
      await new Dependencies(session).reuse();
      const linked = join(session.headPath, 'node_modules', 'left', 'index.d.ts');
      const original = readFileSync(linked, 'utf8');
      const next = monorepoRequest({ ...mono, headSha });
      await store.update(session, next);
      expect(readFileSync(join(mono.clone, 'node_modules/left/index.d.ts'), 'utf8')).toBe(original);
      expect(readFileSync(linked, 'utf8')).toBe('evil');

      await store.update(session, monorepoRequest(mono));
      expect(existsSync(linked)).toBe(false);
      await new Dependencies(session).reuse();
      expect(readFileSync(linked, 'utf8')).toBe(original);
    } finally {
      cleanup();
    }
  });

  it('offers packages again when a later update asks for the ones it dropped', async () => {
    try {
      const session = await openSession(store, monorepoRequest(mono));
      const lockfile = join(session.headPath, 'tools', 'package-lock.json');
      const [current, marker] = [readFileSync(lockfile, 'utf8'), join(session.root, 'installed.json')];
      const target = (await new Dependencies(session).reuse()).missing.find(({ root }) => root.dir === 'tools')!;
      writeFileSync(marker, JSON.stringify({ 'head:javascript:tools': target.version }));
      write(join(session.headPath, 'tools', 'node_modules', 'old'), { 'index.js': '' });
      expect((await new Dependencies(session).reuse()).missing.map(({ root }) => root.dir)).not.toContain('tools');
      writeFileSync(lockfile, `${current}\n`);
      const changed = (await new Dependencies(session).reuse()).missing.find(({ root }) => root.dir === 'tools');
      expect(changed?.version).not.toBe(target.version);
      writeFileSync(lockfile, current);
      expect((await new Dependencies(session).reuse()).missing.map(({ root }) => root.dir)).toContain('tools');
    } finally {
      cleanup();
    }
  });

  it.skipIf(process.platform === 'win32')('never uses a folder of the pull request as a repository', async () => {
    try {
      const session = await openSession(store, monorepoRequest(mono));
      const [tools, ran] = [join(session.headPath, 'tools'), join(session.root, 'ran')];
      mkdirSync(join(tools, 'objects'));
      write(tools, {
        HEAD: 'ref: refs/heads/main\n', 'refs/x': '',
        config: `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n\tfsmonitor = "touch '${ran}'; false"\n`,
      });
      writeFileSync(join(session.root, 'installed.json'), JSON.stringify({ 'head:javascript:tools': 'another' }));
      await new Dependencies(session).reuse();
      expect(existsSync(ran)).toBe(false);
      await expect(runGit(['ls-files'], { cwd: tools })).rejects.toThrow(/bare repository/);
      expect(existsSync(ran)).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('continues after a git that was killed while downloading', async () => {
    const session = await openSession(store, request());
    for (const lock of ['shallow.lock', 'refs/review/head.lock']) writeFileSync(join(session.root, 'repo.git', lock), '');
    await store.update(session, request(rewritten));
    expect(git(session.headPath, 'rev-parse', 'HEAD')).toBe(rewritten.headSha);
  });

  it('drops packages installed for another lockfile', async () => {
    try {
      const session = await openSession(store, monorepoRequest(mono));
      const old = join(session.headPath, 'tools', 'node_modules', 'old');
      write(old, { 'index.js': '' });
      writeFileSync(join(session.root, 'installed.json'), JSON.stringify({ 'head:javascript:tools': 'another' }));
      const { missing } = await new Dependencies(session).reuse();
      expect(missing.map(({ root }) => root.dir)).toEqual(['tools']);
      expect(existsSync(old)).toBe(false);
    } finally {
      cleanup();
    }
  });
});

describe('finishing a review', () => {
  it('removes only the session, not what it links to', async () => {
    const session = await openSession(store, request());
    const outside = join(fixture.root, `outside${count}`);
    write(outside, { 'keep.txt': 'x' });
    linkFolder(outside, join(session.headPath, 'node_modules', 'linked'));
    write(storage, { 'unrelated.txt': 'x' });
    await store.remove(session);
    expect(readdirSync(storage)).toEqual(['unrelated.txt']);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('x');
  });

  it('removes a link in place of a session without following it', async () => {
    const outside = join(fixture.root, `outside${count}`);
    write(outside, { 'keep.txt': 'x' });
    mkdirSync(storage);
    const root = join(storage, 'octo-demo-7-0123abcd');
    symlinkSync(outside, root, 'junction');
    writeFileSync(`${root}.finished`, '');
    await store.sweep();
    expect(readdirSync(storage)).toEqual([]);
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true);
  });

  it('refuses folders that are not its own', async () => {
    const session = await openSession(store, request());
    await expect(store.remove({ ...session, root: fixture.clone })).rejects.toThrow(/not a review/);
    await expect(store.remove({ ...session, root: storage })).rejects.toThrow(/not a review/);
    await expect(store.remove({ ...session, root: join(storage, 'other') })).rejects.toThrow(/not a review/);
    expect(existsSync(session.root)).toBe(true);
  });

  it('waits for the window to close', async () => {
    const session = await openSession(store, request());
    const entered = await store.enter(session);
    expect((await store.list()).map(({ open }) => open)).toEqual([true]);
    await expect(store.remove(session)).rejects.toThrow(/open in another window/);
    await store.finish(session);
    await store.sweep();
    expect(existsSync(session.root)).toBe(true);
    await entered?.lease.release();
    await store.sweep();
    expect(readdirSync(storage)).toEqual([]);
  });

  it('keeps a finished review that is opened again', async () => {
    const session = await openSession(store, request());
    await store.finish(session);
    expect(await store.list()).toEqual([]);
    await openSession(store, request());
    await store.sweep();
    expect((await store.list()).map((review) => review.session)).toEqual([session]);
  });

  it('removes what a language server wrote after the review was removed', async () => {
    const session = await openSession(store, request());
    write(storage, { 'octo-demo-9-0123abcd/base/target/out.txt': 'x', 'unrelated/file.txt': 'x' });
    await store.sweep();
    expect(readdirSync(storage).sort()).toEqual([basename(session.root), 'unrelated'].sort());
  });

  it('leaves a review alone while it is being prepared', async () => {
    const name = 'octo-demo-9-0123abcd';
    write(storage, { [`${name}/repo/HEAD`]: 'x' });
    await withLock(storage, name, () => store.sweep());
    expect(existsSync(join(storage, name))).toBe(true);
  });

  it('completes a removal that was interrupted', async () => {
    const session = await openSession(store, request());
    write(storage, { [`${basename(session.root)}.removing-1/base/file.txt`]: 'x' });
    await store.sweep();
    expect(readdirSync(storage)).toEqual([basename(session.root)]);
  });
});

describe('taking turns', () => {
  beforeEach(() => { mkdirSync(storage); });

  it('runs one at a time and leaves nothing behind', async () => {
    let running = 0;
    let most = 0;
    await Promise.all(Array.from({ length: 6 }, () => withLock(storage, 'a', async () => {
      most = Math.max(most, ++running);
      await new Promise((done) => setTimeout(done, 20));
      running--;
    })));
    expect(most).toBe(1);
    expect(readdirSync(storage)).toEqual([]);
  });

  it('recovers from an owner that died', async () => {
    const child = spawn(process.execPath, ['-e', '']);
    await new Promise((done) => child.on('close', done));
    writeFileSync(join(storage, `a.lock-${child.pid}-x`), '');
    expect(await withLock(storage, 'a', () => Promise.resolve('done'))).toBe('done');
    expect(readdirSync(storage)).toEqual([]);
  });

  it('recovers when the number of a dead owner belongs to another program', async () => {
    writeFileSync(join(storage, `a.lock-${process.ppid}-x`), '');
    utimesSync(join(storage, `a.lock-${process.ppid}-x`), 1, 1);
    expect(await withLock(storage, 'a', () => Promise.resolve('done'))).toBe('done');
  });

  it('believes a live owner', async () => {
    const lease = await hold(storage, 'a.lock-');
    expect(await isHeld(storage, 'a.lock-')).toBe(true);
    await expect(withLock(storage, 'a', () => Promise.resolve(), AbortSignal.timeout(300))).rejects.toThrow();
    await lease.release();
    expect(await isHeld(storage, 'a.lock-')).toBe(false);
  });

  it('keeps a session whole while several processes prepare, update and remove it', async () => {
    const script = join(fixture.root, 'worker.cjs');
    await build({
      stdin: {
        contents: `import { SessionStore } from './src/review/session';
          const [storage, first, second, turn] = process.argv.slice(2);
          const store = new SessionStore(storage);
          const run = async () => {
            for (let i = 0; i < 3; i++) {
              const session = await store.prepare(JSON.parse(first));
              const entered = await store.enter(session);
              await entered?.lease.release();
              if ((i + Number(turn)) % 3 === 2) await store.remove(session);
              else await store.update(session, JSON.parse(i % 2 ? first : second)).catch((error) => { if (!/no longer exists/.test(error.message)) throw error; });
            }
          };
          run().catch((error) => { console.error(error); process.exit(1); });`,
        resolveDir: process.cwd(), loader: 'ts',
      },
      bundle: true, platform: 'node', format: 'cjs', outfile: script,
    });
    const results = await Promise.all([0, 1, 2].map((turn) => new Promise<string>((done) => {
      const child = spawn(process.execPath, [script, storage, JSON.stringify(request()), JSON.stringify(request(rewritten)), String(turn)]);
      let errors = '';
      child.stderr.on('data', (chunk) => { errors += String(chunk); });
      child.on('close', (code) => done(`${code}${errors}`));
    })));
    expect(results).toEqual(['0', '0', '0']);
    const session = await openSession(store, request());
    await store.update(session, request(second));
    expect(git(session.headPath, 'status', '--porcelain')).toBe('M .vscode/settings.json');
    expect(readdirSync(storage)).toEqual([basename(session.root)]);
  }, 60_000);
});
