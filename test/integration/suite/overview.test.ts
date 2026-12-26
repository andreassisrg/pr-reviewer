import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { FileTreeNode } from '../../../src/overview/fileTree';
import type { ReviewWindow } from '../../../src/review/reviewWindow';
import { folder, until } from '../window';
import { extensionId } from '../../extensionId';

// This window is not trusted.
describe('the overview of the review window', () => {
  let review: ReviewWindow;
  const run = (command: string, ...args: unknown[]) => vscode.commands.executeCommand(command, ...args);
  const answer = async (mode: string) => {
    const { apiUrl } = JSON.parse(process.env['PR_REVIEWER_TEST'] ?? '') as { apiUrl: string };
    await fetch(`${apiUrl}/test/${mode}`);
  };
  const activeTab = () => vscode.window.tabGroups.activeTabGroup.activeTab;
  const shows = (path: string) => until(path, () => review.changedFiles.current?.path === path || undefined, 5000)
    .catch(() => assert.equal(review.changedFiles.current?.path, path));
  const files = (node?: FileTreeNode): FileTreeNode[] =>
    review.changedFiles.getChildren(node).flatMap((child) => [child, ...files(child)]);
  const rows = () => review.overview.getChildren().map((node) => {
    const { label, description } = review.overview.getTreeItem(node);
    return `${label as string}${description ? ` | ${description as string}` : ''}`;
  });
  const about = ['#9 Redraw **[the](command:evil)** gallery', 'Draft | by guest', 'main ← guest:redraw', 'Description'];

  before(async () => {
    const extension = vscode.extensions.getExtension<ReviewWindow>(extensionId);
    assert.ok(extension);
    review = await extension.activate();
    assert.equal(vscode.workspace.isTrusted, false);
  });

  it('shows the changed files as a tree, telling every kind of change apart', () => {
    const outline = files().map((node) => {
      const { label, description, resourceUri } = review.changedFiles.getTreeItem(node);
      assert.ok(resourceUri);
      const decoration = review.changedFiles.provideFileDecoration(resourceUri);
      return [label as string, description as string, decoration?.badge, decoration?.color?.id.split('.').pop()].filter(Boolean).join(' | ');
    });
    assert.deepEqual(outline, [
      'assets',
      'data.bin | Binary | M | modifiedForeground',
      'fresh.bin | Binary | A | addedForeground',
      'logo.png | Binary | M | modifiedForeground',
      'new.png | Binary | A | addedForeground',
      'old.png | Binary | D | deletedForeground',
      'src',
      'app',
      'legacy.ts | D | deletedForeground',
      'main.ts | M | modifiedForeground',
      'modern.ts | A | addedForeground',
      'shared',
      'after.ts | ← src/shared/before.ts | R | renamedForeground',
      'huge.txt | M | modifiedForeground',
    ]);
    assert.equal(review.changedFiles.provideFileDecoration(vscode.Uri.joinPath(folder('PR #9'), 'src/app/main.ts')), undefined);
  });

  it('opens every kind of file, following it in the tree', async () => {
    for (const node of files()) {
      const { command } = review.changedFiles.getTreeItem(node);
      if (node.kind !== 'file' || !command) continue;
      const started = Date.now();
      await run(command.command, ...(command.arguments ?? []) as unknown[]);
      await shows(node.file.path);
      const { activeTab } = vscode.window.tabGroups.activeTabGroup;
      // Without text, a file that exists on one side only opens by itself.
      const alone = node.file.binary && node.file.status !== 'modified';
      assert.equal(activeTab?.label, alone ? node.name : `${node.name} (PR #9)`);
      const took = Date.now() - started;
      assert.ok(took < 15_000, `${node.file.path} took ${took} ms`);
    }
  });

  it('goes to the next and previous changed files and stops at the ends', async () => {
    await run('prReviewer.openChangedFile', 'src/app/legacy.ts');
    await shows('src/app/legacy.ts');
    await run('prReviewer.nextChangedFile');
    await shows('src/app/main.ts');
    await run('prReviewer.nextChangedFile');
    await shows('src/app/modern.ts');
    await run('prReviewer.previousChangedFile');
    await shows('src/app/main.ts');
    await run('prReviewer.openChangedFile', 'huge.txt');
    await shows('huge.txt');
    await run('prReviewer.nextChangedFile');
    await shows('huge.txt');
  });

  it('asks to sign in without a session, then shows the pull request and its checks', async () => {
    assert.deepEqual(rows(), [
      'GitHub session expired | Your GitHub session is no longer valid. Sign in again.', 'Sign In Again', 'Try Again',
      '#9 Redraw', 'guest | Author', 'Open on GitHub',
    ]);
    await run('prReviewer.signIn');
    assert.deepEqual(rows(), [...about, 'Checks | 1 failed, 1 pending, 1 neutral, 2 passed', 'Open on GitHub']);
  });

  it('links each check, and only to https addresses', () => {
    const checks = review.overview.getChildren({ kind: 'checks' }).map((node) => review.overview.getTreeItem(node));
    assert.deepEqual(checks.map(({ label, command }) => [label, command?.arguments?.[0] as unknown]), [
      ['test', 'https://github.com/octo/gallery/actions/runs/1/job/2'], ['build', 'https://github.com/octo/gallery/actions/runs/1/job/3'],
      ['docs', 'https://github.com/octo/gallery/actions/runs/1/job/4'], ['legacy-ci', undefined],
      ['lint', 'https://github.com/octo/gallery/actions/runs/1/job/1'],
    ]);
  });

  it('keeps what it had when GitHub is unreachable, and recovers with Try Again', async () => {
    await answer('overview-offline');
    await run('prReviewer.refreshOverview');
    const known = [...about, 'Checks | 1 failed, 1 pending, 1 neutral, 2 passed', 'Open on GitHub'];
    assert.deepEqual(rows(), [
      'GitHub is unreachable | Could not reach GitHub. Check your connection and try again.', 'Try Again', ...known]);
    await answer('overview-finished');
    const retry = review.overview.getChildren().map((node) => review.overview.getTreeItem(node)).find(({ label }) => label === 'Try Again');
    assert.ok(retry?.command);
    await run(retry.command.command);
    assert.deepEqual(rows(), [...about, 'Checks | 1 failed, 1 neutral, 3 passed', 'Open on GitHub']);
  });

  it('shows the description in a page that cannot run anything', async () => {
    await run('prReviewer.showDescription');
    const { panel } = review.overview;
    assert.ok(panel);
    const { enableScripts, enableCommandUris, enableForms, localResourceRoots } = panel.webview.options;
    assert.deepEqual([enableScripts, enableCommandUris, enableForms, localResourceRoots], [false, false, false, []]);
    assert.match(panel.webview.html, /<h2>Why<\/h2>/);
    assert.doesNotMatch(panel.webview.html, /<script|href="command:/);
    await until('the page', () => activeTab()?.input instanceof vscode.TabInputWebview || undefined, 5000);
  });
});
