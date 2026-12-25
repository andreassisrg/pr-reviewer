import * as vscode from 'vscode';
import type { Conversation } from '../comments/conversation';
import type { ReviewComments } from '../comments/reviewComments';
import type { DependencySetup } from '../dependencies/dependencySetup';
import type { Environment } from '../environment';
import type { GitHubClient, PullRequest } from '../github/client';
import { notify } from '../notify';
import { describeError } from '../treeMessages';
import { readRenames, type Versions } from './checkout';
import type { DiffView } from './diffView';
import { RestoreError, type ReviewSession, type SessionStore } from './session';

export type PullRequestSource = Pick<GitHubClient, 'getPullRequest'>;

interface Parts {
  session: ReviewSession;
  store: SessionStore;
  environment: Environment;
  client: PullRequestSource;
  conversation: Conversation;
  comments: ReviewComments;
  dependencies: DependencySetup;
  view: DiffView;
  log: vscode.LogOutputChannel;
  report: (error: unknown, retry?: () => void) => void;
}

const interval = 2 * 60_000;
const intervalAfterProblem = 10 * 60_000;

/** Notices when the pull request moves on, and moves the review along only when the user asks. */
export class ReviewUpdates {
  private readonly updated = new vscode.EventEmitter<void>();
  /** The session now describes another version. It is still the same object, with other contents. */
  readonly onDidUpdate = this.updated.event;
  private nextCheck = 0;
  private announced = '';
  private checking: Promise<void> | undefined;
  private updating: Promise<boolean> | undefined;

  constructor(private readonly parts: Parts) {}

  register(): vscode.Disposable {
    const { conversation, session } = this.parts;
    const timer = setInterval(() => this.poll(), 30_000);
    this.poll();
    return vscode.Disposable.from(
      this.updated,
      { dispose: () => clearInterval(timer) },
      vscode.window.onDidChangeWindowState(() => this.poll()),
      conversation.onDidChange(() => { if (conversation.latestSha !== session.pullRequest.headSha) void this.check(); }),
      vscode.commands.registerCommand('prReviewer.updateReview', () => this.update()),
    );
  }

  /** Asks GitHub for the latest version, and tells the user about each new one once. */
  check(): Promise<void> {
    this.checking ??= this.look().finally(() => { this.checking = undefined; });
    return this.checking;
  }

  /** Moves the review to the latest version. Returns whether it changed. */
  update(): Promise<boolean> {
    this.updating ??= this.run().finally(() => { this.updating = undefined; });
    return this.updating;
  }

  private poll(): void {
    if (vscode.window.state.focused && Date.now() >= this.nextCheck) void this.check();
  }

  private async look(): Promise<void> {
    const { session, environment, client, conversation, log } = this.parts;
    this.nextCheck = Date.now() + interval;
    // Only an account that is already there: this runs without the user asking.
    if (this.updating || !(await environment.findToken())) return;
    let latest: PullRequest;
    try {
      latest = await client.getPullRequest(session.pullRequest, session.pullRequest.number);
    } catch (error) {
      this.nextCheck = Date.now() + intervalAfterProblem;
      log.info(`Checking for new commits: ${describeError(error)}`);
      return;
    }
    if (this.updating) return;
    conversation.outdated = !isSame(latest, session.pullRequest);
    const version = `${latest.headSha} ${latest.mergeBaseSha}`;
    if (!conversation.outdated || this.announced === version) return;
    this.announced = version;
    void this.offer(latest);
  }

  private async offer({ number, headSha }: PullRequest): Promise<void> {
    const update = 'Update';
    const news = headSha === this.parts.session.pullRequest.headSha ? 'is now compared with another base' : 'has new commits';
    const choice = await notify.info(
      `Pull request #${number} ${news}. This review still shows the version you opened.`, update);
    if (choice === update) await this.update();
  }

  private async run(): Promise<boolean> {
    const { session, report } = this.parts;
    return vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Updating pull request #${session.pullRequest.number}`, cancellable: true },
      async (_progress, cancellation) => {
        const controller = new AbortController();
        cancellation.onCancellationRequested(() => controller.abort());
        try {
          return await this.moveToLatest(controller.signal);
        } catch (error) {
          if (!controller.signal.aborted || error instanceof RestoreError) report(error, () => void this.update());
          return false;
        }
      },
    );
  }

  private async moveToLatest(signal: AbortSignal): Promise<boolean> {
    const { session, store, environment, client, conversation, comments, dependencies } = this.parts;
    const latest = await client.getPullRequest(session.pullRequest, session.pullRequest.number);
    if (isSame(latest, session.pullRequest)) {
      conversation.outdated = false;
      void notify.info('This review already shows the latest version of the pull request.');
      return false;
    }
    const source = await environment.fetchSource(latest);
    await store.update(session, { pullRequest: latest, ...source, signal }, (work) =>
      dependencies.whileHeld(() => comments.whileHeld(() => conversation.whileHeld(async () => this.show(await work())))));
    this.announced = '';
    conversation.outdated = false;
    this.updated.fire();
    // Reports its own problems.
    await comments.refresh();
    return true;
  }

  /** The files on disk have already changed, so problems here must not look like a failed update. */
  private async show({ pullRequest, files, ambiguous }: ReviewSession): Promise<void> {
    const { session, comments, view, log } = this.parts;
    const previous = { ...session.pullRequest };
    // Changed in place, because every part of the window holds on to it.
    Object.assign(session.pullRequest, pullRequest);
    session.files = files;
    session.ambiguous = ambiguous;
    const [base, head] = await Promise.all([
      readRenames(session.root, previous.mergeBaseSha, pullRequest.mergeBaseSha),
      readRenames(session.root, previous.headSha, pullRequest.headSha),
    ]).catch(() => [new Map<string, string>(), new Map<string, string>()] as const);
    for (const part of [view, comments]) {
      try {
        await (part === view ? view.sessionChanged({ base, head }) : comments.sessionChanged(previous, { base, head }));
      } catch (error) {
        log.error(`Showing the updated files: ${describeError(error)}`);
      }
    }
  }
}

function isSame(a: Versions, b: Versions): boolean {
  return a.headSha === b.headSha && a.mergeBaseSha === b.mergeBaseSha;
}
