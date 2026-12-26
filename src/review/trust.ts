import * as vscode from 'vscode';
import type { Environment } from '../environment';
import { ask } from '../notify';
import type { ReviewSession, SessionStore } from './session';

/**
 * A window is trusted without a question when a folder above it is, such as the user's home. Language extensions
 * could then run the code of the pull request, so its files only reach the disk after the user agrees.
 */
export async function mayShowFiles(session: ReviewSession, store: SessionStore, environment: Environment): Promise<boolean> {
  if (!vscode.workspace.isTrusted || (await store.isTrusted(session))) return true;
  if (!(await environment.confirmTrusted(session.pullRequest))) return false;
  await store.trust(session);
  return true;
}

export async function askAboutTrust({ number, author }: { number: number; author: string }): Promise<boolean> {
  const open = 'Open Anyway';
  const manage = 'Manage Workspace Trust';
  const choice = await ask(
    `Open pull request #${number} by @${author} in a trusted window?`,
    'VS Code already trusts this window, because you trusted this review before or a folder above it. Language extensions will analyze this code, ' +
      'and some of them can run it.\n\nTo review it in Restricted Mode, stop trusting that folder first.',
    open, manage,
  );
  if (choice === manage) await vscode.commands.executeCommand('workbench.trust.manage');
  else if (choice === undefined) await vscode.commands.executeCommand('workbench.action.closeWindow');
  return choice === open;
}
