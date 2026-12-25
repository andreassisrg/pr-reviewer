import * as vscode from 'vscode';
import type { Conversation } from '../comments/conversation';
import type { ReviewComments } from '../comments/reviewComments';
import type { Environment } from '../environment';
import type { SubmitReview } from '../submit/submitReview';
import type { Lease } from './lease';
import type { ReviewSession, SessionStore } from './session';

/** Ends the review shown in this window. Its files are removed once the window is closed. */
export class FinishReview {
  /** Replaced in tests, which cannot click a modal. */
  confirm = confirmFinish;
  private marking: Promise<void> | undefined;

  constructor(
    private readonly session: ReviewSession, private readonly store: SessionStore, private readonly lease: Lease,
    private readonly environment: Environment, private readonly conversation: Conversation, private readonly comments: ReviewComments,
    private readonly submit: SubmitReview,
  ) {}

  register(): vscode.Disposable {
    return vscode.commands.registerCommand('prReviewer.finishReview', () => this.finish());
  }

  async finish(): Promise<boolean> {
    const detail = describeLosses(this.comments.notSent().length, this.conversation.pending?.draftCount ?? 0, this.submit.hasUnsavedSummary);
    if (detail && !(await this.confirm(this.session.pullRequest.number, detail))) return false;
    await this.store.finish(this.session);
    // The user can still keep the window open, when VS Code asks before closing it. The review then goes on.
    const timer = setTimeout(() => { this.marking = this.store.keep(this.session); }, 60_000);
    timer.unref();
    await this.environment.closeWindow();
    return true;
  }

  /** Called when the window closes, with little time left. Other windows continue what this one cannot complete. */
  async closed(): Promise<void> {
    await this.marking;
    await this.lease.release();
    await this.store.sweep();
  }
}

/** What the user should know before a review is removed, or nothing. */
export function describeLosses(notSent: number, drafts: number, summary = false): string | undefined {
  const parts: string[] = [];
  if (notSent > 0) parts.push(`${notSent === 1 ? 'One comment was' : `${notSent} comments were`} not sent and will be lost.`);
  if (summary) parts.push('The summary you wrote was not submitted and will be lost.');
  if (drafts > 0) {
    parts.push(`Your review on GitHub was not submitted. ${drafts === 1 ? 'Its pending comment stays' : `Its ${drafts} pending comments stay`} there, ` +
      'and you can continue when you open this pull request again.');
  }
  return parts.length > 0 ? parts.join('\n\n') : undefined;
}

export async function confirmFinish(number: number, detail: string): Promise<boolean> {
  const finish = 'Finish Review';
  return (await vscode.window.showWarningMessage(`Finish the review of pull request #${number}?`, { modal: true, detail }, finish)) === finish;
}
