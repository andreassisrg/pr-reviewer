import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { Conversation } from '../../../src/comments/conversation';
import type { ReviewComments } from '../../../src/comments/reviewComments';
import type { SubmitReview } from '../../../src/submit/submitReview';
import { inWebview } from '../webview';
import { until } from '../window';
import { extensionId } from '../../extensionId';

type Submitted = { id: string; state: string; body: string; commit: { oid: string } };
type Form = { notes: string[]; summary: string; error: string; events: string[]; checked: string; discard: boolean; busy: boolean };

describe('submitting a review, in a window that is not trusted', () => {
  let conversation: Conversation;
  let comments: ReviewComments;
  let submit: SubmitReview;
  const { showWarningMessage, showInformationMessage, showErrorMessage } = vscode.window;
  const asked: { message: string; detail?: string }[] = [];
  const told: string[] = [];
  let agree = true;

  before(async () => {
    assert.equal(vscode.workspace.isTrusted, false);
    const extension = vscode.extensions.getExtension<{ conversation: Conversation; comments: ReviewComments; submit: SubmitReview }>(extensionId);
    assert.ok(extension);
    ({ conversation, comments, submit } = await extension.activate());
    await vscode.commands.executeCommand('prReviewer.refreshComments');
    // VS Code refuses to open modal dialogs in tests.
    Object.assign(vscode.window, {
      showWarningMessage: (message: string, options: vscode.MessageOptions, action: string) => {
        asked.push({ message, detail: options.detail });
        return Promise.resolve(agree ? action : undefined);
      },
      showInformationMessage: (message: string) => { told.push(message); return Promise.resolve(undefined); },
      showErrorMessage: (message: string) => { told.push(message); return Promise.resolve(undefined); },
    });
  });

  after(() => Object.assign(vscode.window, { showWarningMessage, showInformationMessage, showErrorMessage }));

  beforeEach(() => {
    asked.length = told.length = 0;
    agree = true;
  });

  const github = async (mode = '') => {
    const { apiUrl } = JSON.parse(process.env['PR_REVIEWER_TEST'] ?? '') as { apiUrl: string };
    return (await (await fetch(`${apiUrl}/test/${mode}`)).json()) as { submitted: Submitted[]; pending?: object };
  };
  const read = () => inWebview<Form>(`
    const find = (id) => document.getElementById(id);
    const radios = [...document.querySelectorAll('input[name=event]')];
    return {
      notes: [...find('notes').children].map((note) => note.textContent), summary: find('summary').value, error: find('error').textContent,
      events: radios.filter((radio) => !radio.disabled).map((radio) => radio.value), checked: radios.find((radio) => radio.checked).value,
      discard: !find('discard').hidden, busy: find('submit').disabled,
    };`);
  const formWhere = (description: string, matches: (form: Form) => boolean) => until(description, async () => {
    const form = await read().catch(() => undefined); // Still loading.
    return form && matches(form) ? form : undefined;
  });
  const open = async () => {
    await vscode.commands.executeCommand('prReviewer.submitReview');
    return formWhere('the form', ({ busy }) => !busy); // Until its first data arrives, nothing can be submitted.
  };
  /** Uses the form the way a person does. Without a summary the text already there stays. */
  const send = (event: string, summary?: string) => inWebview(`
    document.querySelector('input[value=${event}]').click();
    const summary = document.getElementById('summary');
    ${summary === undefined ? '' : `summary.value = ${JSON.stringify(summary)};`}
    summary.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('submit').click();`);
  const closed = () => until('the form to close', () =>
    vscode.window.tabGroups.all.every(({ tabs }) => tabs.every(({ label }) => label !== 'Submit Review')) || undefined);
  const draft = (text: string) => {
    const thread = [...comments.threads.values()][0];
    assert.ok(thread);
    return vscode.commands.executeCommand('prReviewer.startReview', { thread, text });
  };

  it('approves directly, on the commit on screen, and confirms it', async () => {
    assert.equal(submit.statusText, '$(checklist) Submit Review');
    const form = await open();
    assert.deepEqual([form.events, form.checked, form.discard], [['COMMENT', 'APPROVE', 'REQUEST_CHANGES'], 'COMMENT', false]);
    await send('APPROVE');
    await closed();
    const { submitted } = await github();
    assert.deepEqual(submitted.map(({ state, body, commit }) => [state, body, commit.oid]), [['APPROVED', '', conversation.latestSha]]);
    assert.deepEqual([asked, told], [[], ['You approved pull request #7.']]);
  });

  it('requires a summary to request changes, and keeps it after a failure', async () => {
    await open();
    await send('REQUEST_CHANGES');
    await formWhere('the problem', ({ error }) => /Write a summary/.test(error));
    await github('refuse');
    await send('REQUEST_CHANGES', 'First line\nSecond line');
    const failed = await formWhere('the failure', ({ error, busy }) => /unexpected response/.test(error) && !busy);
    assert.deepEqual([failed.summary, failed.checked], ['First line\nSecond line', 'REQUEST_CHANGES']);
    assert.equal((await github()).submitted.length, 1);

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await closed();
    await open();
    const again = await formWhere('the text again', ({ summary }) => summary !== '');
    assert.deepEqual([again.summary, again.checked], ['First line\nSecond line', 'REQUEST_CHANGES']);
    await send('REQUEST_CHANGES');
    await closed();
    const { submitted } = await github();
    assert.deepEqual([submitted.length, submitted[1]?.state, submitted[1]?.body], [2, 'CHANGES_REQUESTED', 'First line\nSecond line']);
  });

  it('counts the drafts and submits them once, although the answer was lost', async () => {
    await draft('One');
    await draft('Two');
    assert.equal(submit.statusText, '$(checklist) Submit Review (2)');
    const form = await open();
    assert.match(form.notes.join(), /2 draft comments, including any written on the website/);
    await github('lose');
    await send('COMMENT');
    await closed();
    const { submitted, pending } = await github();
    assert.deepEqual([submitted.length, submitted[2]?.state, pending], [3, 'COMMENTED', undefined]);
    assert.equal(submit.statusText, '$(checklist) Submit Review');
    const labels = [...comments.threads.values()].flatMap((thread) => thread.comments.map(({ label }) => label));
    assert.ok(!labels.includes('Pending'), 'the threads were refreshed');
  });

  it('never approves commits that were not on screen without asking', async () => {
    await open();
    await github('pushed');
    await send('APPROVE', 'Looks good');
    await formWhere('the news', ({ error, notes, busy }) => /changed on GitHub/.test(error) && /newer commits/.test(notes.join()) && !busy);
    agree = false;
    await send('APPROVE');
    await until('the question', () => asked[0]);
    assert.match(asked[0]?.detail ?? '', /newer commits[^]*not seen/);
    assert.equal((await github()).submitted.length, 3);
    await formWhere('the form to be ready', ({ busy }) => !busy);
    agree = true;
    await send('APPROVE');
    await closed();
    const { submitted } = await github('unpushed');
    assert.deepEqual([submitted.length, submitted[3]?.commit.oid, submitted[3]?.body], [4, submitted[0]?.commit.oid, 'Looks good']);
  });

  it('resumes a review started on the website on an earlier commit, and warns', async () => {
    await github('pendingOlder');
    const form = await open();
    assert.equal(form.summary, 'Written on\nthe website');
    assert.match(form.notes.join(), /earlier commit, aaaaaaa/);
    await send('APPROVE');
    await closed();
    assert.match(asked[0]?.detail ?? '', /earlier commit, aaaaaaa/);
    const last = (await github()).submitted.at(-1);
    assert.deepEqual([last?.id, last?.body], ['older', 'Written on\nthe website']);
  });

  it('warns about comments that did not reach GitHub', async () => {
    await github('refuse');
    await draft('Not sent');
    const [unsent] = comments.notSent();
    assert.ok(unsent);
    agree = false;
    await open();
    await send('COMMENT', 'Summary');
    await until('the question', () => asked[0]);
    assert.match(asked[0]?.detail ?? '', /One comment in this window did not reach GitHub/);
    await vscode.commands.executeCommand('prReviewer.discardComment', unsent);
    await formWhere('the form to be ready', ({ busy }) => !busy);
  });

  it('only offers a comment on your own pull request', async () => {
    await github('own');
    await vscode.commands.executeCommand('prReviewer.refreshComments');
    const form = await formWhere('the explanation', ({ notes }) => /your own pull request/.test(notes.join()));
    assert.deepEqual([form.events, form.checked, form.summary], [['COMMENT'], 'COMMENT', 'Summary']);
    await github('notOwn');
    await vscode.commands.executeCommand('prReviewer.refreshComments');
  });

  it('deletes the pending review only after confirming how many drafts go with it', async () => {
    await draft('Doomed');
    agree = false;
    await vscode.commands.executeCommand('prReviewer.discardReview');
    assert.match(asked[0]?.message ?? '', /with 1 draft comment\?/);
    assert.ok((await github()).pending);
    agree = true;
    await vscode.commands.executeCommand('prReviewer.discardReview');
    assert.equal((await github()).pending, undefined);
    assert.equal(submit.statusText, '$(checklist) Submit Review');
    assert.deepEqual(told, ['Pending review deleted, with 1 draft comment.']);
  });
});
