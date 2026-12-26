import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { folder, until } from '../window';
import { extensionId } from '../../extensionId';

describe('the review window before it is trusted', () => {
  it('opens on the first changed file as a diff, pairing the rename', async () => {
    const input = await until('the diff', () => {
      const active = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      return active instanceof vscode.TabInputTextDiff ? active : undefined;
    });
    assert.equal(input.original.toString(), vscode.Uri.joinPath(folder('Base'), 'src/before.ts').toString());
    assert.equal(input.modified.toString(), vscode.Uri.joinPath(folder('PR #7'), 'src/after.ts').toString());
  });

  it('was not trusted on behalf of the user', async () => {
    assert.equal(vscode.workspace.isTrusted, false);
    await until('the extension', () => vscode.extensions.getExtension(extensionId)?.isActive || undefined);
  });
});
