import * as vscode from 'vscode';

const scopes = ['repo'];

/** The token always comes from VS Code and is never stored by this extension. */
export async function getGitHubToken(): Promise<string> {
  const session = await vscode.authentication.getSession('github', scopes, { createIfNone: true });
  return session.accessToken;
}

/** Never prompts: undefined means the user has not signed in or not allowed this extension yet. */
export async function findGitHubToken(): Promise<string | undefined> {
  try {
    return (await vscode.authentication.getSession('github', scopes, { silent: true }))?.accessToken;
  } catch {
    return undefined; // GitHub sign-in is disabled or still starting. Signing in reports why.
  }
}

export async function signInAgain(): Promise<void> {
  await vscode.authentication.getSession('github', scopes, {
    forceNewSession: { detail: 'Your current GitHub session can no longer be used here.' },
  });
}
