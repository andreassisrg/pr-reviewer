import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as vscode from 'vscode';
import type { ListNode, PullRequestList } from '../../../src/list/pullRequestList';
import type { ReviewSession } from '../../../src/review/session';

describe('the pull request list', () => {
  let list: PullRequestList;

  before(async () => {
    const extension = vscode.extensions.getExtension<{ pullRequests: PullRequestList }>('andreassisrg.pr-reviewer');
    assert.ok(extension);
    list = (await extension.activate()).pullRequests;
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

  it('gives guidance when no folder has a GitHub repository', async () => {
    git('remote', 'remove', 'origin');
    git('remote', 'remove', 'other');
    await vscode.commands.executeCommand('prReviewer.refreshPullRequests');
    assert.deepEqual(await list.getChildren(), []);
    assert.equal(list.state, 'noRepository');
  });
});
