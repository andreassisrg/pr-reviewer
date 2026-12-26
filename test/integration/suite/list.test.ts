import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as vscode from 'vscode';
import type { ListNode, PullRequestList } from '../../../src/list/pullRequestList';
import type { StoredReviews } from '../../../src/list/storedReviews';
import type { ReviewSession } from '../../../src/review/session';
import { extensionId } from '../../extensionId';

describe('the pull request list', () => {
  let list: PullRequestList;
  let stored: StoredReviews;

  before(async () => {
    const extension = vscode.extensions.getExtension<{ pullRequests: PullRequestList; storedReviews: StoredReviews }>(extensionId);
    assert.ok(extension);
    ({ pullRequests: list, storedReviews: stored } = await extension.activate());
  });

  const answer = async (mode: string) => {
    const { apiUrl } = JSON.parse(process.env['PR_REVIEWER_TEST'] ?? '') as { apiUrl: string };
    await fetch(`${apiUrl}/test/${mode}`);
    await vscode.commands.executeCommand('prReviewer.refreshPullRequests');
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath });
  const labels = (nodes: ListNode[]) => nodes.map((node) => list.getTreeItem(node).label);
  const groups = ['Waiting for My Review', 'Created by Me', 'All Open'];

  it('starts signed out without listing anything', async () => {
    assert.deepEqual(await list.getChildren(), []);
    assert.equal(list.state, 'signedOut');
  });

  it('shows the three groups after signing in', async () => {
    await vscode.commands.executeCommand('prReviewer.signIn');
    const roots = await list.getChildren();
    assert.equal(list.state, 'ready');
    assert.deepEqual(labels(roots), groups);
    const children = await Promise.all(roots.map(async (root) => labels(await list.getChildren(root))));
    const draft = '#9 **[bold](command:evil)** $(bug) ';
    assert.deepEqual(children, [['#7 Modernize'], [draft], [draft, '#7 Modernize']]);
  });

  it('marks drafts and keeps text from GitHub plain', async () => {
    const [, mine] = await list.getChildren();
    const [draft] = await list.getChildren(mine);
    assert.ok(draft);
    const item = list.getTreeItem(draft);
    assert.equal(item.description, 'Draft · me');
    assert.equal(typeof item.label, 'string');
    assert.equal(typeof item.tooltip, 'string');
  });

  for (const [mode, label, signIn] of [
    ['unauthorized', 'GitHub session expired', true], ['sso', 'Single sign-on required', true],
    ['rateLimit', 'GitHub request limit reached', false], ['forbidden', 'Permission denied', false],
    ['notFound', 'Repository not found on GitHub', false], ['server', 'Unexpected GitHub response', false],
    ['offline', 'GitHub is unreachable', false],
  ] as const) {
    it(`explains a ${mode} problem, offers a retry and keeps the list`, async () => {
      await answer(mode);
      const roots = await list.getChildren();
      assert.deepEqual(labels(roots), [label, ...(signIn ? ['Sign In Again'] : []), 'Try Again', ...groups]);
      const retry = roots.map((root) => list.getTreeItem(root)).find((item) => item.label === 'Try Again');
      assert.ok(retry?.command);
      await answer('ok');
      await vscode.commands.executeCommand(retry.command.command);
      assert.deepEqual(labels(await list.getChildren()), groups);
    });
  }

  it('separates repositories, and opens a pull request from the one it was listed in', async () => {
    git('remote', 'add', 'other', 'https://github.com/octo/other.git');
    await vscode.commands.executeCommand('prReviewer.refreshPullRequests');
    const roots = await list.getChildren();
    assert.deepEqual(labels(roots), ['octo/demo', 'octo/other']);

    const empty = await list.getChildren(roots[1]);
    const texts = await Promise.all(empty.map(async (group) => labels(await list.getChildren(group))));
    assert.deepEqual(texts, [
      ['No pull requests are waiting for your review'], ['You have no open pull requests here'],
      ['This repository has no open pull requests'],
    ]);

    const [review] = await list.getChildren(roots[0]);
    const [pullRequest] = await list.getChildren(review);
    assert.ok(pullRequest);
    const { command } = list.getTreeItem(pullRequest);
    assert.ok(command);
    const session = await vscode.commands.executeCommand<ReviewSession | undefined>(command.command, ...(command.arguments ?? []) as unknown[]);
    assert.equal(session?.pullRequest.number, 7);
    assert.equal(session.pullRequest.repo, 'demo');
  });

  it('lists the reviews on this computer with their size', async () => {
    const [review, ...others] = await stored.getChildren();
    assert.ok(review);
    assert.equal(others.length, 0);
    const item = await stored.getTreeItem(review);
    assert.equal(item.label, '#7 Modernize');
    assert.equal(item.description, '1 MB · octo/demo');
    assert.equal(item.contextValue, 'storedReview');
  });

  it('offers to clean up only reviews of pull requests that ended, and removes what is chosen', async () => {
    const offered: string[][] = [];
    let accept = false;
    stored.choose = (items) => {
      offered.push(items.map(({ label, description }) => `${label} | ${description}`));
      return Promise.resolve(accept ? items : undefined);
    };
    await vscode.commands.executeCommand('prReviewer.cleanUpReviews');
    assert.deepEqual(offered, []);
    await answer('closed');
    await vscode.commands.executeCommand('prReviewer.cleanUpReviews');
    assert.deepEqual(offered, [['#7 Modernize (octo/demo) | Closed · 1 MB']]);
    assert.equal((await stored.getChildren()).length, 1);
    accept = true;
    await vscode.commands.executeCommand('prReviewer.cleanUpReviews');
    assert.deepEqual(await stored.getChildren(), []);
    await answer('ok');
  });

  it('finishes a review from its row, after a warning when GitHub cannot be asked about drafts', async () => {
    await vscode.commands.executeCommand('prReviewer.openPullRequest', 7, { owner: 'octo', repo: 'demo', clonePath: git('rev-parse', '--show-toplevel').toString().trim() });
    const [review] = await stored.getChildren();
    assert.ok(review);
    const asked: string[] = [];
    let accept = false;
    stored.confirm = (_number, detail) => { asked.push(detail); return Promise.resolve(accept); };
    await vscode.commands.executeCommand('prReviewer.finishReview', review);
    assert.match(asked[0] ?? '', /could not be asked/);
    assert.equal((await stored.getChildren()).length, 1);
    accept = true;
    await vscode.commands.executeCommand('prReviewer.finishReview', review);
    assert.deepEqual(await stored.getChildren(), []);
  });

  it('gives guidance when no folder has a GitHub repository', async () => {
    git('remote', 'remove', 'origin');
    git('remote', 'remove', 'other');
    await vscode.commands.executeCommand('prReviewer.refreshPullRequests');
    assert.deepEqual(await list.getChildren(), []);
    assert.equal(list.state, 'noRepository');
  });
});
