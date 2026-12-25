import * as vscode from 'vscode';
import { withoutLinks } from './redact';

/** Names from the pull request and errors from git can contain anything, so every notification goes through here. */
export const notify = {
  info: (message: string, ...actions: string[]) => vscode.window.showInformationMessage(withoutLinks(message), ...actions),
  warn: (message: string, ...actions: string[]) => vscode.window.showWarningMessage(withoutLinks(message), ...actions),
  error: (message: string, ...actions: string[]) => vscode.window.showErrorMessage(withoutLinks(message), ...actions),
};

/** Asks in a dialog that has to be answered. Returns the chosen action, or nothing when it was cancelled. */
export function ask(message: string, detail: string, ...actions: string[]): Thenable<string | undefined> {
  return vscode.window.showWarningMessage(withoutLinks(message), { modal: true, detail: withoutLinks(detail) }, ...actions);
}
