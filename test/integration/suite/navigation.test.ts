import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { padding } from '../../fixtures';
import { folder, until } from '../window';

type Side = 'base' | 'head';
const far = padding.split('\n').length - 1;
const uri = (side: Side, path: string) => vscode.Uri.joinPath(folder(side === 'base' ? 'Base' : 'PR #7'), path);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Describes what the user is looking at: both panes, the focused one and the cursor line. */
function view(): string {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  const editor = vscode.window.activeTextEditor;
  const name = (target: vscode.Uri) => {
    const side = target.toString().includes('/base/') ? 'base' : 'head';
    return target.scheme === 'file' ? `${side}:${target.path.split('/').pop()}` : 'empty';
  };
  const panes = input instanceof vscode.TabInputTextDiff
    ? `${name(input.original)} | ${name(input.modified)}`
    : input instanceof vscode.TabInputText ? name(input.uri) : 'other';
  return `${panes} @ ${editor ? `${name(editor.document.uri)}:${editor.selection.active.line}` : 'none'}`;
}

async function expectView(expected: string): Promise<void> {
  await until(`view "${expected}"`, () => (view() === expected ? true : undefined), 5000).catch(() => assert.equal(view(), expected));
  await pause(300);
  assert.equal(view(), expected, 'the view must be stable');
}

async function openAt(side: Side, path: string, text: string): Promise<void> {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('vscode.diff', uri('base', path), uri('head', path), path, { preview: false });
  await vscode.commands.executeCommand(`workbench.action.compareEditor.focus${side === 'base' ? 'Secondary' : 'Primary'}Side`);
  const editor = await until('focus', () => {
    const active = vscode.window.activeTextEditor;
    return active?.document.uri.toString() === uri(side, path).toString() ? active : undefined;
  });
  const offset = editor.document.getText().lastIndexOf(text);
  assert.ok(offset >= 0, text);
  const position = editor.document.positionAt(offset + 1);
  editor.selection = new vscode.Selection(position, position);
  await pause(300);
}

const run = (command: string) => vscode.commands.executeCommand(command);
const back = () => run('workbench.action.navigateBack');

describe('navigating from either side of the diff', () => {
  before(async () => {
    for (const side of ['head', 'base'] as const) {
      const main = uri(side, 'src/main.ts');
      await vscode.workspace.openTextDocument(main);
      await until('the language server', async () => {
        const found = await vscode.commands.executeCommand<unknown[]>('vscode.executeReferenceProvider', uri(side, 'src/shared.ts'), new vscode.Position(0, 18));
        return found.length > 3 ? true : undefined;
      });
    }
  });

  it('goes to code that only exists in the pull request, and back once', async () => {
    await openAt('head', 'src/main.ts', 'modern()');
    await run('editor.action.revealDefinition');
    await expectView(`empty | head:modern.ts @ head:modern.ts:${far}`);
    await back();
    await expectView('base:main.ts | head:main.ts @ head:main.ts:2');
  });

  it('goes to code that the pull request removed, and back once', async () => {
    await openAt('base', 'src/main.ts', 'legacy()');
    await run('editor.action.revealDefinition');
    await expectView(`base:legacy.ts | empty @ base:legacy.ts:${far}`);
    await back();
    await until('the origin', () => (view().startsWith('base:main.ts | head:main.ts') ? true : undefined), 5000);
  });

  for (const side of ['head', 'base'] as const) {
    it(`stays on the ${side} side when the file exists on both`, async () => {
      await openAt(side, 'src/main.ts', 'shared()');
      await run('editor.action.revealDefinition');
      await expectView(`base:shared.ts | head:shared.ts @ ${side}:shared.ts:0`);
    });

    it(`moves inside the same file on the ${side} side`, async () => {
      await openAt(side, 'src/usage.ts', 'local()');
      await run('editor.action.revealDefinition');
      await expectView(`base:usage.ts | head:usage.ts @ ${side}:usage.ts:${far + 1}`);
    });

    it(`shows references from the ${side} side without leaving the diff`, async () => {
      await openAt(side, 'src/shared.ts', 'shared');
      await run('editor.action.goToReferences');
      await pause(1500);
      assert.ok(view().startsWith('base:shared.ts | head:shared.ts'), view());
      // While the peek has focus VS Code reports the modified editor; closing it returns to where it was opened.
      await run('closeReferenceSearch');
      await expectView(`base:shared.ts | head:shared.ts @ ${side}:shared.ts:0`);
    });

    it(`turns a file opened by other means on the ${side} side into a diff`, async () => {
      await openAt('head', 'src/main.ts', 'shared()');
      const target = new vscode.Position(far + 1, 9);
      await vscode.window.showTextDocument(uri(side, 'src/usage.ts'), { selection: new vscode.Range(target, target) });
      await expectView(`base:usage.ts | head:usage.ts @ ${side}:usage.ts:${far + 1}`);
      const labels = vscode.window.tabGroups.all.flatMap((group) => group.tabs.map((tab) => tab.input));
      assert.equal(labels.filter((input) => input instanceof vscode.TabInputText).length, 0, 'no plain tab is left');
      await back();
      await until('the origin', () => (view().startsWith('base:main.ts | head:main.ts') ? true : undefined), 5000);
    });
  }

  it('opens library code as a regular file', async () => {
    await openAt('head', 'src/usage.ts', 'used');
    const [library] = await vscode.workspace.findFiles(new vscode.RelativePattern(vscode.Uri.file(vscode.env.appRoot), 'package.json'), null, 1);
    assert.ok(library);
    await vscode.window.showTextDocument(library);
    await pause(500);
    assert.ok(vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputText);
  });

  it('stays put when there is nothing to go to', async () => {
    await openAt('head', 'src/usage.ts', '// padding');
    const before = view();
    await run('editor.action.revealDefinition');
    await expectView(before);
  });
});
