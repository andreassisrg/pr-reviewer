import { watch } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import * as vscode from 'vscode';
import type { Environment } from '../environment';
import type { GitHubClient, PullRequestState } from '../github/client';
import { confirmFinish, describeLosses } from '../review/finishReview';
import { describeSize, folderSize } from '../review/folderSize';
import type { SessionStore, StoredReview } from '../review/session';
import { describeError, plainText } from '../treeMessages';

const viewId = 'prReviewer.storedReviews';

type Client = Pick<GitHubClient, 'getReviewState' | 'getPullRequestDetails'>;
interface CleanUpItem extends vscode.QuickPickItem { review: StoredReview }

/** The reviews that take up space on this computer, in the side bar of regular windows. */
export class StoredReviews implements vscode.TreeDataProvider<StoredReview> {
  /** Replaced in tests, which cannot click. */
  confirm = confirmFinish;
  choose: (items: CleanUpItem[]) => Thenable<readonly CleanUpItem[] | undefined> = chooseReviews;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly sizes = new Map<string, Promise<string>>();
  private shown = '';

  constructor(
    private readonly store: SessionStore, private readonly environment: Environment, private readonly client: Client,
    private readonly log: vscode.LogOutputChannel, private readonly report: (error: unknown) => void,
  ) {}

  register(): vscode.Disposable {
    const command = (name: string, run: (review?: StoredReview) => Promise<unknown>) =>
      vscode.commands.registerCommand(`prReviewer.${name}`, (review?: StoredReview) => run(review).catch(this.report));
    const stop = new AbortController();
    void this.follow(stop.signal);
    return vscode.Disposable.from(
      this.changed,
      { dispose: () => stop.abort() },
      vscode.window.registerTreeDataProvider(viewId, this),
      command('openStoredReview', async (review) => { if (review) await this.environment.openWindow(review.session.workspaceFile); }),
      command('finishReview', (review) => this.finish(review)),
      command('cleanUpReviews', () => this.cleanUp()),
    );
  }

  async getChildren(review?: StoredReview): Promise<StoredReview[]> {
    if (review) return [];
    const reviews = await this.store.list();
    void vscode.commands.executeCommand('setContext', 'prReviewer.hasStoredReviews', reviews.length > 0);
    return reviews;
  }

  // Labels, descriptions and tooltips stay plain strings: titles are untrusted.
  async getTreeItem(review: StoredReview): Promise<vscode.TreeItem> {
    const { session: { root, pullRequest }, open } = review;
    const { owner, repo, number, title } = pullRequest;
    const item = new vscode.TreeItem(plainText(`#${number} ${title}`));
    item.id = root;
    item.description = [open && 'Open', await this.sizeOf(root), `${owner}/${repo}`].filter(Boolean).join(' · ');
    item.tooltip = `${plainText(`#${number} ${title}`)}\n${owner}/${repo}\n${root}`;
    item.iconPath = new vscode.ThemeIcon(open ? 'eye' : 'archive');
    item.contextValue = open ? 'openReview' : 'storedReview';
    item.command = { command: 'prReviewer.openStoredReview', title: 'Open Review', arguments: [review] };
    return item;
  }

  /** Counted once for each window, because it hardly changes. */
  private sizeOf(root: string): Promise<string> {
    let size = this.sizes.get(root);
    if (!size) this.sizes.set(root, (size = folderSize(root).then(describeSize)));
    return size;
  }

  async finish(requested?: StoredReview): Promise<boolean> {
    const review = requested ?? (await this.pickReview());
    if (!review) return false;
    const { session } = review;
    const detail = await this.lossesOf(review);
    if (detail && !(await this.confirm(session.pullRequest.number, detail))) return false;
    await this.store.remove(session);
    this.changed.fire();
    return true;
  }

  private async pickReview(): Promise<StoredReview | undefined> {
    const reviews = (await this.store.list()).filter(({ open }) => !open);
    if (reviews.length === 0) {
      void vscode.window.showInformationMessage('There are no closed review windows left to finish.');
      return undefined;
    }
    return (await vscode.window.showQuickPick(reviews.map((review) => ({ label: labelOf(review), review })), { title: 'Finish Review' }))?.review;
  }

  private async lossesOf({ session: { pullRequest } }: StoredReview): Promise<string | undefined> {
    try {
      if (!(await this.environment.findToken())) throw new Error('Not signed in');
      return describeLosses(0, (await this.client.getReviewState(pullRequest)).pending?.draftCount ?? 0);
    } catch (error) {
      this.log.info(`Checking for pending comments: ${describeError(error)}`);
      return 'GitHub could not be asked about pending comments of yours. If there are any, they stay there.';
    }
  }

  /** Offers to remove the reviews of pull requests that ended. */
  async cleanUp(): Promise<void> {
    const reviews = (await this.store.list()).filter(({ open }) => !open);
    let unknown = 0;
    const items = await vscode.window.withProgress({ location: { viewId } }, () => Promise.all(reviews.map(async (review) => {
      const { pullRequest } = review.session;
      let state: PullRequestState;
      try {
        ({ state } = await this.client.getPullRequestDetails(pullRequest, pullRequest.number));
      } catch (error) {
        this.log.info(`Checking pull request #${pullRequest.number}: ${describeError(error)}`);
        unknown++;
        return undefined;
      }
      if (state !== 'closed' && state !== 'merged') return undefined;
      return {
        label: labelOf(review), description: `${state === 'merged' ? 'Merged' : 'Closed'} · ${await this.sizeOf(review.session.root)}`, picked: true, review,
      };
    })));
    const ended = items.filter((item) => item !== undefined);
    if (ended.length === 0) {
      void vscode.window.showInformationMessage(unknown > 0
        ? `GitHub could not be asked about ${unknown === 1 ? 'one review' : `${unknown} reviews`}. No other review belongs to a closed pull request.`
        : 'No review on this computer belongs to a closed or merged pull request.');
      return;
    }
    const chosen = await this.choose(ended);
    for (const { review } of chosen ?? []) await this.store.remove(review.session).catch(this.report);
    this.changed.fire();
  }

  /** Notices reviews that other windows prepare or finish, and completes the removals they could not. */
  private async follow(signal: AbortSignal): Promise<void> {
    const tidy = () => {
      this.store.sweep().then(() => this.refresh()).catch((error: unknown) => this.log.info(`Reading the reviews on disk: ${describeError(error)}`));
    };
    try {
      await this.store.sweep();
      await mkdir(this.store.storagePath, { recursive: true });
      let timer: NodeJS.Timeout | undefined;
      const watcher = watch(this.store.storagePath, { signal }, (event, name) => {
        // Windows in use refresh their files all the time, which is reported as a change.
        if (event !== 'rename' || name?.includes('.lock-') || timer) return;
        timer = setTimeout(() => {
          timer = undefined;
          tidy();
        }, 500);
      });
      // Programs of a closed window may keep its files busy for a while, and a crash announces nothing.
      const interval = setInterval(tidy, 60_000);
      signal.addEventListener('abort', () => { clearTimeout(timer); clearInterval(interval); });
      watcher.on('error', (error) => this.log.info(`Following the reviews on disk: ${describeError(error)}`));
    } catch (error) {
      this.log.info(`Following the reviews on disk: ${describeError(error)}`);
    }
    await this.refresh();
  }

  private async refresh(): Promise<void> {
    const reviews = await this.store.list();
    const now = JSON.stringify(reviews.map(({ session, open }) => [session.root, open]));
    if (now === this.shown) return;
    this.shown = now;
    void vscode.commands.executeCommand('setContext', 'prReviewer.hasStoredReviews', reviews.length > 0);
    this.changed.fire();
  }
}

function labelOf({ session: { pullRequest: { owner, repo, number, title } } }: StoredReview): string {
  // Quick picks turn $(name) into an icon.
  return plainText(`#${number} ${title}`).replaceAll('$(', '$\u200b(') + ` (${owner}/${repo})`;
}

function chooseReviews(items: CleanUpItem[]): Thenable<readonly CleanUpItem[] | undefined> {
  return vscode.window.showQuickPick(items, {
    title: 'Remove Reviews of Closed Pull Requests', canPickMany: true,
    placeHolder: 'Their files are removed from this computer. Nothing changes on GitHub or in your clone.',
  });
}
