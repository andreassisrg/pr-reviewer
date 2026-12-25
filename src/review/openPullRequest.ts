import * as vscode from 'vscode';
import type { Environment } from '../environment';
import { findOpenRepositories } from '../git/openRepositories';
import type { LocalRepository } from '../git/repositories';
import type { GitHubClient } from '../github/client';
import type { ReviewSession, SessionStore } from './session';

export type RepositoryChoice = Partial<LocalRepository>;

export async function openPullRequest(
  environment: Environment, client: GitHubClient, store: SessionStore, requestedNumber?: number,
  requestedRepository?: RepositoryChoice,
): Promise<ReviewSession | undefined> {
  const repository = await chooseRepository(requestedRepository);
  if (!repository) return undefined;
  const number = requestedNumber ?? (await askForNumber(repository));
  if (number === undefined) return undefined;

  const session = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Preparing pull request #${number}`, cancellable: true },
    async (_progress, cancellation) => {
      const controller = new AbortController();
      cancellation.onCancellationRequested(() => controller.abort());
      try {
        const pullRequest = await client.getPullRequest(repository, number);
        const source = await environment.fetchSource(repository);
        return await store.prepare({ clonePath: repository.clonePath, pullRequest, ...source, signal: controller.signal });
      } catch (error) {
        if (controller.signal.aborted) return undefined;
        throw error;
      }
    },
  );
  if (session) await environment.openWindow(session.workspaceFile);
  return session;
}

async function chooseRepository(requested?: RepositoryChoice): Promise<LocalRepository | undefined> {
  const repositories = await findOpenRepositories();
  if (repositories.length === 0) {
    throw new Error('Open a folder that contains a clone of a GitHub repository, then try again.');
  }
  if (requested) {
    const match = repositories.find(({ owner, repo, clonePath }) =>
      owner === requested.owner && repo === requested.repo && clonePath === requested.clonePath);
    if (!match) throw new Error('This repository is no longer open in this window. Refresh the list and try again.');
    return match;
  }
  if (repositories.length === 1) return repositories[0];
  const picked = await vscode.window.showQuickPick(
    repositories.map((repository) => ({ label: `${repository.owner}/${repository.repo}`, description: repository.clonePath, repository })),
    { title: 'Repository of the pull request' },
  );
  return picked?.repository;
}

async function askForNumber({ owner, repo }: LocalRepository): Promise<number | undefined> {
  const value = await vscode.window.showInputBox({
    title: `Review a pull request in ${owner}/${repo}`,
    prompt: 'Pull request number',
    validateInput: (text) => (/^#?[1-9]\d{0,9}$/.test(text.trim()) ? undefined : 'Enter a number, such as 123'),
  });
  return value === undefined ? undefined : Number(value.trim().replace('#', ''));
}
