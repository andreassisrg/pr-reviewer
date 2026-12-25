import * as vscode from 'vscode';
import { createEnvironment } from './environment';
import { signInAgain } from './github/auth';
import { GitHubClient, GitHubError } from './github/client';
import { redact } from './redact';
import { openPullRequest } from './review/openPullRequest';
import { startReviewWindow } from './review/reviewWindow';
import { SessionStore } from './review/session';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const log = vscode.window.createOutputChannel('PR Reviewer', { log: true });
  const environment = createEnvironment(context);
  const client = new GitHubClient(() => environment.getToken(), environment.apiUrl);
  const store = new SessionStore(vscode.Uri.joinPath(context.globalStorageUri, 'sessions').fsPath);

  context.subscriptions.push(
    log,
    vscode.commands.registerCommand('prReviewer.openPullRequest', async (number?: unknown) => {
      try {
        return await openPullRequest(environment, client, store, typeof number === 'number' ? number : undefined);
      } catch (error) {
        const message = redact(error instanceof Error ? error.message : String(error));
        log.error(message);
        void reportError(error, message, log);
        return undefined;
      }
    }),
  );

  const workspaceFile = vscode.workspace.workspaceFile;
  const session = workspaceFile?.scheme === 'file' ? await store.fromWorkspaceFile(workspaceFile.fsPath) : undefined;
  if (session) await startReviewWindow(context, session);
}

async function reportError(error: unknown, message: string, log: vscode.LogOutputChannel): Promise<void> {
  const signIn = 'Sign In';
  const showLog = 'Show Log';
  const expired = error instanceof GitHubError && error.kind === 'unauthorized';
  const choice = await vscode.window.showErrorMessage(message, expired ? signIn : showLog);
  if (choice === signIn) await signInAgain();
  else if (choice === showLog) log.show();
}
