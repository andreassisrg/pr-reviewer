import { execFile } from 'node:child_process';
import { redact } from '../redact';

export interface GitOptions {
  cwd: string;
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
export function git(args: string[], { cwd, env, signal }: GitOptions): Promise<string> {
  const command = args.find((arg, index) => !arg.startsWith('-') && args[index - 1] !== '-c') ?? '';
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        signal,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...env },
      },
      (error, stdout, stderr) => {
        if (!error) resolve(stdout);
        else if (signal?.aborted) reject(new GitError(command, 'cancelled'));
        else if (error.code === 'ENOENT') reject(new GitError(command, 'git was not found. Install git and try again.'));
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
