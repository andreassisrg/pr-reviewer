import * as vscode from 'vscode';

const scopes = ['repo'];

/** The token always comes from VS Code and is never stored by this extension. */
export async function getGitHubToken(): Promise<string> {
  const session = await vscode.authentication.getSession('github', scopes, { createIfNone: true });
  return session.accessToken;
}

export async function signInAgain(): Promise<void> {
  await vscode.authentication.getSession('github', scopes, {
    forceNewSession: { detail: 'Your previous GitHub session is no longer valid.' },
  });
}
