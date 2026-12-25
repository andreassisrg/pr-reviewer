import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PackageRoot } from './packageRoots';
import { resolveInside } from './paths';

export interface Command {
  file: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
}

const windows = process.platform === 'win32';

export function venvExecutable(venv: string, name: string): string {
  return windows ? join(venv, 'Scripts', `${name}.exe`) : join(venv, 'bin', name);
}

/** What installs exactly the pinned dependencies. `venv` is the folder for Python packages, in the session. */
export async function installCommands(root: PackageRoot, worktree: string, session: string, venv: string): Promise<Command[]> {
  const cwd = join(worktree, root.dir);
  return root.language === 'javascript' ? [await javascriptCommand(root, cwd)] : pythonCommands(root, cwd, session, venv);
}

async function javascriptCommand({ dir, lockfiles: [lockfile] }: PackageRoot, cwd: string): Promise<Command> {
  // With its own lockfile, a subfolder is not part of a workspace above it.
  const nested = dir !== '';
  if (lockfile === 'pnpm-lock.yaml') {
    const standalone = nested && !(await resolveInside(cwd, 'pnpm-workspace.yaml'));
    return { file: 'pnpm', args: ['install', '--frozen-lockfile', ...(standalone ? ['--ignore-workspace'] : [])], cwd };
  }
  if (lockfile === 'yarn.lock') {
    // Yarn 2 and later write this entry and renamed the option.
    const modern = /^__metadata:/m.test(await readFile(join(cwd, lockfile), 'utf8'));
    return { file: 'yarn', args: ['install', modern ? '--immutable' : '--frozen-lockfile'], cwd };
  }
  return { file: 'npm', args: ['ci', ...(nested ? ['--prefix', '.'] : [])], cwd };
}

function pythonCommands({ lockfiles }: PackageRoot, cwd: string, session: string, venv: string): Command[] {
  // Runs outside the worktree, where a file of the pull request could pose as a Python module.
  const create: Command = { file: windows ? 'python' : 'python3', args: ['-m', 'venv', '--clear', venv], cwd: session };
  const env = { VIRTUAL_ENV: venv, UV_PROJECT_ENVIRONMENT: venv };
  switch (lockfiles[0]) {
    case 'uv.lock':
      return [create, { file: 'uv', args: ['sync', '--frozen', '--no-install-workspace'], cwd, env }];
    case 'poetry.lock':
      return [create, { file: 'poetry', args: ['install', '--no-root', '--no-interaction'], cwd, env }];
    case 'Pipfile.lock':
      return [create, { file: 'pipenv', args: ['sync', '--dev'], cwd, env }];
  }
  const files = lockfiles.filter((name) => !name.includes('/')).flatMap((name) => ['-r', name]);
  return [create, { file: venvExecutable(venv, 'pip'), args: ['install', ...(files.length > 0 ? files : ['.'])], cwd, env }];
}

/** The command as it is shown to the user. */
export function describeCommand({ file, args }: Command): string {
  return [file, ...args].map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(' ');
}
