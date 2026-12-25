import * as vscode from 'vscode';
import { githubCredentials } from './git/git';
import { getGitHubToken } from './github/auth';
import type { RepositoryId } from './github/remote';

/** Where the extension reaches GitHub. Replaced by a local server only in automated tests. */
export interface Environment {
  apiUrl: string;
  getToken(): Promise<string>;
  fetchSource(repository: RepositoryId): Promise<{ fetchUrl: string; fetchEnv?: Record<string, string> }>;
  openWindow(workspaceFile: string): Promise<void>;
}

export function createEnvironment(context: vscode.ExtensionContext): Environment {
  const test = process.env['PR_REVIEWER_TEST'];
  if (context.extensionMode === vscode.ExtensionMode.Test && test) {
    const { apiUrl, fetchUrl } = JSON.parse(test) as { apiUrl: string; fetchUrl: string };
    return {
      apiUrl,
      getToken: () => Promise.resolve('test-token'),
      fetchSource: () => Promise.resolve({ fetchUrl }),
      openWindow: () => Promise.resolve(),
    };
  }
  return {
    apiUrl: 'https://api.github.com',
    getToken: getGitHubToken,
    fetchSource: async ({ owner, repo }) => ({
      fetchUrl: `https://github.com/${owner}/${repo}.git`,
      fetchEnv: githubCredentials(await getGitHubToken()),
    }),
    openWindow: async (workspaceFile) => {
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(workspaceFile), { forceNewWindow: true });
    },
  };
}
