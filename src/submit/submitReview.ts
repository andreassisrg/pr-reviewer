import * as vscode from 'vscode';
import { CommentError, type Conversation, type OutgoingReview } from '../comments/conversation';
import type { ReviewComments } from '../comments/reviewComments';
import { GitHubError, type PullRequest } from '../github/client';
import type { ReviewEvent, ReviewState, SubmittedReview } from '../github/reviews';
import { ReviewForm, type FormHandler, type FormInput, type FormState } from './reviewForm';
import { allowedEvents, describe, drafts, eventLabels, findProblem, warnings } from './rules';

const submittedAs: Record<ReviewEvent, string> = {
  APPROVE: 'You approved', REQUEST_CHANGES: 'You requested changes on', COMMENT: 'You reviewed',
};

/** Submits or discards the account's review, from the command palette, the status bar and the editor title. */
export class SubmitReview implements FormHandler {
  input: FormInput = { event: 'COMMENT', summary: '' };
  private readonly form = new ReviewForm(this);
  private readonly status = vscode.window.createStatusBarItem('prReviewer.submitReview', vscode.StatusBarAlignment.Left);
  /** Kept between attempts, which is how a review that already arrived is recognized. */
  private outgoing: OutgoingReview | undefined;
  /** The summary saved on GitHub, as last put in the form. */
  private saved = '';
  private busy = false;
  private error: string | undefined;

  constructor(
    private readonly pull: PullRequest, private readonly conversation: Conversation,
    private readonly comments: Pick<ReviewComments, 'notSent' | 'refresh'>,
    private readonly report: (error: unknown, retry?: () => void) => void,
  ) {}

  register(): vscode.Disposable {
    this.status.name = 'Pull Request Review';
    this.status.command = 'prReviewer.submitReview';
    this.showStatus();
    this.status.show();
    return vscode.Disposable.from(
      this.status,
      { dispose: () => this.form.close() },
      this.conversation.onDidChange(() => this.refresh()),
      vscode.commands.registerCommand('prReviewer.submitReview', () => this.open()),
      vscode.commands.registerCommand('prReviewer.discardReview', () => this.discard()),
    );
  }

  get statusText(): string {
    return this.status.text;
  }

  /** Whether the summary has text that is not on GitHub. */
  get hasUnsavedSummary(): boolean {
    return this.input.summary.trim() !== '' && this.input.summary !== this.saved;
  }

  state(): FormState {
    const { current } = this.conversation;
    return {
      heading: `Submit review of #${this.pull.number}: ${this.pull.title}`,
      notes: current ? describe(this.pull, current) : [],
      events: current ? allowedEvents(current) : ['COMMENT'],
      canDiscard: current?.pending !== undefined,
      busy: this.busy,
      error: this.error,
    };
  }

  async open(): Promise<void> {
    if (!this.form.visible && !(await this.reload(() => void this.open()))) return;
    this.form.show();
  }

  async submit(): Promise<void> {
    const { current } = this.conversation;
    if (this.busy || !current) return;
    const { event, summary } = this.input;
    const reviewedSha = this.pull.headSha;
    // Trying the same again may find that it had arrived, and then the drafts are no longer pending.
    const last = this.outgoing?.attempt?.tried.at(-1);
    const again = last?.event === event && last.body === summary;
    this.error = again ? undefined : findProblem(event, summary, current);
    if (this.error) return this.form.update();
    await this.whileBusy(async () => {
      if (!(await this.confirmed(event, current))) return;
      this.outgoing = Object.assign(this.outgoing ?? {}, { event, body: summary, basis: current, reviewedSha });
      const review = await this.conversation.submit(this.outgoing);
      this.outgoing = undefined;
      this.input = { event: 'COMMENT', summary: '' };
      this.saved = '';
      this.form.close();
      void this.announce(event, review);
      await this.comments.refresh();
    });
  }

  async discard(): Promise<void> {
    if (this.busy) return;
    await this.whileBusy(async () => {
      if (!(await this.reload(() => void this.discard()))) return;
      const { current } = this.conversation;
      if (!current?.pending) return void vscode.window.showInformationMessage('You have no pending review on this pull request.');
      const { draftCount } = current.pending;
      const action = 'Delete Review';
      const choice = await vscode.window.showWarningMessage(
        `Delete your pending review with ${drafts(draftCount)}?`,
        { modal: true, detail: 'This deletes it from GitHub, including anything written on the website. It cannot be undone.' },
        action,
      );
      if (choice !== action) return;
      await this.conversation.discardPending(current);
      void vscode.window.showInformationMessage(`Pending review deleted, with ${drafts(draftCount)}.`);
      await this.comments.refresh();
    });
  }

  private async reload(retry: () => void): Promise<boolean> {
    try {
      await this.conversation.reload();
      return true;
    } catch (error) {
      this.report(error, retry);
      return false;
    }
  }

  private async whileBusy(work: () => Promise<void>): Promise<void> {
    this.busy = true;
    this.error = undefined;
    this.form.update();
    try {
      await work();
    } catch (error) {
      this.error = this.explain(error);
      // Its own problems are explained in the form. The others may need the log or another sign-in.
      if (!(error instanceof CommentError) || !this.form.visible) this.report(error);
    } finally {
      this.busy = false;
      this.form.update();
    }
  }

  private explain(error: unknown): string {
    const message = error instanceof CommentError || error instanceof GitHubError ? error.message : 'Something went wrong.';
    const closed = error instanceof GitHubError && error.kind === 'rejected' && this.conversation.current?.status !== 'OPEN';
    return closed && this.input.event !== 'COMMENT' ? `${message} This pull request is no longer open. Try "Comment" instead.` : message;
  }

  private async confirmed(event: ReviewEvent, state: ReviewState): Promise<boolean> {
    const found = warnings(this.pull, state, event, this.comments.notSent().length);
    if (found.length === 0) return true;
    const action = `${eventLabels[event]} Anyway`;
    const question = event === 'APPROVE' ? 'Approve this pull request?' : 'Submit this review?';
    return (await vscode.window.showWarningMessage(question, { modal: true, detail: found.join('\n\n') }, action)) === action;
  }

  private async announce(event: ReviewEvent, { url }: SubmittedReview): Promise<void> {
    const open = 'Open on GitHub';
    const choice = await vscode.window.showInformationMessage(`${submittedAs[event]} pull request #${this.pull.number}.`, open);
    if (choice === open) await vscode.env.openExternal(vscode.Uri.parse(url));
  }

  private refresh(): void {
    this.showStatus();
    const saved = this.conversation.pending?.body ?? '';
    const untouched = this.input.summary === this.saved && saved !== this.saved;
    if (untouched) {
      this.input = { ...this.input, summary: saved };
      this.saved = saved;
    }
    this.form.update(untouched);
  }

  private showStatus(): void {
    const count = this.conversation.pending?.draftCount ?? 0;
    this.status.text = count > 0 ? `$(checklist) Submit Review (${count})` : '$(checklist) Submit Review';
    this.status.tooltip = this.conversation.pending
      ? `Your pending review has ${drafts(count)}` : 'Approve, request changes or comment on this pull request';
  }
}
