import * as vscode from 'vscode';
import { notify } from '../notify';

const extensions: Record<string, { id: string; language: string }> = {
  go: { id: 'golang.go', language: 'Go' },
  python: { id: 'ms-python.python', language: 'Python' },
  java: { id: 'redhat.java', language: 'Java' },
};
const suggested = new Set<string>();

/** Points to the extension that would have found something, once per language in each window. */
export async function suggestExtension(languageId: string): Promise<void> {
  const extension = extensions[languageId];
  // Before the window is trusted, installed extensions look missing too.
  if (!extension || !vscode.workspace.isTrusted || suggested.has(languageId) || vscode.extensions.getExtension(extension.id)) return;
  suggested.add(languageId);
  const show = 'Show Extension';
  const choice = await notify.info(
    `Navigating ${extension.language} code needs the ${extension.language} extension, which is not installed or is disabled.`, show);
  if (choice === show) await vscode.commands.executeCommand('extension.open', extension.id);
}
