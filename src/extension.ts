import * as vscode from 'vscode';
import { createEnvironment } from './environment';
import { signInAgain } from './github/auth';
import { GitHubClient, GitHubError } from './github/client';
import { registerPullRequestList, type PullRequestList } from './list/pullRequestList';
import { StoredReviews } from './list/storedReviews';
import { notify } from './notify';
import { redact } from './redact';
import { openPullRequest, type RepositoryChoice } from './review/openPullRequest';
import { startReviewWindow, type ReviewWindow } from './review/reviewWindow';
import { SessionStore } from './review/session';
import { mayShowFiles } from './review/trust';

/** What automated tests can reach, because VS Code offers them no way to see or click it. */
type TestApi = { pullRequests: PullRequestList; storedReviews: StoredReviews } | ReviewWindow;

let closing: (() => Promise<void>) | undefined;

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
  const found = workspaceFile?.scheme === 'file' ? await store.fromWorkspaceFile(workspaceFile.fsPath) : undefined;
  if (found) {
    context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => { store.trust(found).catch(report); }));
    if (!(await mayShowFiles(found, store, environment))) return undefined;
  }
  const entered = found && (await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: `Preparing the files of pull request #${found.pullRequest.number}` }, () => store.enter(found)));
  await vscode.commands.executeCommand('setContext', 'prReviewer.reviewWindow', entered !== undefined);
  if (entered) {
    const { session, lease, problem } = entered;
    closing = () => lease.release();
    if (problem) report(problem);
    const review = await startReviewWindow(context, session, store, lease, environment, client, log, report);
    closing = () => review.finish.closed();
    return context.extensionMode === vscode.ExtensionMode.Test ? review : undefined;
  }
  const { list, disposable } = registerPullRequestList(environment, log);
  const storedReviews = new StoredReviews(store, environment, client, log, report);
  context.subscriptions.push(disposable, storedReviews.register());
  return context.extensionMode === vscode.ExtensionMode.Test ? { pullRequests: list, storedReviews } : undefined;
}

/** VS Code waits a few seconds for this when a window closes. */
export async function deactivate(): Promise<void> {
  await closing?.();
}

async function reportError(error: unknown, message: string, log: vscode.LogOutputChannel, retry?: () => void): Promise<void> {
  const signIn = 'Sign In';
  const showLog = 'Show Log';
  const tryAgain = 'Try Again';
  const expired = error instanceof GitHubError && error.kind === 'unauthorized';
  const choice = await notify.error(message, ...(expired ? [signIn] : retry ? [tryAgain, showLog] : [showLog]));
  if (choice === signIn) await signInAgain();
  else if (choice === tryAgain) retry?.();
  else if (choice === showLog) log.show();
}
