import * as vscode from 'vscode';
import type { Lines, ReviewComment, ReviewThread } from '../github/reviews';
import type { PullRequest } from '../github/client';
import { shaOf } from '../review/checkout';
import { withoutImages } from '../redact';
import type { DiffView } from '../review/diffView';
import type { ReviewSession } from '../review/session';
import { pairOf, type FilePair, type Side } from '../review/sideMap';
import { CommentError, type Conversation, type OutgoingComment, type Target } from './conversation';
import { insideOneHunk, readHunks, type Hunks } from './hunks';
import { findMovedLines } from './movedLines';
import { placeThread } from './placement';
import { TypedText } from './typedText';

/** Text GitHub did not confirm. It stays in an editor inside its thread until it is sent or discarded. */
class UnsentComment implements vscode.Comment {
  readonly contextValue: string;
  readonly author: vscode.CommentAuthorInformation;
  readonly label: string;
  body: string;

  constructor(readonly thread: vscode.CommentThread, readonly message: OutgoingComment, author: string, readonly mode: vscode.CommentMode) {
    const editing = mode === vscode.CommentMode.Editing;
    this.contextValue = editing ? 'unsent' : 'sending';
    this.label = editing ? 'Not sent' : 'Sending...';
    this.author = { name: author };
    this.body = message.body;
  }
}

type Report = (error: unknown, retry?: () => void) => void;

/** Shows the review threads in the diffs with VS Code's own comment widgets, and sends what is written there. */
export class ReviewComments {
  private readonly controller = vscode.comments.createCommentController('prReviewer.comments', 'Pull Request Review');
  private readonly typed = new TypedText();
  /** By id on GitHub. */
  readonly threads = new Map<string, vscode.CommentThread>();
  /** Threads created here, by the id of the comment they were sent with. */
  private readonly sent = new Map<string, vscode.CommentThread>();
  private readonly unsent = new Map<vscode.CommentThread, UnsentComment[]>();
  private readonly resolved = new Map<string, boolean>();
  private readonly hunks = new Map<string, Promise<Hunks>>();
  private readonly sending = new Set<Promise<void>>();
  /** Set while the files change. Holds the threads that were written in meanwhile, whose lines are uncertain. */
  private held: Set<vscode.CommentThread> | undefined;
  /** Texts that need a new place before they are sent. */
  private readonly moved = new WeakSet<OutgoingComment>();

  constructor(
    private readonly session: ReviewSession, private readonly view: DiffView,
    private readonly conversation: Conversation, private readonly report: Report,
  ) {
    this.controller.options = { prompt: 'Add a comment', placeHolder: 'Leave a comment' };
    this.offerRanges();
  }

  /** Setting it again makes VS Code ask again. */
  private offerRanges(): void {
    this.controller.commentingRangeProvider = { provideCommentingRanges: (document) => this.commentingRanges(document.uri) };
  }

  register(): vscode.Disposable {
    type Input = vscode.CommentReply | UnsentComment;
    const command = (name: string, run: (input: never) => unknown) => vscode.commands.registerCommand(`prReviewer.${name}`, run);
    return vscode.Disposable.from(
      this.controller,
      this.conversation.onDidChange(() => this.render()),
      command('addComment', (input: Input) => this.send(input, false)),
      command('startReview', (input: Input) => this.send(input, true)),
      command('addToReview', (input: Input) => this.send(input, true)),
      command('discardComment', (comment: UnsentComment) => this.discard(comment)),
      command('resolveThread', (thread: vscode.CommentThread) => this.setResolved(thread, true)),
      command('unresolveThread', (thread: vscode.CommentThread) => this.setResolved(thread, false)),
      command('refreshComments', () => this.refresh()),
      this.typed.register(),
    );
  }

  /** The comments that GitHub did not confirm. */
  notSent(): vscode.Comment[] {
    return [...this.unsent.values()].flat();
  }

  /** How many texts would be lost with this window. */
  countNotSent(): number {
    const failed = [...this.unsent.values()].flat().map(({ body }) => body);
    const typed = this.typed.all().filter((text) => !failed.includes(text));
    return failed.length + typed.length;
  }

  async refresh(): Promise<void> {
    try {
      await this.conversation.reload();
    } catch (error) {
      this.render();
      this.report(error, () => void this.refresh());
    }
  }

  /** Changes the files under review while no comment is on its way. What is written meanwhile is kept, not sent. */
  async whileHeld(work: () => Promise<void>): Promise<void> {
    this.held = new Set();
    try {
      await Promise.allSettled(this.sending);
      await work();
    } finally {
      this.held = undefined;
    }
  }

  /** Moves the texts that were not sent to where their lines are in the version now under review. */
  async sessionChanged(previous: PullRequest, renames: Record<Side, Map<string, string>>): Promise<void> {
    this.hunks.clear();
    this.offerRanges();
    const done = new Set<vscode.CommentThread>();
    for (let next; (next = [...this.unsent.keys()].find((thread) => !done.has(thread))); ) {
      // The others are placed again with everything else from GitHub.
      const placed = this.isOnGitHub(next) ? next : await this.relocate(next, previous, renames);
      done.add(next).add(placed);
      for (const { message } of this.unsent.get(placed) ?? []) this.moved.add(message);
    }
  }

  private async relocate(
    thread: vscode.CommentThread, previous: PullRequest, renames: Record<Side, Map<string, string>>,
  ): Promise<vscode.CommentThread> {
    const found = this.view.locate(thread.uri);
    if (!found) return thread;
    const { side } = found;
    const [from, to] = [shaOf(previous, side), shaOf(this.session.pullRequest, side)];
    if (from === to) return thread;
    const path = renames[side].get(found.path) ?? found.path;
    const exists = await this.view.exists({ side, path });
    let range: vscode.Range | undefined;
    if (exists && thread.range && !this.held?.has(thread)) {
      const lines = { start: thread.range.start.line + 1, end: thread.range.end.line + 1 };
      const moved = await findMovedLines(this.session.root, `${from}:${found.path}`, `${to}:${path}`, lines).catch(() => undefined);
      range = moved && toRange(moved);
    }
    const lost = thread.range !== undefined && range === undefined;
    const uri = this.view.uri(side, exists ? this.view.map.pair({ side, path }) : { base: undefined, head: undefined }, path);
    const placed = uri.toString() === thread.uri.toString() ? thread : this.move(thread, uri);
    placed.range = range;
    if (lost) placed.label = exists ? 'Not sent · Its lines changed, so it is now about the whole file' : 'Not sent · Its file was removed';
    return placed;
  }

  /** VS Code cannot move a thread to another file, so another thread takes over its contents. */
  private move(thread: vscode.CommentThread, uri: vscode.Uri): vscode.CommentThread {
    const next = this.controller.createCommentThread(uri, thread.range as vscode.Range, []);
    const texts = (this.unsent.get(thread) ?? []).map(({ message, mode }) => this.unsentComment(next, message, mode));
    this.unsent.delete(thread);
    if (texts.length > 0) this.unsent.set(next, texts);
    for (const shown of [this.threads, this.sent]) for (const [id, known] of shown) if (known === thread) shown.set(id, next);
    next.comments = [...thread.comments.filter((comment) => !(comment instanceof UnsentComment)), ...texts];
    next.canReply = thread.canReply;
    next.label = thread.label;
    next.collapsibleState = thread.collapsibleState;
    thread.dispose();
    return next;
  }

  async commentingRanges(uri: vscode.Uri): Promise<vscode.CommentingRanges | undefined> {
    const found = this.changedFile(uri);
    if (!found) return undefined;
    const lines = await this.hunksOf(found.pair).then((hunks) => hunks[found.side], () => []);
    return {
      // A file comment has no side on GitHub, so it is offered only where it will be shown.
      enableFileComments: found.side === 'head' || found.pair.head === undefined,
      ranges: lines.map(toRange),
    };
  }

  private changedFile(uri: vscode.Uri): { side: Side; pair: FilePair } | undefined {
    const found = this.view.locate(uri);
    const pair = found && this.session.files.map(pairOf).find((candidate) => candidate[found.side] === found.path);
    return pair && { side: found.side, pair };
  }

  private hunksOf(pair: FilePair): Promise<Hunks> {
    const key = `${pair.base}\n${pair.head}`;
    let hunks = this.hunks.get(key);
    if (!hunks) {
      hunks = readHunks(this.session, pair);
      this.hunks.set(key, hunks);
      hunks.catch(() => this.hunks.delete(key));
    }
    return hunks;
  }

  private async targetOf(thread: vscode.CommentThread): Promise<Target> {
    for (const [threadId, shown] of this.threads) if (shown === thread) return { threadId };
    const found = this.changedFile(thread.uri);
    if (!found) throw new CommentError('GitHub only accepts comments on files changed by this pull request.');
    const path = found.pair.head ?? found.pair.base ?? '';
    const side = found.side === 'base' ? 'LEFT' : 'RIGHT';
    if (!thread.range) return { path, side };
    const lines = { start: thread.range.start.line + 1, end: thread.range.end.line + 1 };
    if (!insideOneHunk((await this.hunksOf(found.pair))[found.side], lines)) {
      throw new CommentError('GitHub only accepts comments on changed lines and the few lines around them.');
    }
    return { path, side, lines };
  }

  private send(input: vscode.CommentReply | UnsentComment, draft: boolean): Promise<void> {
    const sending = this.deliver(input, draft).finally(() => this.sending.delete(sending));
    this.sending.add(sending);
    return sending;
  }

  private async deliver(input: vscode.CommentReply | UnsentComment, draft: boolean): Promise<void> {
    const { thread } = input;
    const retried = input instanceof UnsentComment ? input : undefined;
    const body = 'text' in input ? input.text : input.body;
    if (!body.trim()) return;

    // Placeholder target: replaced below, where a problem with it also keeps the text.
    const message: OutgoingComment = retried?.message ?? { target: { threadId: '' }, body };
    message.body = body;
    if (this.held) {
      if (!this.unsent.has(thread)) this.held.add(thread);
      this.replaceUnsent(thread, retried, this.unsentComment(thread, message, vscode.CommentMode.Editing));
      this.report(new CommentError('The review is being updated. Your text was kept: send it again when the update ends.'));
      return;
    }
    const sending = retried && this.unsentComment(thread, message, vscode.CommentMode.Preview);
    if (retried && sending) this.replaceUnsent(thread, retried, sending);
    try {
      // A comment that was already tried keeps its target, which is how it is recognized on GitHub.
      if (!message.attempt || this.moved.has(message)) message.target = await this.targetOf(thread);
      this.moved.delete(message);
      const id = await this.conversation.send(message, draft);
      this.sent.set(id, thread);
      this.typed.forget(body);
      this.replaceUnsent(thread, sending, undefined);
      const arrived = this.conversation.threads.find(({ comments }) => comments.some((comment) => comment.id === id));
      const shown = arrived && this.threads.get(arrived.id);
      // It had arrived without us knowing, and is already shown in a thread of its own.
      if (shown && shown !== thread) thread.dispose();
      // Shown right away, in case the refresh below fails.
      const known = thread.comments.some((comment) => comment instanceof SentComment && comment.id === id);
      if (!known) {
        const comment = { id, author: this.author, body, createdAt: new Date().toISOString(), pending: draft, mine: true };
        thread.comments = [...thread.comments, new SentComment(comment)];
        if (!this.isOnGitHub(thread)) thread.canReply = false;
      }
    } catch (error) {
      this.replaceUnsent(thread, sending, this.unsentComment(thread, message, vscode.CommentMode.Editing));
      this.report(error);
      return;
    }
    await this.refresh();
  }

  private get author(): string {
    return this.conversation.viewer ?? 'You';
  }

  private unsentComment(thread: vscode.CommentThread, message: OutgoingComment, mode: vscode.CommentMode): UnsentComment {
    return new UnsentComment(thread, message, this.author, mode);
  }

  private replaceUnsent(thread: vscode.CommentThread, previous: UnsentComment | undefined, next: UnsentComment | undefined): void {
    const kept = (this.unsent.get(thread) ?? []).filter((comment) => comment !== previous);
    const unsent = next ? [...kept, next] : kept;
    if (unsent.length > 0) this.unsent.set(thread, unsent);
    else this.unsent.delete(thread);
    thread.comments = [...thread.comments.filter((comment) => !(comment instanceof UnsentComment)), ...unsent];
    if (!this.isOnGitHub(thread)) thread.canReply = unsent.length === 0;
  }

  private isOnGitHub(thread: vscode.CommentThread): boolean {
    return [...this.threads.values()].includes(thread);
  }

  private discard(comment: UnsentComment): void {
    this.replaceUnsent(comment.thread, comment, undefined);
    if (comment.thread.comments.length === 0) comment.thread.dispose();
  }

  private async setResolved(thread: vscode.CommentThread, resolved: boolean): Promise<void> {
    const id = [...this.threads].find(([, shown]) => shown === thread)?.[0];
    if (!id) return;
    try {
      await this.conversation.setResolved(id, resolved);
    } catch (error) {
      this.report(error);
      return;
    }
    await this.refresh();
  }

  private render(): void {
    void vscode.commands.executeCommand('setContext', 'prReviewer.pendingReview', this.conversation.pending !== undefined);
    const listed = new Set(this.conversation.threads.map(({ id }) => id));
    for (const [id, shown] of this.threads) {
      if (listed.has(id) || this.unsent.has(shown)) continue;
      shown.dispose();
      this.threads.delete(id);
      this.resolved.delete(id);
    }
    for (const thread of this.conversation.threads) this.show(thread);
  }

  private show(thread: ReviewThread): void {
    const { headSha } = this.session.pullRequest;
    const { side, pair, lines, outdated } = placeThread(thread, this.session.files, headSha, this.conversation.latestSha);
    const uri = this.view.uri(side, pair ?? { base: undefined, head: undefined }, thread.path);
    const range = lines && toRange(lines);

    let shown = this.threads.get(thread.id) ?? thread.comments.map(({ id }) => this.sent.get(id)).find((local) => local !== undefined);
    if (shown && shown.uri.toString() !== uri.toString()) {
      const texts = this.unsent.get(shown);
      if (!texts) {
        shown.dispose();
        shown = undefined;
      } else if (texts.every(({ mode }) => mode === vscode.CommentMode.Editing)) {
        shown = this.move(shown, uri);
      }
    }
    if (!shown) {
      // Without a range VS Code shows the thread at the top of the file. Its types do not say so here.
      shown = this.controller.createCommentThread(uri, range as vscode.Range, []);
      shown.collapsibleState = thread.resolved || outdated
        ? vscode.CommentThreadCollapsibleState.Collapsed : vscode.CommentThreadCollapsibleState.Expanded;
    } else if (this.resolved.get(thread.id) === false && thread.resolved) {
      shown.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
    }
    this.threads.set(thread.id, shown);
    this.resolved.set(thread.id, thread.resolved);
    for (const { id } of thread.comments) this.sent.delete(id);

    if (range ? !shown.range?.isEqual(range) : shown.range) shown.range = range;
    shown.comments = [...thread.comments.map((comment) => new SentComment(comment)), ...(this.unsent.get(shown) ?? [])];
    shown.canReply = thread.canReply;
    shown.state = thread.resolved ? vscode.CommentThreadState.Resolved : vscode.CommentThreadState.Unresolved;
    shown.contextValue = thread.canResolve ? 'canResolve' : thread.canUnresolve ? 'canUnresolve' : '';
    shown.label = [
      outdated && 'Outdated',
      thread.subject === 'file' && 'File comment',
      thread.resolved && (thread.resolvedBy ? `Resolved by ${thread.resolvedBy}` : 'Resolved'),
    ].filter(Boolean).join(' · ') || undefined;
  }
}

class SentComment implements vscode.Comment {
  readonly id: string;
  readonly mode = vscode.CommentMode.Preview;
  readonly body: vscode.MarkdownString;
  readonly author: vscode.CommentAuthorInformation;
  readonly label: string | undefined;
  readonly timestamp: Date;

  constructor({ id, author, body, createdAt, pending }: ReviewComment) {
    this.id = id;
    // Written by anyone on GitHub: no commands and no HTML.
    this.body = new vscode.MarkdownString(withoutImages(body));
    this.body.isTrusted = false;
    this.body.supportHtml = false;
    this.author = { name: author };
    this.label = pending ? 'Pending' : undefined;
    this.timestamp = new Date(createdAt);
  }
}

function toRange({ start, end }: Lines): vscode.Range {
  return new vscode.Range(start - 1, 0, end - 1, 0);
}

