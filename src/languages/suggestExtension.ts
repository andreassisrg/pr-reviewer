import * as vscode from 'vscode';
import { notify } from '../notify';
import { findLanguage } from './languages';

const suggested = new Set<string>();

/** Points to the extension that would have found something, once per language in each window. */
export async function suggestExtension({ languageId, uri }: vscode.TextDocument): Promise<void> {
  const language = findLanguage(languageId, uri.path);
  // Before the window is trusted, installed extensions look missing too.
  if (!language || !vscode.workspace.isTrusted || suggested.has(language.name)) return;
  if (language.extensions.some((id) => vscode.extensions.getExtension(id))) return;
  suggested.add(language.name);
  const show = 'Show Extension';
  const choice = await notify.info(
    `Navigating ${language.name} code needs the ${language.name} extension, which is not installed or is disabled.`, show);
  if (choice === show) await vscode.commands.executeCommand('extension.open', language.extensions[0]);
}
