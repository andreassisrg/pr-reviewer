import * as assert from 'node:assert/strict';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import * as vscode from 'vscode';
import { committedSettings } from '../../fixtures';
import { pause } from '../view';
import { folder, until } from '../window';

describe('the review window', () => {
  it('opens on the first changed file as a diff, pairing the rename', async () => {
    const input = await until('the diff', () => {
      const active = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      return active instanceof vscode.TabInputTextDiff ? active : undefined;
    });
    assert.equal(input.original.toString(), vscode.Uri.joinPath(folder('Base'), 'src/before.ts').toString());
    assert.equal(input.modified.toString(), vscode.Uri.joinPath(folder('PR #7'), 'src/after.ts').toString());
  });

  for (const [name, target] of [['PR #7', 'modern.ts'], ['Base', 'legacy.ts']] as const) {
    it(`resolves definitions inside ${name}`, async () => {
      const main = vscode.Uri.joinPath(folder(name), 'src/main.ts');
      await vscode.workspace.openTextDocument(main);
      const definition = await until('the definition', async () => {
        const found = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
          'vscode.executeDefinitionProvider', main, new vscode.Position(2, 33));
        const uris = found.map((entry) => ('targetUri' in entry ? entry.targetUri : entry.uri).toString());
        return uris.find((uri) => uri !== main.toString());
      });
      assert.equal(definition, vscode.Uri.joinPath(folder(name), 'src', target).toString());
    });
  }

  it('shows code that was generated on one side next to an empty pane', async () => {
    const file = vscode.Uri.joinPath(folder('PR #7'), 'src/generated.ts');
    writeFileSync(file.fsPath, 'export const generated = 1;\n');
    try {
      await vscode.window.showTextDocument(file);
      const input = await until('the diff', () => {
        const active = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        return active instanceof vscode.TabInputTextDiff && active.modified.path.endsWith('generated.ts') ? active : undefined;
      });
      assert.equal(input.original.scheme, 'pr-reviewer-empty');
    } finally {
      rmSync(file.fsPath);
    }
  });

  it('shows a file that is missing on disk as committed, not as deleted', async () => {
    const file = vscode.Uri.joinPath(folder('PR #7'), 'src/shared.ts').fsPath;
    renameSync(file, `${file}.away`);
    try {
      await vscode.window.showTextDocument(vscode.Uri.joinPath(folder('Base'), 'src/shared.ts'));
      const input = await until('the diff', () => {
        const active = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        return active instanceof vscode.TabInputTextDiff && active.original.path.endsWith('shared.ts') ? active : undefined;
      });
      assert.equal(input.modified.scheme, 'pr-reviewer-committed');
    } finally {
      renameSync(`${file}.away`, file);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
  });

  it('does not let files be edited', async () => {
    const editor = await vscode.window.showTextDocument(vscode.Uri.joinPath(folder('PR #7'), 'src/shared.ts'));
    await vscode.commands.executeCommand('type', { text: 'x' });
    assert.equal(editor.document.isDirty, false);
  });

  it('shows tracked settings as committed, without what the review added to them', async () => {
    for (const [side, name] of [['head', 'PR #7'], ['base', 'Base']] as const) {
      const file = vscode.Uri.joinPath(folder(name), '.vscode/settings.json');
      assert.match(new TextDecoder().decode(await vscode.workspace.fs.readFile(file)), /projectNameTemplate/);
      await vscode.window.showTextDocument(file);
      const input = await until('the diff', () => {
        const active = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        return active instanceof vscode.TabInputTextDiff && active.modified.path.endsWith('settings.json') ? active : undefined;
      });
      for (const shown of [input.original, input.modified]) {
        assert.equal((await vscode.workspace.openTextDocument(shown)).getText(), committedSettings);
      }
      const settled = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).every((tab) => !(tab.input instanceof vscode.TabInputText));
      await until('the plain file to be replaced', () => settled() || undefined);
      await until(`focus on ${side}`, () => (vscode.window.activeTextEditor?.document.uri.path.startsWith(`/${side}/`) ? true : undefined));
      await pause(300);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
  });
});
