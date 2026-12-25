import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { DependencySetup } from '../dependencies/dependencySetup';
import { Navigator } from '../navigation/navigator';
import { DiffView } from './diffView';
import type { ReviewSession } from './session';
import { pairOf } from './sideMap';

/** Runs in the dedicated window, where both versions of the pull request are open. */
export async function startReviewWindow(
  context: vscode.ExtensionContext, session: ReviewSession, log: vscode.LogOutputChannel,
): Promise<{ dependencies: DependencySetup }> {
  const view = new DiffView(session);
  context.subscriptions.push(view.register(), new Navigator(view).register());
  const [first] = session.files;
  const restored = vscode.window.tabGroups.all.some((group) => group.tabs.length > 0);
  if (first && !restored) await view.open(pairOf(first));
  const dependencies = new DependencySetup(session, context.workspaceState, log);
  context.subscriptions.push(dependencies.register());
  if (!vscode.workspace.isTrusted) void explainTrust(session);
  if (existsSync(join(session.headPath, '.gitmodules'))) {
    void vscode.window.showInformationMessage('This repository uses git submodules. Their contents are not part of the review.');
  }
  return { dependencies };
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
