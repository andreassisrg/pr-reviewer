import * as vscode from 'vscode';
import type { Environment } from '../environment';
import { findOpenRepositories } from '../git/openRepositories';
import type { LocalRepository } from '../git/repositories';
import { GitHubClient, GitHubError, type GitHubErrorKind, type PullRequestGroup, type PullRequestSummary } from '../github/client';
import { redact } from '../redact';
import { PullRequestLoader, repositoryKey } from './loader';

export type ListNode =
  | { kind: 'repository'; repository: LocalRepository }
  | { kind: 'group'; repository: LocalRepository; group: PullRequestGroup; pullRequests: PullRequestSummary[] }
  | { kind: 'pullRequest'; repository: LocalRepository; group: PullRequestGroup; pullRequest: PullRequestSummary }
  | { kind: 'message'; label: string; detail?: string; icon?: string; command?: string };

type ListState = 'signedOut' | 'noRepository' | 'ready';

const groupLabels: Record<PullRequestGroup, { title: string; empty: string }> = {
  review: { title: 'Waiting for My Review', empty: 'No pull requests are waiting for your review' },
  mine: { title: 'Created by Me', empty: 'You have no open pull requests here' },
  all: { title: 'All Open', empty: 'This repository has no open pull requests' },
};

const errorLabels: Record<GitHubErrorKind, string> = {
  unauthorized: 'GitHub session expired',
  sso: 'Single sign-on required',
  rateLimit: 'GitHub request limit reached',
  forbidden: 'Permission denied',
  notFound: 'Repository not found on GitHub',
  rejected: 'Request rejected by GitHub',
  server: 'Unexpected GitHub response',
  offline: 'GitHub is unreachable',
};

export class PullRequestList implements vscode.TreeDataProvider<ListNode> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  state?: ListState;
  private token?: string;
  private readonly loader: PullRequestLoader;

  constructor(private readonly environment: Environment, private readonly log: vscode.LogOutputChannel) {
    const client = new GitHubClient(async () => {
      const token = await environment.findToken();
      if (!token) throw new GitHubError('unauthorized');
      return token;
    }, environment.apiUrl);
    this.loader = new PullRequestLoader(async (repository) => {
      try {
        return await client.listPullRequests(repository);
      } catch (error) {
        log.warn(`Listing ${repository.owner}/${repository.repo}: ${describe(error)}`);
        throw error;
      }
    });
  }

  refresh(): void {
    this.loader.refresh();
    this.changed.fire();
  }

  async signIn(): Promise<void> {
    try {
      await this.environment.signIn();
    } catch (error) {
      const reason = describe(error);
      this.log.info(`Sign in was not completed: ${reason}`);
      const declined = /did not consent|cancel/i.test(reason);
      if (!declined) void vscode.window.showErrorMessage(`Could not sign in to GitHub: ${reason}`);
      return;
    }
    this.refresh();
  }

  /** Other extensions also change GitHub sessions, so only a different token matters. */
  async sessionChanged(): Promise<void> {
    if ((await this.environment.findToken()) !== this.token) this.changed.fire();
  }

  async getChildren(node?: ListNode): Promise<ListNode[]> {
    if (!node) return this.roots();
    if (node.kind === 'repository') return this.contents(node.repository);
    if (node.kind !== 'group') return [];
    const { repository, group, pullRequests } = node;
    if (pullRequests.length === 0) return [{ kind: 'message', label: groupLabels[group].empty }];
    return pullRequests.map((pullRequest) => ({ kind: 'pullRequest', repository, group, pullRequest }));
  }

  // Labels, descriptions and tooltips stay plain strings: titles and names are untrusted.
  getTreeItem(node: ListNode): vscode.TreeItem {
    const { Collapsed, Expanded } = vscode.TreeItemCollapsibleState;
    if (node.kind === 'message') {
      const item = new vscode.TreeItem(node.label);
      item.description = node.detail;
      item.tooltip = node.detail ?? node.label;
      if (node.icon) item.iconPath = new vscode.ThemeIcon(node.icon);
      if (node.command) item.command = { command: node.command, title: node.label };
      return item;
    }
    const key = repositoryKey(node.repository);
    if (node.kind === 'repository') {
      const { owner, repo, clonePath } = node.repository;
      const item = new vscode.TreeItem(`${owner}/${repo}`, Collapsed);
      item.id = key;
      item.description = clonePath;
      item.tooltip = clonePath;
      item.iconPath = new vscode.ThemeIcon('repo');
      return item;
    }
    if (node.kind === 'group') {
      const item = new vscode.TreeItem(groupLabels[node.group].title, node.group === 'all' ? Collapsed : Expanded);
      item.id = `${key}\n${node.group}`;
      item.description = String(node.pullRequests.length);
      return item;
    }
    const { number, title, author, draft } = node.pullRequest;
    const item = new vscode.TreeItem(plainText(`#${number} ${title}`));
    item.id = `${key}\n${node.group}\n${number}`;
    item.description = draft ? `Draft · ${author}` : author;
    item.tooltip = plainText(`#${number} ${title}`) + `\n${draft ? 'Draft by' : 'By'} ${author}`;
    item.iconPath = new vscode.ThemeIcon(draft ? 'git-pull-request-draft' : 'git-pull-request');
    item.command = { command: 'prReviewer.openPullRequest', title: 'Open for Review', arguments: [number, node.repository] };
    return item;
  }

  private async roots(): Promise<ListNode[]> {
    const [repositories, token] = await Promise.all([findOpenRepositories(), this.environment.findToken()]);
    if (token !== this.token) this.loader.clear();
    this.token = token;
    this.state = repositories.length === 0 ? 'noRepository' : token ? 'ready' : 'signedOut';
    await vscode.commands.executeCommand('setContext', 'prReviewer.listState', this.state);
    const [first, ...others] = repositories;
    if (!first || !token) return [];
    return others.length > 0 ? repositories.map((repository) => ({ kind: 'repository', repository })) : this.contents(first);
  }

  private async contents(repository: LocalRepository): Promise<ListNode[]> {
    const { groups, error } = await this.loader.get(repository);
    const nodes: ListNode[] = error === undefined ? [] : errorNodes(error);
    if (groups) {
      for (const group of ['review', 'mine', 'all'] as const) nodes.push({ kind: 'group', repository, group, pullRequests: groups[group] });
    }
    return nodes;
  }
}

function errorNodes(error: unknown): ListNode[] {
  const kind = error instanceof GitHubError ? error.kind : undefined;
  const nodes: ListNode[] = [
    { kind: 'message', label: kind ? errorLabels[kind] : 'Could not load pull requests', detail: describe(error), icon: 'warning' },
  ];
  if (kind === 'unauthorized' || kind === 'sso') {
    nodes.push({ kind: 'message', label: 'Sign In Again', icon: 'sign-in', command: 'prReviewer.signIn' });
  }
  nodes.push({ kind: 'message', label: 'Try Again', icon: 'refresh', command: 'prReviewer.refreshPullRequests' });
  return nodes;
}

function describe(error: unknown): string {
  return redact(error instanceof Error ? error.message : String(error));
}

/** Drops control and text-direction characters, which could make a title read as something else. */
function plainText(text: string): string {
  return text.replace(/[\p{Cc}\p{Bidi_Control}]+/gu, ' ');
}

export function registerPullRequestList(environment: Environment, log: vscode.LogOutputChannel): { list: PullRequestList; disposable: vscode.Disposable } {
  const list = new PullRequestList(environment, log);
  const disposable = vscode.Disposable.from(
    vscode.window.registerTreeDataProvider('prReviewer.pullRequests', list),
    vscode.commands.registerCommand('prReviewer.refreshPullRequests', () => list.refresh()),
    vscode.commands.registerCommand('prReviewer.signIn', () => list.signIn()),
    environment.onDidChangeSession(() => void list.sessionChanged()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => list.refresh()),
  );
  return { list, disposable };
}
