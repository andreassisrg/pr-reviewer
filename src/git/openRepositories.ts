import * as vscode from 'vscode';
import { findGitHubRepositories, type LocalRepository } from './repositories';

/** The GitHub repositories of the folders open in this window. */
export function findOpenRepositories(): Promise<LocalRepository[]> {
  const folders = (vscode.workspace.workspaceFolders ?? []).filter(({ uri }) => uri.scheme === 'file');
  return findGitHubRepositories(folders.map(({ uri }) => uri.fsPath));
}
