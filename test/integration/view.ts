import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { folder, until } from './window';

export type Side = 'base' | 'head';
export const uri = (side: Side, path: string) => vscode.Uri.joinPath(folder(side === 'base' ? 'Base' : 'PR #7'), path);
export const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Describes what the user is looking at: both panes, the focused one and the cursor line. */
export function view(): string {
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

export async function expectView(expected: string): Promise<void> {
  await until(`view "${expected}"`, () => (view() === expected ? true : undefined), 5000).catch(() => assert.equal(view(), expected));
  await pause(300);
  assert.equal(view(), expected, 'the view must be stable');
}

export async function openAt(side: Side, path: string, text: string): Promise<void> {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('vscode.diff', uri('base', path), uri('head', path), path, { preview: false });
  await vscode.commands.executeCommand(`workbench.action.compareEditor.focus${side === 'base' ? 'Secondary' : 'Primary'}Side`);
  const editor = await until('focus', () => {
    const active = vscode.window.activeTextEditor;
    return active?.document.uri.toString() === uri(side, path).toString() ? active : undefined;
  }, 10_000).catch(() => assert.fail(`${side}:${path} was not focused: ${view()}, window focused: ${vscode.window.state.focused}`));
  const offset = editor.document.getText().lastIndexOf(text);
  assert.ok(offset >= 0, text);
  const position = editor.document.positionAt(offset + 1);
  editor.selection = new vscode.Selection(position, position);
  await pause(300);
}
