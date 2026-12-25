import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { delimiter, join, relative } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeCommand, installCommands, venvExecutable } from '../../src/dependencies/commands';
import { Dependencies, type MissingDependencies } from '../../src/dependencies/dependencies';
import { findPackageRoots } from '../../src/dependencies/packageRoots';
import { runCommand, throughCmd } from '../../src/dependencies/runCommand';
import { SessionStore, type ReviewSession } from '../../src/review/session';
import { type Fixture, git, openSession, removeFixture, write } from '../fixtures';
import { createMonorepo, linkFolder, monorepoRequest } from '../monorepo';

let fixture: Fixture;
const environment = { ...process.env };

beforeEach(() => { fixture = createMonorepo(); });
afterEach(() => {
  process.env = { ...environment };
  removeFixture(fixture);
});

const prepare = () => openSession(new SessionStore(join(fixture.root, 'sessions')), monorepoRequest(fixture));

/** Commits files on top of the pull request, which becomes its new head. */
function changeHead(files: Record<string, string>): void {
  git(fixture.remote, 'checkout', '-q', 'feature');
  write(fixture.remote, files);
  git(fixture.remote, 'add', '-Af');
  git(fixture.remote, 'commit', '-qm', 'more');
  fixture.headSha = git(fixture.remote, 'rev-parse', 'HEAD');
  git(fixture.remote, 'checkout', '-q', 'main');
}

/** Every file, folder and link below a folder, to prove that nothing changed. */
function snapshot(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    const { mtimeMs } = lstatSync(path);
    if (entry.isSymbolicLink()) return [`${path} -> ${readlinkSync(path)} ${mtimeMs}`];
    return entry.isDirectory() ? [`${path} ${mtimeMs}`, ...snapshot(path)] : [`${path} ${mtimeMs} ${readFileSync(path, 'hex')}`];
  });
}

function resolveFrom(worktree: string, name: string, from = 'packages/app/main.ts'): string | undefined {
  const { resolvedModule } = ts.resolveModuleName(name, join(worktree, from), { moduleResolution: ts.ModuleResolutionKind.Bundler }, ts.sys);
  return resolvedModule && realpathSync(resolvedModule.resolvedFileName);
}

const summary = (missing: MissingDependencies[]) =>
  missing.map(({ side, root, commands }) => `${side}:${root.dir}: ${commands.map(describeCommand).join(' && ')}`);

describe('reusing node_modules', () => {
  it('resolves packages of the monorepo to the version of each side, and libraries to the clone', async () => {
    const session = await prepare();
    const { linked } = await new Dependencies(session).reuse();
    expect(linked).toBe(true);
    for (const [side, worktree] of [['base', session.basePath], ['head', session.headPath]] as const) {
      const resolved = resolveFrom(worktree, '@acme/greet') ?? '';
      expect(resolved).toBe(join(worktree, 'packages', 'greet', 'index.ts'));
      expect(readFileSync(resolved, 'utf8')).toContain(`'${side}'`);
      expect(resolveFrom(worktree, 'left')).toBe(join(fixture.clone, 'node_modules', 'left', 'index.d.ts'));
      expect(resolveFrom(worktree, 'deep')).toBe(join(fixture.clone, 'packages', 'app', 'node_modules', 'deep', 'index.d.ts'));
      expect(existsSync(join(worktree, 'node_modules', '@types', 'thing', 'index.d.ts'))).toBe(true);
    }
  });

  it('decides by the lockfile of each side and folder', async () => {
    const { missing } = await new Dependencies(await prepare()).reuse();
    expect(summary(missing)).toEqual(['head:tools: npm ci --prefix .']);
  });

  it('asks to install what the clone never installed', async () => {
    rmSync(join(fixture.clone, 'node_modules'), { recursive: true });
    rmSync(join(fixture.clone, 'packages', 'app', 'node_modules'), { recursive: true });
    const { missing } = await new Dependencies(await prepare()).reuse();
    expect(summary(missing)).toEqual(['head:: npm ci', 'head:tools: npm ci --prefix .', 'base:: npm ci']);
  });

  it('understands the layout of pnpm', async () => {
    rmSync(join(fixture.clone, 'node_modules'), { recursive: true });
    const store = join(fixture.clone, 'node_modules', '.pnpm', 'left@1.0.0', 'node_modules');
    write(store, {
      'left/package.json': '{"name":"left","version":"1.0.0","types":"index.d.ts"}',
      'left/index.d.ts': 'export { right } from "right";\n',
      'right/package.json': '{"name":"right","version":"1.0.0","types":"index.d.ts"}',
      'right/index.d.ts': 'export const right: 1;\n',
    });
    linkFolder(join(store, 'left'), join(fixture.clone, 'node_modules', 'left'));
    linkFolder(join(fixture.clone, 'packages', 'greet'), join(fixture.clone, 'packages', 'app', 'node_modules', '@acme', 'greet'));
    const session = await prepare();
    await new Dependencies(session).reuse();
    const left = resolveFrom(session.headPath, 'left') ?? '';
    expect(left).toBe(join(store, 'left', 'index.d.ts'));
    expect(resolveFrom(store, 'right', relative(store, left))).toBe(join(store, 'right', 'index.d.ts'));
    expect(resolveFrom(session.headPath, '@acme/greet')).toBe(join(session.headPath, 'packages', 'greet', 'index.ts'));
  });

  it('leaves out packages of the clone that a side does not have, and links that leave the clone', async () => {
    write(fixture.clone, { 'packages/local/index.ts': 'export {};\n' });
    write(fixture.root, { 'outside/index.d.ts': 'export {};\n' });
    linkFolder(join(fixture.clone, 'packages', 'local'), join(fixture.clone, 'node_modules', 'local'));
    linkFolder(join(fixture.root, 'outside'), join(fixture.clone, 'node_modules', 'outside'));
    const session = await prepare();
    await new Dependencies(session).reuse();
    expect(readdirSync(join(session.headPath, 'node_modules')).sort()).toEqual(['.pr-reviewer', '@acme', '@types', 'left']);
  });

  it('never follows a folder of the pull request that leads outside the clone', async () => {
    write(fixture.root, { 'outside/package-lock.json': '{}', 'outside/node_modules/secret/index.d.ts': 'export {};\n' });
    linkFolder(join(fixture.root, 'outside'), join(fixture.clone, 'escape'));
    changeHead({ 'escape/package-lock.json': '{}', 'escape/package.json': '{}' });
    const session = await prepare();
    const { missing } = await new Dependencies(session).reuse();
    expect(summary(missing)).toContain('head:escape: npm ci --prefix .');
    expect(existsSync(join(session.headPath, 'escape', 'node_modules'))).toBe(false);
  });

  it('keeps a node_modules that the repository tracks', async () => {
    changeHead({ 'node_modules/left/index.d.ts': 'export const left: "tracked";\n' });
    const session = await prepare();
    await new Dependencies(session).reuse();
    expect(readdirSync(join(session.headPath, 'node_modules'))).toEqual(['left']);
    expect(lstatSync(join(session.headPath, 'node_modules', 'left')).isSymbolicLink()).toBe(false);
  });

  it('does not rebuild links that are still right, and does when the clone installs again', async () => {
    const dependencies = new Dependencies(await prepare());
    await dependencies.reuse();
    expect((await dependencies.reuse()).linked).toBe(false);
    write(fixture.clone, { 'node_modules/added/index.d.ts': 'export {};\n' });
    expect((await dependencies.reuse()).linked).toBe(true);
  });

  it('does not touch the clone, even when the session is removed', async () => {
    const session = await prepare();
    const before = snapshot(fixture.clone);
    await new Dependencies(session).reuse();
    expect(lstatSync(join(session.headPath, 'node_modules', 'left')).isSymbolicLink()).toBe(true);
    await rm(session.root, { recursive: true, force: true, maxRetries: 5 });
    expect(existsSync(session.root)).toBe(false);
    expect(snapshot(fixture.clone)).toEqual(before);
  });
});

describe('installing', () => {
  beforeEach(() => {
    process.env['npm_config_offline'] = 'true';
    process.env['npm_config_cache'] = join(fixture.root, 'npm-cache');
  });

  it('installs into the worktree only, keeps the other links and remembers it', async () => {
    const session = await prepare();
    const before = snapshot(fixture.clone);
    const dependencies = new Dependencies(session);
    const [target] = (await dependencies.reuse()).missing;
    if (!target) throw new Error('nothing to install');
    await dependencies.install(target);
    expect((await dependencies.reuse()).missing).toEqual([]);
    expect(realpathSync(join(session.headPath, 'tools', 'node_modules', 'two'))).toBe(join(session.headPath, 'tools', 'two'));
    expect(resolveFrom(session.headPath, '@acme/greet')).toBe(join(session.headPath, 'packages', 'greet', 'index.ts'));
    expect((await new Dependencies(session).reuse()).missing).toEqual([]);
    expect(snapshot(fixture.clone)).toEqual(before);
  });

  it('removes the links into the clone while a package manager runs', async () => {
    const session = await prepare();
    const dependencies = new Dependencies(session);
    const [target] = (await dependencies.reuse()).missing;
    if (!target) throw new Error('nothing to install');
    const script = `process.exit(require('fs').existsSync(${JSON.stringify(join(session.headPath, 'node_modules'))}) ? 1 : 0)`;
    await dependencies.install({ ...target, commands: [{ file: process.execPath, args: ['-e', script], cwd: session.root }] });
  });

  it('reports a failure and offers the installation again', async () => {
    const dependencies = new Dependencies(await prepare());
    const [target] = (await dependencies.reuse()).missing;
    if (!target) throw new Error('nothing to install');
    const lines: string[] = [];
    const commands = [{ file: process.execPath, args: ['-e', 'console.error("broken"); process.exit(3)'], cwd: fixture.root }];
    await expect(dependencies.install({ ...target, commands }, { onLine: (line) => lines.push(line) })).rejects.toThrow('exit code 3');
    expect(lines).toEqual(['broken']);
    expect((await dependencies.reuse()).missing).toHaveLength(1);
  });

  it('stops everything it started when cancelled', async () => {
    const controller = new AbortController();
    const child = 'console.log(process.pid); setInterval(() => {}, 1000)';
    const parent = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'inherit' }); setInterval(() => {}, 1000)`;
    let pid = 0;
    await expect(runCommand({ file: process.execPath, args: ['-e', parent], cwd: fixture.root }, {
      signal: controller.signal,
      onLine: (line) => { pid = Number(line); controller.abort(); },
    })).rejects.toThrow('Cancelled');
    await expect.poll(() => { try { process.kill(pid, 0); return 'running'; } catch { return 'stopped'; } }).toBe('stopped');
  });

  it('ignores programs in the folder of the pull request', async () => {
    const name = process.platform === 'win32' ? 'evil.cmd' : 'evil';
    write(fixture.root, { [name]: 'exit 0\n' });
    chmodSync(join(fixture.root, name), 0o755);
    process.env['PATH'] = ['.', '', process.env['PATH']].join(delimiter);
    await expect(runCommand({ file: 'evil', args: [], cwd: fixture.root })).rejects.toThrow('evil was not found');
  });

  it('quotes batch files for cmd.exe and refuses what cannot be quoted', () => {
    const [program, args] = throughCmd('C:\\Program Files\\nodejs\\npm.cmd', ['ci', 'a & b']);
    expect(program).toMatch(/cmd\.exe$/);
    expect(args.at(-1)).toBe('""C:\\Program Files\\nodejs\\npm.cmd" "ci" "a & b""');
    expect(() => throughCmd('npm.cmd', ['%PATH%'])).toThrow();
    expect(() => throughCmd('npm.cmd', ['" & calc'])).toThrow();
  });
});

describe('the commands', () => {
  const commandsFor = async (files: Record<string, string>) => {
    const folder = join(fixture.root, 'project');
    mkdirSync(folder);
    git(folder, 'init', '-q');
    write(folder, files);
    git(folder, 'add', '-Af');
    const lines: string[] = [];
    for (const root of await findPackageRoots(folder)) {
      for (const command of await installCommands(root, folder, 'session', 'venv')) lines.push(`${root.dir}: ${describeCommand(command)}`);
    }
    return lines;
  };
  const python = process.platform === 'win32' ? 'python' : 'python3';

  it.each([
    [{ 'pnpm-lock.yaml': '' }, ['pnpm install --frozen-lockfile']],
    [{ 'yarn.lock': '# yarn lockfile v1\n' }, ['yarn install --frozen-lockfile']],
    [{ 'yarn.lock': '__metadata:\n  version: 8\n' }, ['yarn install --immutable']],
    [{ 'npm-shrinkwrap.json': '{}' }, ['npm ci']],
    [{ 'poetry.lock': '' }, [`${python} -m venv --clear venv`, 'poetry install --no-root --no-interaction']],
    [{ 'uv.lock': '' }, [`${python} -m venv --clear venv`, 'uv sync --frozen --no-install-workspace']],
    [{ 'Pipfile.lock': '' }, [`${python} -m venv --clear venv`, 'pipenv sync --dev']],
    [{ 'requirements.txt': '', 'requirements-dev.txt': '', 'requirements/base.txt': '' },
      [`${python} -m venv --clear venv`, `${venvExecutable('venv', 'pip')} install -r requirements-dev.txt -r requirements.txt`]],
    [{ 'pyproject.toml': '[project]\nname = "x"\n' }, [`${python} -m venv --clear venv`, `${venvExecutable('venv', 'pip')} install .`]],
    [{ 'pyproject.toml': '[tool.ruff]\n' }, []],
  ])('match the lockfile: %j', async (files, expected) => {
    expect(await commandsFor(files)).toEqual(expected.map((line) => `: ${line}`));
  });

  it('keep a subfolder with its own lockfile apart from the workspace above it', async () => {
    expect(await commandsFor({ 'pnpm-lock.yaml': '', 'pnpm-workspace.yaml': '', 'docs/pnpm-lock.yaml': '', 'node_modules/x/yarn.lock': '' }))
      .toEqual([': pnpm install --frozen-lockfile', 'docs: pnpm install --frozen-lockfile --ignore-workspace']);
  });
});

describe('Python environments', () => {
  const lock = { 'requirements.txt': 'thing==1\n', 'requirements/base.txt': 'base==1\n' };
  let interpreter: string;

  const setUp = async (cloneFiles: Record<string, string>): Promise<ReviewSession> => {
    changeHead(lock);
    write(fixture.clone, cloneFiles);
    write(fixture.clone, { '.venv/pyvenv.cfg': '' });
    interpreter = venvExecutable(join(fixture.clone, '.venv'), 'python');
    write(fixture.clone, { [relative(fixture.clone, interpreter)]: '' });
    return prepare();
  };

  it('uses the one in the clone when the requirements are the same', async () => {
    const { interpreters, missing } = await new Dependencies(await setUp(lock)).reuse();
    expect(interpreters).toEqual({ head: interpreter });
    expect(missing.filter(({ root }) => root.language === 'python')).toEqual([]);
  });

  it('notices a different included file', async () => {
    const { interpreters, missing } = await new Dependencies(await setUp({ ...lock, 'requirements/base.txt': 'base==2\n' })).reuse();
    expect(interpreters).toEqual({});
    expect(missing.filter(({ root }) => root.language === 'python')).toHaveLength(1);
  });

  it('creates a separate one inside the session', async () => {
    changeHead({ 'requirements.txt': '# nothing\n' });
    process.env['PIP_NO_INDEX'] = '1';
    const session = await prepare();
    const dependencies = new Dependencies(session);
    const target = (await dependencies.reuse()).missing.find(({ root }) => root.language === 'python');
    if (!target) throw new Error('nothing to install');
    await dependencies.install(target);
    const own = (await dependencies.reuse()).interpreters.head ?? '';
    expect(relative(session.root, own).startsWith('..')).toBe(false);
    const prefix = execFileSync(own, ['-c', 'import sys; print(sys.prefix)'], { encoding: 'utf8' }).trim();
    expect(realpathSync(prefix)).toBe(realpathSync(join(session.root, 'python', 'head')));
    writeFileSync(join(session.headPath, 'requirements.txt'), 'changed\n');
    expect((await dependencies.reuse()).interpreters).toEqual({});
  });
});
