import { spawn, type ChildProcess } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Command } from './commands';

const windows = process.platform === 'win32';

export interface RunOptions {
  signal?: AbortSignal;
  onLine?: (line: string) => void;
}

/** Runs a program without a shell. Cancelling also stops the programs it started. */
export async function runCommand(command: Command, { signal, onLine }: RunOptions = {}): Promise<void> {
  const file = await findExecutable(command.file);
  if (!file) throw new Error(`${command.file} was not found. Install it and try again.`);
  signal?.throwIfAborted();
  const [program, args] = /\.(cmd|bat)$/i.test(file) ? throughCmd(file, command.args) : [file, command.args];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(program, args, {
      cwd: command.cwd,
      env: environment(command.env),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: program !== file,
      detached: !windows,
    });
    let timer: NodeJS.Timeout | undefined;
    const cancel = () => {
      stop(child, 'SIGTERM');
      timer = setTimeout(() => stop(child, 'SIGKILL'), 3000);
    };
    signal?.addEventListener('abort', cancel, { once: true });
    for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on('line', (line) => onLine?.(line));
    const settle = (error?: Error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (signal?.aborted) reject(new Error('Cancelled'));
      else if (error) reject(error);
      else resolve();
    };
    child.on('error', settle);
    child.on('close', (code, killedBy) =>
      settle(code === 0 ? undefined : new Error(`${command.file} failed (${killedBy ?? `exit code ${code}`}).`)));
  });
}

function stop(child: ChildProcess, killSignal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  if (windows) {
    spawn(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
      .on('error', () => child.kill());
    return;
  }
  try {
    process.kill(-child.pid, killSignal);
  } catch {
    // It already ended.
  }
}

function environment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  // Install scripts have no business with the running VS Code.
  const inherited = Object.entries(process.env).filter(([name]) => !/^(VSCODE_|ELECTRON_)/i.test(name));
  return {
    ...Object.fromEntries(inherited),
    // Nobody can answer questions.
    CI: 'true',
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    // Keeps cmd.exe from preferring programs found in the pull request.
    NoDefaultCurrentDirectoryInExePath: '1',
    ...extra,
  };
}

/** Looks only in PATH: Windows would try the current folder first, which belongs to the pull request. */
async function findExecutable(name: string): Promise<string | undefined> {
  const names = windows && !/\.\w+$/.test(name) ? ['.exe', '.cmd', '.bat'].map((extension) => name + extension) : [name];
  const folders = isAbsolute(name) ? [''] : (process.env['PATH'] ?? '').split(delimiter).filter((folder) => isAbsolute(folder));
  for (const folder of folders) {
    for (const candidate of names) {
      const path = folder ? join(folder, candidate) : candidate;
      const usable = await access(path, constants.X_OK).then(async () => (await stat(path)).isFile()).catch(() => false);
      if (usable) return path;
    }
  }
  return undefined;
}

/** npm, pnpm and yarn are batch files on Windows, which only cmd.exe can run. */
export function throughCmd(file: string, args: readonly string[]): [string, string[]] {
  const parts = [file, ...args];
  if (parts.some((part) => /["%\r\n]/.test(part))) throw new Error('This command cannot be run safely on Windows.');
  const line = parts.map((part) => `"${part}"`).join(' ');
  return [join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/v:off', '/s', '/c', `"${line}"`]];
}
