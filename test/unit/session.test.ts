import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { git as runGit } from '../../src/git/git';
import { redact, withoutImages, withoutLinks } from '../../src/redact';
import { findAmbiguous } from '../../src/review/checkout';
import { reviewSettings } from '../../src/review/folderSettings';
import { SessionStore, type SessionRequest } from '../../src/review/session';
import { committedSettings, createFixture, type Fixture, git, openSession, removeFixture, write } from '../fixtures';

let fixture: Fixture;
let storage: string;
let store: SessionStore;
let count = 0;

beforeAll(() => { fixture = createFixture(); });
afterAll(() => removeFixture(fixture));
beforeEach(() => {
  storage = join(fixture.root, `storage${count++}`);
  store = new SessionStore(storage);
});

const leftovers = () => (existsSync(storage) ? readdirSync(storage) : []);

const request = (overrides: Partial<SessionRequest> = {}): SessionRequest => ({
  clonePath: fixture.clone,
  fetchUrl: fixture.remote,
  pullRequest: {
    owner: 'octo', repo: 'demo', number: 7, title: 'Modernize', author: 'someone',
    url: 'https://github.com/octo/demo/pull/7', headSha: fixture.headSha, mergeBaseSha: fixture.baseSha,
  },
  ...overrides,
});

function snapshot(clone: string) {
  return {
    status: git(clone, 'status', '--porcelain=v1', '--branch'),
    refs: git(clone, 'for-each-ref'),
    worktrees: git(clone, 'worktree', 'list'),
    config: readFileSync(join(clone, '.git/config'), 'utf8'),
    index: readFileSync(join(clone, '.git/index')).toString('hex'),
    shallow: existsSync(join(clone, '.git/shallow')) ? readFileSync(join(clone, '.git/shallow'), 'utf8') : undefined,
  };
}

describe('preparing a review session', () => {
  it('checks out the merge base and the head side by side', async () => {
    const session = await openSession(store, request());
    expect(git(session.basePath, 'rev-parse', 'HEAD')).toBe(fixture.baseSha);
    expect(git(session.headPath, 'rev-parse', 'HEAD')).toBe(fixture.headSha);
    expect(existsSync(join(session.basePath, 'src/legacy.ts'))).toBe(true);
    expect(existsSync(join(session.headPath, 'src/legacy.ts'))).toBe(false);
    expect(existsSync(join(session.basePath, 'later.txt'))).toBe(false);
  });

  it('lists added, deleted, modified and renamed files', async () => {
    const { files } = await openSession(store, request());
    expect(files).toEqual([
      { status: 'renamed', path: 'src/after.ts', previousPath: 'src/before.ts' },
      { status: 'deleted', path: 'src/legacy.ts' },
      { status: 'modified', path: 'src/main.ts' },
      { status: 'added', path: 'src/modern.ts' },
    ]);
  });

  it("leaves the user's clone untouched, including uncommitted work", async () => {
    write(fixture.clone, { 'src/shared.ts': 'work in progress\n', 'untracked.txt': 'x' });
    const before = snapshot(fixture.clone);
    await openSession(store, request());
    expect(snapshot(fixture.clone)).toEqual(before);
    expect(readFileSync(join(fixture.clone, 'src/shared.ts'), 'utf8')).toBe('work in progress\n');
    git(fixture.clone, 'checkout', '-q', '.');
  });

  it('works from a shallow clone without deepening it', async () => {
    const shallow = join(fixture.root, 'shallow');
    git(fixture.root, 'clone', '-q', '--depth=1', `file://${fixture.remote}`, shallow);
    const before = snapshot(shallow);
    const session = await openSession(store, request({ clonePath: shallow }));
    expect(existsSync(join(session.headPath, 'src/modern.ts'))).toBe(true);
    expect(existsSync(join(session.basePath, 'src/legacy.ts'))).toBe(true);
    expect(before.shallow).toBeDefined();
    expect(snapshot(shallow)).toEqual(before);
  });

  it.skipIf(process.platform === 'win32')('never runs git hooks', async () => {
    const marker = join(fixture.root, 'hook-ran');
    const hooks = join(fixture.root, 'hooks');
    mkdirSync(hooks);
    writeFileSync(join(hooks, 'post-checkout'), `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(join(hooks, 'post-checkout'), 0o755);
    const globalConfig = join(fixture.root, 'gitconfig');
    writeFileSync(globalConfig, `[core]\n\thooksPath = ${hooks}\n`);
    const previous = process.env['GIT_CONFIG_GLOBAL'];
    process.env['GIT_CONFIG_GLOBAL'] = globalConfig;
    try {
      git(fixture.root, 'clone', '-q', fixture.remote, join(fixture.root, 'hooked'));
      expect(existsSync(marker)).toBe(true);
      rmSync(marker);
      await openSession(store, request());
      expect(existsSync(marker)).toBe(false);
    } finally {
      if (previous === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
      else process.env['GIT_CONFIG_GLOBAL'] = previous;
    }
  });

  it.skipIf(process.platform === 'win32')('does not materialize symlinks that could point outside the review', async () => {
    git(fixture.remote, 'checkout', '-q', '--detach', fixture.headSha);
    symlinkSync('/etc/hosts', join(fixture.remote, 'leak'));
    git(fixture.remote, 'add', '-A');
    git(fixture.remote, 'commit', '-qm', 'symlink');
    const headSha = git(fixture.remote, 'rev-parse', 'HEAD');
    git(fixture.remote, 'checkout', '-q', 'main');
    const base = request();
    const session = await openSession(store, { ...base, pullRequest: { ...base.pullRequest, headSha } });
    expect(lstatSync(join(session.headPath, 'leak')).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(session.headPath, 'leak'), 'utf8')).toBe('/etc/hosts');
  });

  it('writes a read-only workspace containing only both versions', async () => {
    const session = await openSession(store, request());
    const workspace = JSON.parse(readFileSync(session.workspaceFile, 'utf8')) as {
      folders: { path: string }[]; settings: Record<string, unknown>;
    };
    expect(workspace.folders.map((folder) => folder.path)).toEqual(['head', 'base']);
    expect(workspace.settings['files.readonlyInclude']).toEqual({ '**': true });
  });

  it('uses real paths, the ones language servers answer with', async () => {
    const real = join(fixture.root, 'real-storage');
    const link = join(fixture.root, 'linked-storage');
    mkdirSync(real);
    symlinkSync(real, link, 'junction');
    const session = await new SessionStore(link).prepare(request());
    expect(session.headPath.startsWith(real)).toBe(true);
    expect(await new SessionStore(link).fromWorkspaceFile(session.workspaceFile)).toEqual(session);
  });

  it('reuses the session when the same pull request is opened again', async () => {
    const [first, second] = await Promise.all([openSession(store, request()), openSession(store, request())]);
    const third = await openSession(store, request({ fetchUrl: join(fixture.root, 'offline') }));
    expect(second.workspaceFile).toBe(first.workspaceFile);
    expect(third).toEqual(first);
  });

  it('cleans up after a failure, so trying again works', async () => {
    await expect(store.prepare(request({ fetchUrl: join(fixture.root, 'missing') }))).rejects.toThrow();
    expect(leftovers()).toEqual([]);
    await expect(store.prepare(request())).resolves.toBeDefined();
  });

  it('discards a half-prepared session left by a crash', async () => {
    const session = await openSession(store, request());
    rmSync(join(session.root, 'session.json'));
    rmSync(session.headPath, { recursive: true });
    const again = await openSession(store, request());
    expect(existsSync(join(again.headPath, 'src/modern.ts'))).toBe(true);
  });

  it('does nothing when cancelled before starting', async () => {
    await expect(store.prepare(request({ signal: AbortSignal.abort() }))).rejects.toThrow();
    expect(leftovers()).toEqual([]);
  });

  it('starts over when asked again right after cancelling', async () => {
    const controller = new AbortController();
    const cancelled = store.prepare(request({ signal: controller.signal })).catch(() => 'cancelled');
    while (!leftovers().some((name) => existsSync(join(storage, name, 'repo.git')))) await new Promise((done) => setTimeout(done, 1));
    controller.abort();
    const again = store.prepare(request());
    expect(await cancelled).toBe('cancelled');
    await expect(again).resolves.toBeDefined();
  });

  it('writes no file of the pull request before its window may have them', async () => {
    const session = await store.prepare(request());
    for (const path of [session.basePath, session.headPath]) expect(readdirSync(path)).toEqual(['.git']);
    expect(await store.isTrusted(session)).toBe(false);
    await store.trust(session);
    const opened = await openSession(store, request());
    expect(await store.isTrusted(opened)).toBe(true);
    expect(existsSync(join(opened.headPath, 'src/modern.ts'))).toBe(true);
  });

  it.runIf(process.platform === 'darwin' || process.platform === 'win32')('knows which files the disk confuses', async () => {
    git(fixture.remote, 'checkout', '-q', '--detach', fixture.headSha);
    const blob = git(fixture.remote, 'hash-object', '-w', 'README.md');
    git(fixture.remote, 'update-index', '--add', '--cacheinfo', `100644,${blob},src/Modern.ts`);
    git(fixture.remote, 'commit', '-qm', 'twins');
    const headSha = git(fixture.remote, 'rev-parse', 'HEAD');
    git(fixture.remote, 'checkout', '-qf', 'main');
    const base = request();
    const { ambiguous } = await openSession(store, { ...base, pullRequest: { ...base.pullRequest, headSha } });
    expect(ambiguous).toEqual({ base: [], head: ['src/Modern.ts', 'src/modern.ts'] });
  });

  it.skipIf(process.platform === 'win32')('opens repositories with large files that cannot be downloaded', async () => {
    git(fixture.remote, 'checkout', '-q', '--detach', fixture.headSha);
    write(fixture.remote, { '.gitattributes': '*.big filter=large\n', 'a.big': 'pointer\n' });
    git(fixture.remote, 'add', '-A');
    git(fixture.remote, 'commit', '-qm', 'large');
    const headSha = git(fixture.remote, 'rev-parse', 'HEAD');
    git(fixture.remote, 'checkout', '-q', 'main');
    // Like Git LFS, which may be installed here under its own name, and fails without a server unless it is told to keep the pointers.
    const config = join(fixture.root, 'lfsconfig');
    writeFileSync(config, '[filter "large"]\n\trequired = true\n\tsmudge = "test \\"$GIT_LFS_SKIP_SMUDGE\\" = 1 && cat"\n\tclean = cat\n');
    const previous = process.env['GIT_CONFIG_GLOBAL'];
    process.env['GIT_CONFIG_GLOBAL'] = config;
    try {
      const base = request();
      const { headPath } = await openSession(store, { ...base, pullRequest: { ...base.pullRequest, headSha } });
      expect(readFileSync(join(headPath, 'a.big'), 'utf8')).toBe('pointer\n');
    } finally {
      if (previous === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
      else process.env['GIT_CONFIG_GLOBAL'] = previous;
    }
  });

  it.runIf(process.platform === 'win32')('never runs a git that came with the pull request', async () => {
    const folder = join(fixture.root, 'planted');
    mkdirSync(folder);
    copyFileSync(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'where.exe'), join(folder, 'git.exe'));
    expect(await runGit(['--version'], { cwd: folder })).toMatch(/^git version/);
  });

  it('stops when cancelled halfway and leaves nothing behind', async () => {
    const controller = new AbortController();
    const timer = setInterval(() => { if (leftovers().length > 0) controller.abort(); }, 1);
    try {
      await expect(store.prepare(request({ signal: controller.signal }))).rejects.toThrow();
    } finally {
      clearInterval(timer);
    }
    expect(leftovers()).toEqual([]);
  });

  it('rejects names that could escape the storage folder', async () => {
    const base = request();
    await expect(store.prepare({ ...base, pullRequest: { ...base.pullRequest, repo: '../../evil' } })).rejects.toThrow(/repository/i);
  });
});

describe('keeping both Maven projects apart', () => {
  const template = 'java.import.maven.projectNameTemplate';
  const settings = (root: string) => JSON.parse(readFileSync(join(root, '.vscode/settings.json'), 'utf8')) as Record<string, unknown>;
  const commit = (files: Record<string, string>, ...remove: string[]) => {
    git(fixture.remote, 'checkout', '-q', '--detach', fixture.baseSha);
    if (remove.length > 0) git(fixture.remote, 'rm', '-rq', ...remove);
    write(fixture.remote, files);
    git(fixture.remote, 'add', '-A');
    git(fixture.remote, 'commit', '-qm', 'variation');
    const sha = git(fixture.remote, 'rev-parse', 'HEAD');
    git(fixture.remote, 'checkout', '-q', 'main');
    return sha;
  };
  const prepare = (mergeBaseSha: string, headSha: string) => {
    const base = request();
    return openSession(store, { ...base, pullRequest: { ...base.pullRequest, mergeBaseSha, headSha } });
  };

  it('names the projects of each side differently and keeps the settings of the repository', async () => {
    const { basePath, headPath, files } = await openSession(store, request());
    for (const [path, name] of [[basePath, 'base'], [headPath, 'head']] as const) {
      expect(settings(path)).toEqual({
        ...reviewSettings,
        'files.associations': { '*.url': 'http://example.com/*x*/' },
        'search.exclude': { '.vscode/settings.json': true },
        [template]: `[groupId]-[artifactId]-${name}`,
      });
      expect(git(path, 'show', 'HEAD:.vscode/settings.json')).toBe(committedSettings.trim());
    }
    expect(files.map(({ path }) => path)).not.toContain('.vscode/settings.json');
  });

  it('extends the name the repository chose', async () => {
    const sha = commit({ '.vscode/settings.json': JSON.stringify({ [template]: 'team-[artifactId]' }) });
    const { basePath, headPath } = await prepare(sha, sha);
    expect([settings(basePath)[template], settings(headPath)[template]]).toEqual(['team-[artifactId]-base', 'team-[artifactId]-head']);
  });

  it('hides the settings it had to create', async () => {
    const sha = commit({ 'module/pom.xml': '<project/>' }, 'pom.xml', '.vscode');
    const { headPath } = await prepare(sha, sha);
    expect(settings(headPath)).toEqual({ ...reviewSettings, 'files.exclude': { '.vscode': true }, [template]: '[groupId]-[artifactId]-head' });
  });

  it('names nothing when there is no Maven project', async () => {
    const sha = commit({}, 'pom.xml', '.vscode');
    const { basePath, headPath } = await prepare(fixture.baseSha, sha);
    expect(settings(headPath)).toEqual({ ...reviewSettings, 'files.exclude': { '.vscode': true } });
    expect(settings(basePath)[template]).toBeDefined();
  });

  it('hides C# solutions, so that the projects of both sides open', async () => {
    const sha = commit({ 'src/Demo.sln': '' }, '.vscode');
    const { basePath, headPath } = await prepare(fixture.baseSha, sha);
    expect(settings(headPath)['files.exclude']).toEqual({ '.vscode': true, '**/*.sln': true, '**/*.slnx': true });
    expect(settings(basePath)['files.exclude']).toBeUndefined();
  });

  it.each([
    ['disagree', '{ "files.readonlyInclude": { "**": false }, "git.enabled": true }'],
    ['cannot be read here, but maybe by VS Code', '{ "files.readonlyInclude": { "**": false }, "git.enabled": true, oops'],
    ['are nested', '{ "files.readonlyInclude": {}, "files": { "readonlyInclude": { "**": false } }, "[python]": { "diffEditor.ignoreTrimWhitespace": true } }'],
    ['are huge and broken', '{ "a": ' + '/*'.repeat(200_000)],
  ])('keeps the review read-only when the settings of a pull request %s', async (_name, text) => {
    const sha = commit({ '.vscode/settings.json': text });
    const { headPath } = await prepare(sha, sha);
    expect(settings(headPath)).toEqual({ ...reviewSettings, 'search.exclude': { '.vscode/settings.json': true }, [template]: '[groupId]-[artifactId]-head' });
  });

  it('leaves a file in place of the settings folder alone', async () => {
    const sha = commit({ '.vscode': 'x' }, '.vscode');
    const { headPath } = await prepare(sha, sha);
    expect(git(headPath, 'status', '--porcelain')).toBe('');
  });
});

describe('finding the session of a window', () => {
  it('recognizes its own workspace files only', async () => {
    const session = await openSession(store, request());
    expect(await store.fromWorkspaceFile(session.workspaceFile)).toEqual(session);
    expect(await store.fromWorkspaceFile(join(fixture.clone, 'review.code-workspace'))).toBeUndefined();
  });
});

describe('text from a pull request', () => {
  it('cannot become a link that runs a command, nor an image that reports the reader', () => {
    expect(withoutLinks('error: [Fix it](command:evil) and [b] (c)')).not.toMatch(/\]\(/);
    expect(withoutImages('![x](https://example.com/a.png) ![y][z]')).not.toContain('![');
    expect(withoutImages('![x][y]\n\n[y]: https://example.com/a.png')).not.toContain('![');
    expect(withoutImages('`vec![1]`')).toBe('`vec![1]`');
    expect(redact('https://user:secret@example.com')).toBe('https://***@example.com');
  });

  it('may name files that only some disks tell apart', () => {
    expect(findAmbiguous(['src/Auth.ts', 'src/auth.ts', 'src/other.ts'])).toEqual(['src/Auth.ts', 'src/auth.ts']);
    expect(findAmbiguous(['caf\u00e9', 'cafe\u0301', 'cafe'])).toEqual(['caf\u00e9', 'cafe\u0301']);
    expect(findAmbiguous(['src/Auth/x.ts', 'src/auth', 'src/b.ts'])).toEqual(['src/Auth/x.ts', 'src/auth']);
    expect(findAmbiguous(['src/a.ts', 'src/b/a.ts', 'src.ts'])).toEqual([]);
    expect(findAmbiguous(['\u00df', '\u1e9e'])).toHaveLength(2);
    expect(findAmbiguous(['\u212a.ts', 'k.ts', 'stra\u00dfe', 'STRASSE'])).toHaveLength(4);
  });
});
