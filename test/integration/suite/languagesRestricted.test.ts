import * as assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { buildMarker, projects } from '../../languages/projects';
import { pause, uri } from '../view';
import { extensionId } from '../../extensionId';

describe('language extensions before the window is trusted', () => {
  it('neither import nor build the code of the pull request', async () => {
    // The files only reach the disk when the extension starts.
    await vscode.extensions.getExtension(extensionId)?.activate();
    assert.equal(vscode.workspace.isTrusted, false);
    for (const { main } of Object.values(projects)) {
      for (const side of ['head', 'base'] as const) await vscode.window.showTextDocument(uri(side, main), { preview: false });
    }
    await pause(20_000);
    for (const side of ['head', 'base'] as const) {
      for (const path of [buildMarker, 'target', 'core/bin', 'core/build']) assert.equal(existsSync(uri(side, path).fsPath), false, `${side} ${path}`);
    }
    const caches = process.env['PR_REVIEWER_CACHES'] ?? '';
    for (const cache of ['maven', 'gradle']) assert.equal(existsSync(join(caches, cache)), false, cache);
    assert.equal(vscode.extensions.getExtension('golang.go'), undefined);
    assert.equal(vscode.extensions.getExtension('ms-python.python'), undefined);
  });
});
