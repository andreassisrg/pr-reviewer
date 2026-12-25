import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { padding } from '../../fixtures';
import { expectView, openAt, pause, uri, view } from '../view';
import { until } from '../window';

const far = padding.split('\n').length - 1;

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

  for (const delay of [0, 60, 110, 160, 250]) {
    it(`turns the last of two files into a diff when opened ${delay} ms apart`, async () => {
      await openAt('head', 'src/main.ts', 'shared()');
      await vscode.window.showTextDocument(uri('head', 'src/usage.ts'));
      await pause(delay);
      await vscode.window.showTextDocument(uri('head', 'src/shared.ts'));
      await expectView('base:shared.ts | head:shared.ts @ head:shared.ts:0');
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

  it('suggests a missing language extension once', async () => {
    const messages: string[] = [];
    const original = vscode.window.showInformationMessage;
    vscode.window.showInformationMessage = ((message: string) => {
      messages.push(message);
      return Promise.resolve(undefined);
    });
    try {
      for (const language of ['go', 'plaintext', 'go']) {
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language, content: 'package main' }));
        await run('editor.action.revealDefinition');
      }
    } finally {
      vscode.window.showInformationMessage = original;
    }
    assert.equal(messages.length, 1);
    assert.match(messages[0] ?? '', /Go extension/);
    assert.ok((await vscode.commands.getCommands()).includes('extension.open'));
  });

  describe('with results that the language extension takes from the other version', () => {
    const at = (target: vscode.Uri, line: number, character = 0) => new vscode.Location(target, new vscode.Position(line, character));
    const go = async (side: 'base' | 'head', result: vscode.Location) => {
      const provider = vscode.languages.registerDefinitionProvider({ pattern: '**/README.md' }, { provideDefinition: () => result });
      try {
        await openAt(side, 'README.md', 'base');
        await run('editor.action.revealDefinition');
        await pause(500);
      } finally {
        provider.dispose();
      }
    };

    it('shows the same line of a renamed file', async () => {
      await go('base', at(uri('head', 'src/after.ts'), 2));
      await expectView('base:before.ts | head:after.ts @ base:before.ts:2');
    });

    it('finds the declaration by its name when its line changed', async () => {
      await go('base', at(uri('head', 'src/main.ts'), 2, 13));
      await expectView('base:main.ts | head:main.ts @ base:main.ts:2');
    });

    it('stays when the code does not exist on this side', async () => {
      await go('base', at(uri('head', 'src/modern.ts'), far));
      await expectView('base:README.md | head:README.md @ base:README.md:0');
    });

    it('shows the source of a compiled class', async () => {
      const compiled = vscode.workspace.registerTextDocumentContentProvider('jdt', { provideTextDocumentContent: () => 'function modern();\n' });
      try {
        await go('head', at(vscode.Uri.parse('jdt://contents/classes/src/modern.ts?=demo'), 0, 9));
        await expectView(`empty | head:modern.ts @ head:modern.ts:${far}`);
      } finally {
        compiled.dispose();
      }
    });
  });
});
