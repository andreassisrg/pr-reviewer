import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { Conversation } from '../../../src/comments/conversation';
import type { ReviewComments } from '../../../src/comments/reviewComments';
import { folder, until } from '../window';
import { extensionId } from '../../extensionId';

type Stored = { threads: { path: string; side: string; line: number | null; comments: { body: string; state: string }[] }[]; pending?: { commitSha: string } };

describe('review comments, in a window that is not trusted', () => {
  let conversation: Conversation;
  let comments: ReviewComments;
  const main = (side: 'Base' | 'PR #7') => vscode.Uri.joinPath(folder(side), 'src/main.ts');

  before(async () => {
    assert.equal(vscode.workspace.isTrusted, false);
    const extension = vscode.extensions.getExtension<{ conversation: Conversation; comments: ReviewComments }>(extensionId);
    assert.ok(extension);
    ({ conversation, comments } = await extension.activate());
    await vscode.commands.executeCommand('prReviewer.refreshComments');
  });

  const github = async (mode = '') => {
    const { apiUrl } = JSON.parse(process.env['PR_REVIEWER_TEST'] ?? '') as { apiUrl: string };
    return (await (await fetch(`${apiUrl}/test/${mode}`)).json()) as Stored;
  };
  const text = ({ body }: vscode.Comment) => (typeof body === 'string' ? body : body.value);
  const shown = (first: string) => {
    const thread = [...comments.threads.values()].find((candidate) => candidate.comments[0] && text(candidate.comments[0]) === first);
    assert.ok(thread, `thread "${first}"`);
    return thread;
  };
  const place = ({ uri, range }: vscode.CommentThread) =>
    [uri.scheme === 'file' ? vscode.workspace.asRelativePath(uri, true) : uri.toString(), range && [range.start.line + 1, range.end.line + 1]];
  const count = async (body: string) => (await github()).threads.flatMap((thread) => thread.comments).filter((comment) => comment.body === body).length;

  async function focus(side: 'Base' | 'PR #7', line: number): Promise<void> {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('vscode.diff', main('Base'), main('PR #7'), 'main.ts', { preview: false });
    await vscode.commands.executeCommand(`workbench.action.compareEditor.focus${side === 'Base' ? 'Secondary' : 'Primary'}Side`);
    const editor = await until('focus', () => {
      const active = vscode.window.activeTextEditor;
      return active?.document.uri.toString() === main(side).toString() ? active : undefined;
    });
    editor.selection = new vscode.Selection(line - 1, 0, line - 1, 0);
    await new Promise((done) => setTimeout(done, 1500)); // VS Code asks for the commenting ranges after a delay.
  }

  /** Writes in VS Code's own comment box and presses its first button. */
  async function write(body: string): Promise<void> {
    await vscode.commands.executeCommand('workbench.action.addComment');
    await new Promise((done) => setTimeout(done, 700));
    await vscode.commands.executeCommand('type', { text: body });
    await new Promise((done) => setTimeout(done, 200));
    await vscode.commands.executeCommand('editor.action.submitComment');
  }

  it('shows threads on their side and line, and the outdated ones without a line', () => {
    assert.deepEqual(place(shown('On the **base** side')), ['Base/src/main.ts', [2, 3]]);
    assert.deepEqual(place(shown('Done')), ['Base/src/before.ts', [1, 1]]);
    assert.deepEqual(place(shown('About the file')), ['PR #7/src/modern.ts', undefined]);
    const outdated = shown('[run](command:evil) <img src=x>');
    assert.deepEqual(place(outdated), ['PR #7/src/main.ts', undefined]);
    assert.equal(outdated.label, 'Outdated');
    assert.deepEqual(place(shown('No longer changed')), ['pr-reviewer-empty:/head/src/gone.ts', undefined]);
    assert.equal(shown('Done').label, 'Resolved by someone');
    assert.equal(shown('Done').state, vscode.CommentThreadState.Resolved);
  });

  it('never trusts the text of a comment', () => {
    for (const { body } of shown('[run](command:evil) <img src=x>').comments) {
      assert.ok(body instanceof vscode.MarkdownString);
      assert.equal(body.isTrusted, false);
      assert.equal(body.supportHtml, false);
    }
  });

  it('offers comments only on the lines and files that GitHub accepts', async () => {
    const ranges = async (name: string, path: string) => {
      const found = await comments.commentingRanges(vscode.Uri.joinPath(folder(name), path));
      return found && [found.enableFileComments, ...(found.ranges ?? []).map(({ start, end }) => [start.line + 1, end.line + 1])];
    };
    assert.deepEqual(await ranges('PR #7', 'src/main.ts'), [true, [1, 3]]);
    assert.deepEqual(await ranges('Base', 'src/main.ts'), [false, [1, 3]]);
    assert.deepEqual(await ranges('Base', 'src/legacy.ts'), [true, [1, 83]]);
    assert.deepEqual(await ranges('PR #7', 'src/after.ts'), [true]);
    assert.equal(await ranges('PR #7', 'src/shared.ts'), undefined);
  });

  it('starts a review with a reply, and adds another draft to it', async () => {
    const thread = shown('On the **base** side');
    await vscode.commands.executeCommand('prReviewer.startReview', { thread, text: 'First draft' });
    assert.equal(conversation.pending?.draftCount, 1);
    await vscode.commands.executeCommand('prReviewer.addToReview', { thread, text: 'Reply' });
    assert.deepEqual(thread.comments.map(text), ['On the **base** side', 'First draft', 'Reply']);
    assert.equal(thread.comments[2]?.label, 'Pending');
    assert.equal(conversation.pending?.draftCount, 2);
    await github('submitted');
    await vscode.commands.executeCommand('prReviewer.refreshComments');
    assert.equal(conversation.pending, undefined);
  });

  it('keeps the typed text when sending fails, and sends it again once', async () => {
    const thread = shown('On the **base** side');
    await github('refuse');
    await vscode.commands.executeCommand('prReviewer.addComment', { thread, text: 'Precious' });
    const [unsent] = thread.comments.slice(-1);
    assert.ok(unsent);
    assert.deepEqual([text(unsent), unsent.mode, unsent.contextValue], ['Precious', vscode.CommentMode.Editing, 'unsent']);
    assert.equal(await count('Precious'), 0);

    await vscode.commands.executeCommand('prReviewer.refreshComments');
    assert.equal(thread.comments.at(-1), unsent, 'a refresh keeps it');

    await github('refuse');
    await vscode.commands.executeCommand('prReviewer.addComment', unsent);
    const again = thread.comments.at(-1);
    assert.ok(again && again !== unsent);
    await vscode.commands.executeCommand('prReviewer.addComment', again);
    assert.equal(await count('Precious'), 1);
    assert.equal(thread.comments.filter((comment) => text(comment) === 'Precious').length, 1);
    assert.equal(thread.comments.at(-1)?.contextValue, undefined);
  });

  it('does not post twice when the answer was lost', async () => {
    const thread = shown('On the **base** side');
    await github('lose');
    await vscode.commands.executeCommand('prReviewer.addComment', { thread, text: 'Once' });
    assert.equal(await count('Once'), 1);
    assert.equal(thread.comments.filter((comment) => text(comment) === 'Once').length, 1);
    assert.equal(thread.comments.at(-1)?.contextValue, undefined);
  });

  it('resolves and unresolves', async () => {
    const thread = shown('On the **base** side');
    await vscode.commands.executeCommand('prReviewer.resolveThread', thread);
    assert.deepEqual([thread.state, thread.label, thread.contextValue], [vscode.CommentThreadState.Resolved, 'Resolved by me', 'canUnresolve']);
    await vscode.commands.executeCommand('prReviewer.unresolveThread', thread);
    assert.deepEqual([thread.state, thread.label, thread.contextValue], [vscode.CommentThreadState.Unresolved, undefined, 'canResolve']);
  });

  it('reuses a pending review started on the website', async () => {
    await github('pending');
    const thread = shown('On the **base** side');
    await vscode.commands.executeCommand('prReviewer.startReview', { thread, text: 'Into the existing one' });
    assert.equal(conversation.pending?.id, 'site');
    assert.equal(await count('Into the existing one'), 1);
  });

  it('sends what is typed in the diff, after a failure too, starting a review pinned to the commit on screen', async () => {
    await github('submitted');
    await vscode.commands.executeCommand('prReviewer.refreshComments');
    await focus('Base', 2);
    await github('refuse');
    await write('Typed on the base side');
    const unsent = await until('the text that was not sent', () => comments.notSent()[0], 10_000);
    assert.deepEqual([text(unsent), unsent.mode], ['Typed on the base side', vscode.CommentMode.Editing]);
    assert.equal(await count('Typed on the base side'), 0);
    await vscode.commands.executeCommand('prReviewer.startReview', unsent);
    assert.equal(comments.notSent().length, 0);
    const thread = shown('Typed on the base side');
    assert.deepEqual(place(thread), ['Base/src/main.ts', [2, 2]]);
    assert.equal(thread.comments[0]?.label, 'Pending');
    const stored = await github();
    assert.equal(stored.pending?.commitSha, conversation.latestSha);
    assert.deepEqual([stored.threads.at(-1)?.side, stored.threads.at(-1)?.line], ['LEFT', 2]);
  });
});
