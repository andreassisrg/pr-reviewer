import * as assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { DependencySetup } from '../../../src/dependencies/dependencySetup';
import { greetLine } from '../../monorepo';
import { folder, until } from '../window';
import { extensionId } from '../../extensionId';

const uri = (side: 'base' | 'head', path: string) => vscode.Uri.joinPath(folder(side === 'base' ? 'Base' : 'PR #8'), path);

async function definitionFrom(side: 'base' | 'head', text: string): Promise<{ input: unknown; editor: vscode.TextEditor }> {
  const main = uri(side, 'packages/app/main.ts');
  await until(`the definition of ${text}`, async () => {
    const document = await vscode.workspace.openTextDocument(main);
    const position = document.positionAt(document.getText().lastIndexOf(text) + 1);
    const found = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', main, position);
    const other = found.some((entry) => ('targetUri' in entry ? entry.targetUri : entry.uri).toString() !== main.toString());
    return other || undefined;
  });
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('vscode.diff', uri('base', 'packages/app/main.ts'), uri('head', 'packages/app/main.ts'), 'main');
  const origin = await until('focus', async () => {
    await vscode.commands.executeCommand(`workbench.action.compareEditor.focus${side === 'base' ? 'Secondary' : 'Primary'}Side`);
    const active = vscode.window.activeTextEditor;
    return active?.document.uri.toString() === main.toString() ? active : undefined;
  });
  const position = origin.document.positionAt(origin.document.getText().lastIndexOf(text) + 1);
  origin.selection = new vscode.Selection(position, position);
  const editor = await until('the destination', async () => {
    // Linking packages restarts the TypeScript server, which may still be loading on the first try.
    if (vscode.window.activeTextEditor === origin) await vscode.commands.executeCommand('editor.action.revealDefinition');
    const active = vscode.window.activeTextEditor;
    return active && active.document.uri.toString() !== main.toString() ? active : undefined;
  });
  return { input: vscode.window.tabGroups.activeTabGroup.activeTab?.input, editor };
}

describe('dependencies of the review window', () => {
  let setup: DependencySetup;
  const asked: string[] = [];
  const installed = () => existsSync(join(folder('PR #8').fsPath, 'tools', 'node_modules', 'two'));

  before(async () => {
    const extension = vscode.extensions.getExtension<{ dependencies: DependencySetup }>(extensionId);
    assert.ok(extension);
    setup = (await extension.activate()).dependencies;
    await setup.missing();
  });

  const staysOn = (side: 'base' | 'head') => async () => {
    const { input, editor } = await definitionFrom(side, 'greet()');
    assert.ok(input instanceof vscode.TabInputTextDiff);
    assert.equal(input.original.toString(), uri('base', 'packages/greet/index.ts').toString());
    assert.equal(input.modified.toString(), uri('head', 'packages/greet/index.ts').toString());
    assert.equal(editor.document.uri.toString(), uri(side, 'packages/greet/index.ts').toString());
    await until('the cursor', () => editor.selection.active.line === greetLine[side] || undefined, 5000);
  };

  it('goes from the pull request to its own version of a workspace package', staysOn('head'));
  it('goes from the base to its own version of a workspace package', staysOn('base'));

  it('opens an installed library as a regular file', async () => {
    const { input, editor } = await definitionFrom('head', 'left');
    assert.ok(input instanceof vscode.TabInputText);
    assert.match(editor.document.uri.path, /\/clone\/node_modules\/left\/index\.d\.ts$/);
  });

  it('installs nothing when the user cancels', async () => {
    setup.confirm = (message, detail) => {
      asked.push(message, detail);
      return Promise.resolve(false);
    };
    await vscode.commands.executeCommand('prReviewer.installDependencies');
    assert.equal(asked[0], 'Install dependencies of pull request #8 by @someone?');
    assert.match(asked[1] ?? '', /third-party code.*can run scripts on this machine/);
    assert.match(asked[1] ?? '', /PR #8 \(tools\):\nnpm ci --prefix \.$/);
    assert.equal(installed(), false);
    assert.equal((await setup.missing()).length, 1);
  });

  it('installs after the user confirms, and navigation still works', async () => {
    setup.confirm = () => Promise.resolve(true);
    await vscode.commands.executeCommand('prReviewer.installDependencies');
    assert.equal(installed(), true);
    assert.deepEqual(await setup.missing(), []);
    await staysOn('head')();
  });
});
