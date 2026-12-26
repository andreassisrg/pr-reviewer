import * as assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import * as vscode from 'vscode';
import { folder } from '../window';
import { extensionId } from '../../extensionId';

// VS Code trusts this window without having asked, and the user does not agree to open the pull request in it.
describe('a review window that was trusted by a folder above it', () => {
  it('keeps the files of the pull request off the disk', async () => {
    assert.equal(vscode.workspace.isTrusted, true);
    const extension = vscode.extensions.getExtension(extensionId);
    assert.ok(extension);
    assert.equal(await extension.activate(), undefined);
    for (const name of ['PR #7', 'Base']) assert.deepEqual(readdirSync(folder(name).fsPath), ['.git']);
  });
});
