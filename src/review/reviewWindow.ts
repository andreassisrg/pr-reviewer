import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { Conversation, type ReviewApi } from '../comments/conversation';
import { ReviewComments } from '../comments/reviewComments';
import { DependencySetup } from '../dependencies/dependencySetup';
import type { Environment } from '../environment';
import { Navigator } from '../navigation/navigator';
import { ChangedFilesView } from '../overview/changedFilesView';
import { registerLinks } from '../overview/links';
import { Overview } from '../overview/overview';
import { SubmitReview } from '../submit/submitReview';
import { DiffView } from './diffView';
import type { ReviewSession } from './session';

export interface ReviewWindow {
  dependencies: DependencySetup;
  changedFiles: ChangedFilesView;
  overview: Overview;
  conversation: Conversation;
  comments: ReviewComments;
  submit: SubmitReview;
}

/** Runs in the dedicated window, where both versions of the pull request are open. */
export async function startReviewWindow(
  context: vscode.ExtensionContext, session: ReviewSession, environment: Environment, client: ReviewApi,
  log: vscode.LogOutputChannel, report: (error: unknown, retry?: () => void) => void,
): Promise<ReviewWindow> {
  const view = new DiffView(session);
  const conversation = new Conversation(client, session.pullRequest);
  const comments = new ReviewComments(session, view, conversation, report);
  context.subscriptions.push(
    comments.register(),
    environment.onDidChangeSession(() => { if (!conversation.loaded) void loadComments(environment, comments); }),
  );
  const submit = new SubmitReview(session.pullRequest, conversation, comments, report);
  context.subscriptions.push(submit.register());
  context.subscriptions.push(view.register(), new Navigator(view).register());
  const changedFiles = new ChangedFilesView(session.files, view);
  const overview = new Overview(session, environment, log);
  context.subscriptions.push(registerLinks(), changedFiles.register(), overview.register());
  const restored = vscode.window.tabGroups.all.some((group) => group.tabs.length > 0);
  if (!restored) {
    await vscode.commands.executeCommand('workbench.view.extension.prReviewer');
    await changedFiles.open(changedFiles.first);
  }
  const dependencies = new DependencySetup(session, context.workspaceState, log);
  context.subscriptions.push(dependencies.register());
  void loadComments(environment, comments);
  if (!vscode.workspace.isTrusted) void explainTrust(session);
  if (existsSync(join(session.headPath, '.gitmodules'))) {
    void vscode.window.showInformationMessage('This repository uses git submodules. Their contents are not part of the review.');
  }
  return { dependencies, changedFiles, overview, conversation, comments, submit };
}

/** Opening a review never prompts for an account by itself. */
async function loadComments(environment: Environment, comments: ReviewComments): Promise<void> {
  if (await environment.findToken()) return comments.refresh();
  const signIn = 'Sign In';
  const choice = await vscode.window.showInformationMessage('Sign in to GitHub to see and write review comments.', signIn);
  if (choice === signIn) await comments.refresh();
}

/** VS Code turns language extensions off until the window is trusted. That choice is always the user's. */
async function explainTrust({ pullRequest: { number, author } }: ReviewSession): Promise<void> {
  const manage = 'Manage Workspace Trust';
  const choice = await vscode.window.showWarningMessage(
    `Code navigation is off because this window is not trusted. Pull request #${number} was written by @${author}. ` +
      'Trusting it lets language extensions analyze its code, and some of them can run it.',
    manage,
  );
  if (choice === manage) await vscode.commands.executeCommand('workbench.trust.manage');
}
