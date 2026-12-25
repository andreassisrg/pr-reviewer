import * as vscode from 'vscode';
import { createEnvironment } from './environment';
import { signInAgain } from './github/auth';
import { GitHubClient, GitHubError } from './github/client';
import { registerPullRequestList, type PullRequestList } from './list/pullRequestList';
import { redact } from './redact';
import { openPullRequest, type RepositoryChoice } from './review/openPullRequest';
import { startReviewWindow } from './review/reviewWindow';
import { SessionStore } from './review/session';

/** What automated tests can reach, because VS Code offers them no way to see or click it. */
type TestApi = { pullRequests: PullRequestList } | Awaited<ReturnType<typeof startReviewWindow>>;

export async function activate(context: vscode.ExtensionContext): Promise<TestApi | undefined> {
  const log = vscode.window.createOutputChannel('PR Reviewer', { log: true });
  const environment = createEnvironment(context);
  const client = new GitHubClient(() => environment.getToken(), environment.apiUrl);
  const store = new SessionStore(vscode.Uri.joinPath(context.globalStorageUri, 'sessions').fsPath);

  const report = (error: unknown, retry?: () => void) => {
    const message = redact(error instanceof Error ? error.message : String(error));
    log.error(message);
    void reportError(error, message, log, retry);
  };

  context.subscriptions.push(
    log,
    vscode.commands.registerCommand('prReviewer.openPullRequest', async (number?: unknown, repository?: RepositoryChoice) => {
      try {
        return await openPullRequest(environment, client, store, typeof number === 'number' ? number : undefined, repository);
      } catch (error) {
        report(error);
        return undefined;
      }
    }),
  );

  const workspaceFile = vscode.workspace.workspaceFile;
  const session = workspaceFile?.scheme === 'file' ? await store.fromWorkspaceFile(workspaceFile.fsPath) : undefined;
  void vscode.commands.executeCommand('setContext', 'prReviewer.reviewWindow', session !== undefined);
  if (session) {
    const review = await startReviewWindow(context, session, environment, client, log, report);
    return context.extensionMode === vscode.ExtensionMode.Test ? review : undefined;
  }
  const { list, disposable } = registerPullRequestList(environment, log);
  context.subscriptions.push(disposable);
  return context.extensionMode === vscode.ExtensionMode.Test ? { pullRequests: list } : undefined;
}

async function reportError(error: unknown, message: string, log: vscode.LogOutputChannel, retry?: () => void): Promise<void> {
  const signIn = 'Sign In';
  const showLog = 'Show Log';
  const tryAgain = 'Try Again';
  const expired = error instanceof GitHubError && error.kind === 'unauthorized';
  const choice = await vscode.window.showErrorMessage(message, ...(expired ? [signIn] : retry ? [tryAgain, showLog] : [showLog]));
  if (choice === signIn) await signInAgain();
  else if (choice === tryAgain) retry?.();
  else if (choice === showLog) log.show();
}
