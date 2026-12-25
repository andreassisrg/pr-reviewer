import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { git } from '../git/git';
import type { ReviewSession } from '../review/session';
import type { Side } from '../review/sideMap';
import { installCommands, venvExecutable, type Command } from './commands';
import { linkNodeModules, unlinkNodeModules } from './nodeModules';
import { fingerprint, findPackageRoots, parentOf, type PackageRoot } from './packageRoots';
import { resolveInside } from './paths';
import { runCommand, type RunOptions } from './runCommand';

/** Dependencies of one side that the clone cannot provide. */
export interface MissingDependencies {
  side: Side;
  root: PackageRoot;
  commands: Command[];
  /** Identifies the lockfiles that ask for them. */
  version: string;
}

export interface DependencyState {
  /** Whether packages became available that were not there before. */
  linked: boolean;
  interpreters: Partial<Record<Side, string>>;
  missing: MissingDependencies[];
}

const sides = ['head', 'base'] as const;

/** Gives each side of the review the dependencies its own lockfiles ask for. Only ever reads from the clone. */
export class Dependencies {
  constructor(private readonly session: ReviewSession) {}

  /** Reuses what the clone has installed for the same lockfile, and tells what is left to install. */
  async reuse(): Promise<DependencyState> {
    const state: DependencyState = { linked: false, interpreters: {}, missing: [] };
    const installed = await this.installed();
    for (const side of sides) {
      const worktree = this.worktree(side);
      for (const root of await findPackageRoots(worktree)) {
        const wanted = await fingerprint(worktree, root);
        const isInstalled = installed[key(side, root)] === (wanted ?? '');
        if (root.language === 'javascript' && !isInstalled && installed[key(side, root)] !== undefined) {
          await this.uninstall(root, worktree);
          delete installed[key(side, root)];
          await this.remember(installed);
        }
        const isShared = wanted !== undefined && wanted === (await fingerprint(this.session.clonePath, root));
        const available = root.language === 'javascript'
          ? await this.provideNodeModules(root, worktree, isInstalled, isShared ? wanted : undefined, state)
          : await this.provideInterpreter(root, side, isInstalled, isShared, state);
        if (!available) {
          const commands = await installCommands(root, worktree, this.session.root, this.venv(side));
          state.missing.push({ side, root, commands, version: wanted ?? '' });
        }
      }
    }
    return state;
  }

  /** Runs third-party code. Callers must have asked the user first. */
  async install({ side, root, commands }: MissingDependencies, options: RunOptions = {}): Promise<void> {
    const worktree = this.worktree(side);
    // A package manager could otherwise write through the links, into the clone.
    for (const { packages } of await findPackageRoots(worktree)) {
      for (const dir of packages) await unlinkNodeModules(worktree, dir);
    }
    for (const command of commands) await runCommand(command, options);
    const installed = await this.installed();
    installed[key(side, root)] = (await fingerprint(worktree, root)) ?? '';
    await this.remember(installed);
  }

  private async provideNodeModules(
    { packages }: PackageRoot, worktree: string, isInstalled: boolean, version: string | undefined, state: DependencyState,
  ): Promise<boolean> {
    if (isInstalled) return true;
    if (version === undefined) {
      for (const dir of packages) await unlinkNodeModules(worktree, dir);
      return false;
    }
    let available = false;
    for (const dir of packages) {
      const result = await linkNodeModules({
        clonePath: this.session.clonePath, worktree, dir, version, scratch: join(this.session.root, 'links'),
      });
      if (result === 'linked') state.linked = true;
      if (result !== 'missing') available = true;
    }
    return available;
  }

  /** Removes packages that were installed in the review for another lockfile. */
  private async uninstall({ packages }: PackageRoot, worktree: string): Promise<void> {
    for (const dir of packages) {
      const parent = await resolveInside(worktree, dir);
      const tracked = ['--literal-pathspecs', 'ls-files', '-z', '--', posix.join(dir, 'node_modules')];
      if (!parent || (await git(tracked, { cwd: worktree }))) continue;
      await rm(join(parent, 'node_modules'), { recursive: true, force: true });
    }
  }

  private async provideInterpreter(
    { dir }: PackageRoot, side: Side, isInstalled: boolean, isShared: boolean, state: DependencyState,
  ): Promise<boolean> {
    const own = venvExecutable(this.venv(side), 'python');
    if (isInstalled && (await isFile(own))) state.interpreters[side] = own;
    else if (isShared) state.interpreters[side] = await findInterpreter(this.session.clonePath, dir);
    return state.interpreters[side] !== undefined;
  }

  private worktree(side: Side): string {
    return side === 'base' ? this.session.basePath : this.session.headPath;
  }

  private venv(side: Side): string {
    return join(this.session.root, 'python', side);
  }

  private get installedFile(): string {
    return join(this.session.root, 'installed.json');
  }

  private async remember(installed: Record<string, string>): Promise<void> {
    await writeFile(this.installedFile, JSON.stringify(installed));
  }

  private async installed(): Promise<Record<string, string>> {
    try {
      return JSON.parse(await readFile(this.installedFile, 'utf8')) as Record<string, string>;
    } catch {
      return {};
    }
  }
}

function key(side: Side, { language, dir }: PackageRoot): string {
  return `${side}:${language}:${dir}`;
}

/** The virtual environment closest to the project, inside the clone. */
async function findInterpreter(clonePath: string, dir: string): Promise<string | undefined> {
  for (let folder = dir; ; folder = parentOf(folder)) {
    for (const name of ['.venv', 'venv', 'env']) {
      const venv = await resolveInside(clonePath, join(folder, name));
      // The interpreter itself is usually a link to the system's Python.
      if (venv && (await isFile(join(venv, 'pyvenv.cfg'))) && (await isFile(venvExecutable(venv, 'python')))) {
        return venvExecutable(venv, 'python');
      }
    }
    if (!folder) return undefined;
  }
}

async function isFile(path: string): Promise<boolean> {
  return stat(path).then((found) => found.isFile(), () => false);
}
