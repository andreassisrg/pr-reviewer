import * as assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import * as vscode from 'vscode';
import { buildMarker, projects, type Language, type Project } from '../../languages/projects';
import { expectView, openAt, uri, view } from '../view';
import { until } from '../window';

const language = process.env['PR_REVIEWER_LANGUAGE'] as Language;
const project: Project = projects[language];
const sides = ['head', 'base'] as const;
const fileName = (path: string) => path.split('/').pop();
const run = (command: string) => vscode.commands.executeCommand(command);

function lineOf(side: 'base' | 'head', path: string, text: string): number {
  const line = project.files[side][path]?.split('\n').findIndex((content) => content.includes(text)) ?? -1;
  assert.ok(line >= 0, `${text} in ${path}`);
  return line;
}

async function ready(provider: string, side: 'base' | 'head', path: string, text: string, target: string): Promise<void> {
  const document = await vscode.workspace.openTextDocument(uri(side, path));
  const position = document.positionAt(document.getText().lastIndexOf(text) + 1);
  await until(`${provider} on the ${side} side`, async () => {
    const found = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(provider, document.uri, position);
    return found.some((entry) => ('targetUri' in entry ? entry.targetUri : entry.uri).path === uri(side, target).path) || undefined;
  }, 90_000);
}

describe(`navigating ${language} code from either side of the diff`, function () {
  this.timeout(60_000);

  before(async function () {
    // The files only reach the disk when the extension starts.
    await vscode.extensions.getExtension('andreassisrg.pr-reviewer')?.activate();
    this.timeout(120_000);
    await Promise.all(sides.map(async (side) => {
      const { path, created } = project.only[side];
      // Servers answer some requests, without results, while they still index the project.
      await ready('vscode.executeDefinitionProvider', side, project.main, created, path);
      await ready('vscode.executeImplementationProvider', side, project.main, project.call, path);
      await ready('vscode.executeReferenceProvider', side, project.shared, 'helper', project.main);
    }));
  });

  if (language === 'gradle') {
    it('ran the build scripts, which the restricted window must not do', () => {
      for (const side of sides) assert.ok(existsSync(uri(side, buildMarker).fsPath), side);
    });
  }

  for (const side of sides) {
    const only = project.only[side];
    const alone = (line: number) => {
      const name = `${side}:${fileName(only.path)}`;
      return `${side === 'base' ? `${name} | empty` : `empty | ${name}`} @ ${name}:${line}`;
    };

    it(`goes to a definition on the ${side} side`, async () => {
      await openAt(side, project.main, only.created);
      await run('editor.action.revealDefinition');
      await expectView(alone(lineOf(side, only.path, only.type)));
    });

    it(`goes to an implementation on the ${side} side`, async () => {
      await openAt(side, project.main, project.call);
      await run('editor.action.goToImplementation');
      await expectView(alone(lineOf(side, only.path, only.method)));
    });

    it(`finds references on the ${side} side only`, async () => {
      await openAt(side, project.shared, 'helper');
      await run('editor.action.goToReferences');
      const name = fileName(project.main);
      await expectView(`base:${name} | head:${name} @ ${side}:${name}:${lineOf(side, project.main, 'helper()')}`);
    });

    const { library } = project;
    if (library) {
      it(`goes to another module on the ${side} side`, async () => {
        await openAt(side, library.user, 'run()');
        await run('editor.action.revealDefinition');
        await expectView(`base:Tool.java | head:Tool.java @ ${side}:Tool.java:${lineOf(side, library.path, 'run()')}`);
      });
    }

    if (!project.mixesSides) continue;

    it(`lists several references of the ${side} side`, async () => {
      await openAt(side, project.interface, 'Greeter');
      let listed: string[] = [];
      const original = vscode.window.showQuickPick;
      vscode.window.showQuickPick = ((items: { description: string }[]) => {
        listed = items.map(({ description }) => description);
        return Promise.resolve(undefined);
      }) as unknown as typeof original;
      try {
        await run('editor.action.goToReferences');
      } finally {
        vscode.window.showQuickPick = original;
      }
      const expected = [[project.main, 'Greeter greeter'], [only.path, 'implements Greeter']] as const;
      assert.deepEqual(listed.sort(), expected.map(([path, text]) => `${path}:${lineOf(side, path, text) + 1}`).sort());
    });

    it(`opens library code from the ${side} side as a regular file`, async () => {
      await openAt(side, project.main, 'String');
      await run('editor.action.revealDefinition');
      await until('the library', () => {
        const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        return (input instanceof vscode.TabInputText && input.uri.scheme === 'jdt') || undefined;
      }, 10_000).catch(() => assert.fail(view()));
    });
  }
});
