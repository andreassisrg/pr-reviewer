import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { Environment } from '../environment';
import { overallState, type Check, type CheckState } from '../github/checks';
import { GitHubClient, GitHubError, type PullRequestState } from '../github/client';
import type { ReviewSession } from '../review/session';
import { describeError, errorMessages, messageItem, plainText, type MessageNode } from '../treeMessages';
import { descriptionPage } from './description';
import { openLinkCommandFor } from './links';
import { OverviewLoader } from './loader';

export type OverviewNode =
  | { kind: 'title' | 'state' | 'branches' | 'description' | 'checks' | 'link' }
  | { kind: 'check'; check: Check }
  | MessageNode;

const viewId = 'prReviewer.overview';
const refreshCommand = 'prReviewer.refreshOverview';

const icon = (id: string, color?: string) => new vscode.ThemeIcon(id, color ? new vscode.ThemeColor(color) : undefined);

const states: Record<PullRequestState, { label: string; icon: vscode.ThemeIcon }> = {
  open: { label: 'Open', icon: icon('git-pull-request', 'charts.green') },
  draft: { label: 'Draft', icon: icon('git-pull-request-draft', 'descriptionForeground') },
  closed: { label: 'Closed', icon: icon('git-pull-request-closed', 'charts.red') },
  merged: { label: 'Merged', icon: icon('git-merge', 'charts.purple') },
};

const checkIcons: Record<CheckState | 'none', vscode.ThemeIcon> = {
  success: icon('pass', 'testing.iconPassed'),
  failure: icon('error', 'testing.iconFailed'),
  pending: icon('clock', 'charts.yellow'),
  neutral: icon('circle-slash', 'descriptionForeground'),
  none: icon('circle-slash', 'descriptionForeground'),
};

/** What GitHub says about the pull request under review. */
export class Overview implements vscode.TreeDataProvider<OverviewNode> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  readonly loader: OverviewLoader;
  panel?: vscode.WebviewPanel;
  private shownPage = '';

  constructor(private readonly session: ReviewSession, private readonly environment: Environment, private readonly log: vscode.LogOutputChannel) {
    const { pullRequest } = session;
    const client = new GitHubClient(async () => {
      const token = await environment.findToken();
      if (!token) throw new GitHubError('unauthorized');
      return token;
    }, environment.apiUrl);
    this.loader = new OverviewLoader({
      details: () => client.getPullRequestDetails(pullRequest, pullRequest.number),
      checks: () => client.getChecks(pullRequest, pullRequest.headSha),
    }, () => this.show());
  }

  register(): vscode.Disposable {
    const tree = vscode.window.createTreeView(viewId, { treeDataProvider: this });
    this.loader.setVisible(tree.visible);
    return vscode.Disposable.from(
      tree,
      tree.onDidChangeVisibility(({ visible }) => this.loader.setVisible(visible)),
      vscode.commands.registerCommand(refreshCommand, () => this.refresh()),
      vscode.commands.registerCommand('prReviewer.showDescription', () => this.showDescription()),
      vscode.commands.registerCommand('prReviewer.signIn', () => this.signIn()),
      this.environment.onDidChangeSession(() => {
        // Without a problem to solve, a session of another extension changes nothing here.
        if (this.loader.error !== undefined) void this.refresh();
      }),
      { dispose: () => { this.loader.dispose(); this.panel?.dispose(); } },
    );
  }

  refresh(): Thenable<void> {
    return vscode.window.withProgress({ location: { viewId } }, () => this.loader.refresh());
  }

  getChildren(node?: OverviewNode): OverviewNode[] {
    const { details, checks, error } = this.loader;
    if (node) return node.kind === 'checks' ? (checks ?? []).map((check) => ({ kind: 'check', check })) : [];
    const nodes: OverviewNode[] = error === undefined ? [] : errorMessages(error, 'Could not load the pull request', refreshCommand);
    nodes.push({ kind: 'title' }, { kind: 'state' });
    if (details) nodes.push({ kind: 'branches' }, { kind: 'description' });
    if (checks) nodes.push({ kind: 'checks' });
    nodes.push({ kind: 'link' });
    return nodes;
  }

  // Labels, descriptions and tooltips stay plain strings: everything from GitHub is untrusted.
  getTreeItem(node: OverviewNode): vscode.TreeItem {
    if (node.kind === 'message') return messageItem(node);
    if (node.kind === 'check') return checkItem(node.check);
    const { details, checks = [] } = this.loader;
    const item = new vscode.TreeItem('');
    item.id = node.kind;
    switch (node.kind) {
      case 'title':
        item.label = this.title;
        item.tooltip = this.title;
        item.iconPath = details ? states[details.state].icon : icon('git-pull-request');
        break;
      case 'state': {
        const author = plainText(details?.author ?? this.session.pullRequest.author);
        item.label = details ? states[details.state].label : author;
        item.description = details ? `by ${author}` : 'Author';
        item.iconPath = icon('account');
        break;
      }
      case 'branches': {
        const { base = '', head = '' } = details ?? {};
        item.label = plainText(`${base} ← ${head}`);
        item.tooltip = plainText(`Merges ${head} into ${base}`);
        item.iconPath = icon('git-branch');
        break;
      }
      case 'description':
        item.label = 'Description';
        item.description = details?.descriptionHtml.trim() ? undefined : 'None provided';
        item.tooltip = 'Show the description';
        item.iconPath = icon('book');
        item.command = { command: 'prReviewer.showDescription', title: 'Show Description' };
        break;
      case 'checks':
        item.label = 'Checks';
        item.description = summarize(checks);
        item.iconPath = checkIcons[overallState(checks)];
        if (checks.length > 0) item.collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
        break;
      case 'link':
        item.label = 'Open on GitHub';
        item.iconPath = icon('link-external');
        item.command = openLinkCommandFor(this.session.pullRequest.url);
    }
    return item;
  }

  showDescription(): void {
    if (!this.loader.details) return;
    if (!this.panel) {
      this.panel = vscode.window.createWebviewPanel('prReviewer.description', `Description (PR #${this.session.pullRequest.number})`,
        vscode.ViewColumn.Active, { enableScripts: false, enableForms: false, enableCommandUris: false, localResourceRoots: [], enableFindWidget: true });
      this.panel.onDidDispose(() => { this.panel = undefined; });
      this.shownPage = '';
    }
    this.renderDescription();
    this.panel.reveal();
  }

  private get title(): string {
    const { number, title } = this.session.pullRequest;
    return plainText(`#${number} ${this.loader.details?.title ?? title}`);
  }

  private show(): void {
    if (this.loader.error !== undefined) this.log.warn(`Loading the overview: ${describeError(this.loader.error)}`);
    this.renderDescription();
    this.changed.fire();
  }

  private renderDescription(): void {
    const { details } = this.loader;
    if (!this.panel || !details) return;
    const content = `${this.title}\n${details.descriptionHtml}`;
    if (content === this.shownPage) return; // Setting the same page again would lose the reader's place.
    this.shownPage = content;
    this.panel.webview.html = descriptionPage(this.title, details.descriptionHtml, randomBytes(16).toString('hex'));
  }

  private async signIn(): Promise<void> {
    try {
      await this.environment.signIn();
    } catch (error) {
      this.log.info(`Sign in was not completed: ${describeError(error)}`);
      return;
    }
    await this.refresh();
  }
}

function checkItem({ id, name, state, detail, url }: Check): vscode.TreeItem {
  const item = new vscode.TreeItem(plainText(name));
  item.id = id;
  item.description = plainText(detail);
  item.iconPath = checkIcons[state];
  item.command = openLinkCommandFor(url);
  item.tooltip = `${plainText(name)}\n${plainText(detail)}${item.command ? '' : '\nThis check has no link'}`;
  return item;
}

function summarize(checks: readonly Check[]): string {
  if (checks.length === 0) return 'None';
  const count = (wanted: CheckState) => checks.filter(({ state }) => state === wanted).length;
  return ([['failure', 'failed'], ['pending', 'pending'], ['neutral', 'neutral'], ['success', 'passed']] as const)
    .filter(([state]) => count(state) > 0).map(([state, label]) => `${count(state)} ${label}`).join(', ');
}
