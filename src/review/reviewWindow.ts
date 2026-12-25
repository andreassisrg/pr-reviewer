import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { Conversation, type ReviewApi } from '../comments/conversation';
import { ReviewComments } from '../comments/reviewComments';
import { DependencySetup } from '../dependencies/dependencySetup';
import { printable } from '../dependencies/paths';
import type { Environment } from '../environment';
import { Navigator } from '../navigation/navigator';
import { ChangedFilesView } from '../overview/changedFilesView';
import { registerLinks } from '../overview/links';
import { notify } from '../notify';
import { Overview } from '../overview/overview';
import { SubmitReview } from '../submit/submitReview';
import { DiffView } from './diffView';
import { FinishReview } from './finishReview';
import type { Lease } from './lease';
import { ReviewUpdates, type PullRequestSource } from './reviewUpdates';
import type { ReviewSession, SessionStore } from './session';
import { settingsLoaded } from './settingsLoaded';

export interface ReviewWindow {
  dependencies: DependencySetup;
  changedFiles: ChangedFilesView;
  overview: Overview;
  conversation: Conversation;
  comments: ReviewComments;
  submit: SubmitReview;
  updates: ReviewUpdates;
  finish: FinishReview;
}

/** Runs in the dedicated window, where both versions of the pull request are open. */
export async function startReviewWindow(
  context: vscode.ExtensionContext, session: ReviewSession, store: SessionStore, lease: Lease,
  environment: Environment, client: ReviewApi & PullRequestSource,
  log: vscode.LogOutputChannel, report: (error: unknown, retry?: () => void) => void,
): Promise<ReviewWindow> {
  await settingsLoaded(session);
  const view = new DiffView(session);
  const conversation = new Conversation(client, session.pullRequest);
  const comments = new ReviewComments(session, view, conversation, report);
  context.subscriptions.push(
    comments.register(),
    environment.onDidChangeSession(() => { if (!conversation.loaded) void loadComments(environment, comments); }),
  );
  const submit = new SubmitReview(session.pullRequest, conversation, comments, report);
  context.subscriptions.push(submit.register());
  context.subscriptions.push(view.register(), new Navigator(view, session).register());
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
  const updates = new ReviewUpdates({ session, store, environment, client, conversation, comments, dependencies, view, log, report });
  const finish = new FinishReview(session, store, lease, environment, conversation, comments, submit);
  context.subscriptions.push(
    updates.onDidUpdate(() => {
      changedFiles.update(session.files);
      warnAboutNames(session);
      void overview.refresh();
    }),
    updates.register(),
    finish.register(),
  );
  void loadComments(environment, comments);
  if (!vscode.workspace.isTrusted) void explainTrust(session);
  warnAboutNames(session);
  if (existsSync(join(session.headPath, '.gitmodules'))) {
    void notify.info('This repository uses git submodules. Their contents are not part of the review.');
  }
  return { dependencies, changedFiles, overview, conversation, comments, submit, updates, finish };
}

function warnAboutNames({ ambiguous }: ReviewSession): void {
  const names = [...new Set([...ambiguous.head, ...ambiguous.base])];
  if (names.length === 0) return;
  void notify.warn(`This computer cannot tell some file names apart: ${names.slice(0, 4).map(printable).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''}. ` +
    'The review shows each one as committed, without code navigation.');
}

/** Opening a review never prompts for an account by itself. */
async function loadComments(environment: Environment, comments: ReviewComments): Promise<void> {
  if (await environment.findToken()) return comments.refresh();
  const signIn = 'Sign In';
  const choice = await notify.info('Sign in to GitHub to see and write review comments.', signIn);
  if (choice === signIn) await comments.refresh();
}

/** VS Code turns language extensions off until the window is trusted. That choice is always the user's. */
async function explainTrust({ pullRequest: { number, author } }: ReviewSession): Promise<void> {
  const manage = 'Manage Workspace Trust';
  const choice = await notify.warn(
    `Code navigation is off because this window is not trusted. Pull request #${number} was written by @${author}. ` +
      'Trusting it lets language extensions analyze its code, and some of them can run it.',
    manage,
  );
  if (choice === manage) await vscode.commands.executeCommand('workbench.trust.manage');
}
