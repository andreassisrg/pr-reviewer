import { execFile } from 'node:child_process';
import { findExecutable } from '../executables';
import { redact } from '../redact';

export interface GitOptions {
  cwd: string;
  /** A repository without files. Git finds the others by itself, but must be told about these. */
  gitDir?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
}

export class GitError extends Error {
  constructor(command: string, detail: string) {
    super(`git ${command} failed: ${redact(detail).trim()}`);
    this.name = 'GitError';
  }
}

/** Runs git without a shell and without ever waiting for interactive input. */
export async function git(args: string[], { cwd, gitDir, env, signal }: GitOptions): Promise<string> {
  const command = args.find((arg, index) => !arg.startsWith('-') && args[index - 1] !== '-c') ?? '';
  const program = await findExecutable('git');
  if (!program) throw new GitError(command, 'git was not found. Install git and try again.');
  // A folder of the pull request can look like a repository, whose configuration would run programs.
  const protection = ['-c', 'safe.bareRepository=explicit', ...(gitDir ? [`--git-dir=${gitDir}`] : [])];
  return new Promise((resolve, reject) => {
    execFile(
      program,
      [...protection, ...args],
      {
        cwd,
        signal,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        // Large files stay as pointers: the review has no server to download them from, and must not ask the one a pull request names.
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1', LC_ALL: 'C', ...env },
      },
      (error, stdout, stderr) => {
        if (!error) resolve(stdout);
        else if (signal?.aborted) reject(new GitError(command, 'cancelled'));
        else reject(new GitError(command, stderr || error.message));
      },
    );
  });
}

/** Authenticates github.com requests through the environment, so the token never appears in the process list. */
export function githubCredentials(token: string): Record<string, string> {
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return {
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    GIT_CONFIG_KEY_1: 'credential.helper',
    GIT_CONFIG_VALUE_1: '',
  };
}
