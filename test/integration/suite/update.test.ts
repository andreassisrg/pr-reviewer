import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as vscode from 'vscode';
import type { ReviewWindow } from '../../../src/review/reviewWindow';
import { git, padding, shifted } from '../../fixtures';
import { openAt, pause, uri, type Side } from '../view';
import { until } from '../window';
import { extensionId } from '../../extensionId';

const far = padding.split('\n').length - 1;
const run = (command: string, ...args: unknown[]) => vscode.commands.executeCommand(command, ...args);
const text = ({ body }: vscode.Comment) => (typeof body === 'string' ? body : body.value);

describe('a pull request that moves on during the review', () => {
  let review: ReviewWindow;
  let settings: unknown[];
  const messages: string[] = [];
  const original = { info: vscode.window.showInformationMessage, error: vscode.window.showErrorMessage };
  // Stands in for the user's own way of starting a thread.
  const typed = vscode.comments.createCommentController('test', 'Test');

  before(async () => {
    const record = (message: string) => { messages.push(message); return Promise.resolve(undefined); };
    vscode.window.showInformationMessage = record;
    vscode.window.showErrorMessage = record;
    const extension = vscode.extensions.getExtension<ReviewWindow>(extensionId);
    assert.ok(extension);
    review = await extension.activate();
    settings = (vscode.workspace.workspaceFolders ?? []).map(({ uri: folder }) =>
      vscode.workspace.getConfiguration('files', folder).inspect('readonlyInclude')?.workspaceFolderValue);
    await run('prReviewer.refreshComments');
  });
  after(() => {
    vscode.window.showInformationMessage = original.info;
    vscode.window.showErrorMessage = original.error;
    typed.dispose();
  });

  const server = async (mode: string) => {
    const { apiUrl } = JSON.parse(process.env['PR_REVIEWER_TEST'] ?? '') as { apiUrl: string };
    return (await (await fetch(`${apiUrl}/test/${mode}`)).json()) as { threads: { path: string; line: number; commit: string; comments: { body: string }[] }[] };
  };
  const news = () => messages.filter((message) => /has new commits/.test(message)).length;
  const head = (side: Side) => git(vscode.Uri.joinPath(uri(side, 'x'), '..').fsPath, 'rev-parse', 'HEAD');
  const name = (target: vscode.Uri) => (target.scheme === 'file' ? target.path.split('/').slice(-3).join('/') : 'empty');
  const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).map(({ input }) =>
    input instanceof vscode.TabInputTextDiff ? `${name(input.original)} | ${name(input.modified)}` : 'other').sort();
  const compare = (base: vscode.Uri, modified: vscode.Uri) => run('vscode.diff', base, modified, 'x', { preview: false });
  const unsent = (body: string) => {
    const found = review.comments.notSent().find((comment) => text(comment) === body) as (vscode.Comment & { thread: vscode.CommentThread }) | undefined;
    assert.ok(found, `unsent "${body}"`);
    return found;
  };
  const write = async (path: string, line: number, body: string, command = 'addComment') => {
    const thread = typed.createCommentThread(uri('head', path), new vscode.Range(line - 1, 0, line - 1, 0), []);
    await run(`prReviewer.${command}`, { thread, text: body });
  };
  const place = ({ thread: { uri: target, range } }: { thread: vscode.CommentThread }) => [name(target), range && range.start.line + 1];
  /** Where the code called on a line of `main.ts` is defined, according to the language server. */
  const definitionIs = (side: Side, call: string, path: string, line: number) => until(`${call} at ${path}:${line}`, async () => {
    const main = uri(side, 'src/main.ts');
    const document = await vscode.workspace.openTextDocument(main);
    const position = document.positionAt(document.getText().lastIndexOf(call) + 1);
    const found = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', main, position);
    return found.some((entry) => {
      const [target, range] = 'targetUri' in entry ? [entry.targetUri, entry.targetSelectionRange ?? entry.targetRange] : [entry.uri, entry.range];
      return target.toString() === uri(side, path).toString() && range.start.line === line;
    }) || undefined;
  });

  it('knows the settings of both sides before any file is shown, because the Java extension reads them once', () => {
    assert.deepEqual(settings, [{ '**': true }, { '**': true }]);
  });

  it('announces new commits once, without changing anything', async () => {
    await definitionIs('head', 'modern()', 'src/modern.ts', far);
    await definitionIs('base', 'legacy()', 'src/legacy.ts', far);
    const before = head('head');
    const [thread] = [...review.comments.threads.values()];
    assert.ok(thread);
    await run('prReviewer.startReview', { thread, text: 'Draft before the push' });
    assert.equal(review.conversation.pending?.draftCount, 1);
    for (const [path, line, body] of [['src/modern.ts', far + 1, 'Moves'], ['src/main.ts', 2, 'Changes'], ['src/after.ts', 1, 'Disappears']] as const) {
      await server('refuse');
      await write(path, line, body, 'addToReview');
      unsent(body);
    }
    assert.equal(news(), 0);

    await server('push');
    await run('prReviewer.refreshComments');
    await until('the announcement', () => news() === 1 || undefined, 5000);
    await run('prReviewer.refreshComments');
    await review.updates.check();
    assert.equal(news(), 1);
    assert.equal(head('head'), before);
    assert.match(readFileSync(uri('head', 'src/modern.ts').fsPath, 'utf8'), /"new"/);
  });

  it('keeps a draft that GitHub would misplace', async () => {
    await write('src/main.ts', 3, 'Blocked', 'addToReview');
    unsent('Blocked');
    assert.ok((await server('')).threads.every(({ comments }) => comments[0]?.body !== 'Blocked'));
    assert.match(messages.at(-1) ?? '', /new commits/);
  });

  it('updates files, comparisons and navigation when asked', async () => {
    await run('workbench.action.closeAllEditors');
    const empty = vscode.Uri.parse('pr-reviewer-empty:/base/src/modern.ts');
    await compare(empty, uri('head', 'src/modern.ts'));
    await compare(uri('base', 'src/before.ts'), uri('head', 'src/after.ts'));
    await compare(uri('base', 'src/shared.ts'), uri('head', 'src/shared.ts'));
    await compare(uri('base', 'src/main.ts'), uri('head', 'src/main.ts'));
    let events = 0;
    const listener = review.updates.onDidUpdate(() => events++);
    assert.equal(await run('prReviewer.updateReview'), true);
    listener.dispose();
    assert.equal(events, 1);

    assert.deepEqual(tabs(), [
      'base/src/before.ts | empty', 'base/src/main.ts | head/src/main.ts', 'base/src/shared.ts | head/src/shared.ts', 'empty | head/src/latest.ts',
    ]);
    const active = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    assert.ok(active instanceof vscode.TabInputTextDiff);
    assert.equal(name(active.modified), 'head/src/main.ts');
    await until('the new text on screen', () =>
      vscode.window.visibleTextEditors.some(({ document }) => document.getText().startsWith('// Second push')) || undefined);
    const files = JSON.stringify(review.changedFiles.getChildren());
    assert.match(files, /src\/latest\.ts/);
    assert.doesNotMatch(files, /src\/modern\.ts/);
    await definitionIs('head', 'modern()', 'src/latest.ts', far + shifted.push);
    await definitionIs('base', 'legacy()', 'src/legacy.ts', far);
  });

  it('keeps drafts, and moves unsent text with its lines', () => {
    assert.equal(review.conversation.pending?.draftCount, 1);
    assert.deepEqual(place(unsent('Moves')), ['head/src/latest.ts', far + shifted.push + 1]);
    assert.deepEqual(place(unsent('Blocked')), ['head/src/main.ts', 4]);
    assert.deepEqual(place(unsent('Changes')), ['head/src/main.ts', undefined]);
    assert.match(unsent('Changes').thread.label ?? '', /lines changed/);
    assert.match(unsent('Disappears').thread.label ?? '', /removed/);
  });

  it('accepts the blocked draft after the update', async () => {
    await run('prReviewer.addToReview', unsent('Blocked'));
    await run('prReviewer.addToReview', unsent('Moves'));
    const { threads } = await server('');
    const sent = (body: string) => threads.filter(({ comments }) => comments[0]?.body === body).map(({ path, line, commit }) => [path, line, commit]);
    assert.deepEqual(sent('Blocked'), [['src/main.ts', 4, head('head')]]);
    assert.deepEqual(sent('Moves'), [['src/latest.ts', far + shifted.push + 1, head('head')]]);
    assert.equal(review.conversation.pending?.draftCount, 3);
  });

  it('says so when there is nothing to update', async () => {
    assert.equal(await run('prReviewer.updateReview'), false);
    assert.match(messages.at(-1) ?? '', /already shows the latest/);
  });

  it('follows a force-push, on both sides', async () => {
    await server('forcePush');
    await run('prReviewer.refreshComments');
    await until('the announcement', () => news() === 2 || undefined, 5000);
    const base = head('base');
    assert.equal(await run('prReviewer.updateReview'), true);
    assert.notEqual(head('base'), base);
    await definitionIs('base', 'legacy()', 'src/legacy.ts', far + shifted.forcePush);
    await definitionIs('head', 'modern()', 'src/modern.ts', far + shifted.forcePush);
  });

  it('asks before finishing with text not sent or drafts, and then removes the review with its window', async () => {
    const asked: string[] = [];
    let accept = false;
    review.finish.confirm = (_number, detail) => { asked.push(detail); return Promise.resolve(accept); };
    assert.equal(await run('prReviewer.finishReview'), false);
    assert.match(asked[0] ?? '', /2 comments were not sent/);

    // Text in a box that was never submitted, which VS Code does not announce.
    await openAt('head', 'src/main.ts', 'modern()');
    await pause(1500); // VS Code asks for the commenting ranges after a delay.
    await vscode.commands.executeCommand('workbench.action.addComment');
    await until('the comment box', () => (vscode.workspace.textDocuments.some((document) => document.uri.scheme === 'comment' && document.getText() === '') ? true : undefined));
    await pause(300);
    await vscode.commands.executeCommand('type', { text: 'typed only' });
    assert.equal(await run('prReviewer.finishReview'), false);
    assert.match(asked[1] ?? '', /3 comments were not sent/);
    // Hiding its tab closes the box, but VS Code keeps the text.
    await vscode.commands.executeCommand('vscode.diff', uri('base', 'src/shared.ts'), uri('head', 'src/shared.ts'), 'shared.ts', { preview: false });
    await pause(1000);
    assert.equal(await run('prReviewer.finishReview'), false);
    assert.match(asked[2] ?? '', /3 comments were not sent/);
    assert.match(asked[0] ?? '', /3 pending comments stay there/);
    accept = true;
    assert.equal(await run('prReviewer.finishReview'), true);
    await pause(300);
    // Only once the window is closed, which the runner checks.
    assert.ok(readFileSync(uri('head', 'src/main.ts').fsPath));
  });
});
