import * as assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import * as vscode from 'vscode';
import type { ReviewSession } from '../../../src/review/session';

describe('opening a pull request', () => {
  it('prepares the review from the repository open in this window', async () => {
    const session = await vscode.commands.executeCommand<ReviewSession | undefined>('prReviewer.openPullRequest', 7);
    assert.ok(session);
    assert.ok(existsSync(session.workspaceFile));
    writeFileSync(process.env['PR_REVIEWER_RESULT'] ?? '', session.workspaceFile);
  });

  it('reports a pull request that does not exist without throwing', async () => {
    assert.equal(await vscode.commands.executeCommand('prReviewer.openPullRequest', 999), undefined);
  });
});
