import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { ReviewSession } from './session';
import { pairOf, type FilePair, type Side } from './sideMap';

const emptyScheme = 'pr-reviewer-empty';

/** Runs in the dedicated window, where both versions of the pull request are open. */
export async function startReviewWindow(context: vscode.ExtensionContext, session: ReviewSession): Promise<void> {
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(emptyScheme, { provideTextDocumentContent: () => '' }),
  );
  const [first] = session.files;
  const restored = vscode.window.tabGroups.all.some((group) => group.tabs.length > 0);
  if (first && !restored) await openDiff(session, pairOf(first));
  if (!vscode.workspace.isTrusted) void explainTrust(session);
  if (existsSync(join(session.headPath, '.gitmodules'))) {
    void vscode.window.showInformationMessage('This repository uses git submodules. Their contents are not part of the review.');
  }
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

export async function openDiff(session: ReviewSession, pair: FilePair): Promise<void> {
  const path = pair.head ?? pair.base ?? '';
  const title = `${path.split('/').pop()} (PR #${session.pullRequest.number})`;
  await vscode.commands.executeCommand(
    'vscode.diff', sideUri(session, 'base', pair), sideUri(session, 'head', pair), title, { preview: false },
  );
}

function sideUri(session: ReviewSession, side: Side, pair: FilePair): vscode.Uri {
  const path = pair[side];
  if (path !== undefined) return vscode.Uri.file(join(side === 'base' ? session.basePath : session.headPath, path));
  return vscode.Uri.from({ scheme: emptyScheme, path: `/${side}/${pair.base ?? pair.head}` });
}
