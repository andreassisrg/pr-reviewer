import * as vscode from 'vscode';
import { findMovedLines } from '../comments/movedLines';
import { git } from '../git/git';
import { shaOf } from '../review/checkout';
import type { DiffView } from '../review/diffView';
import type { ReviewSession } from '../review/session';
import type { Side } from '../review/sideMap';

/** A class that the Java extension compiled from the review, in the output folder of a Maven module. */
export function isCompiled({ scheme, path }: vscode.Uri): boolean {
  return scheme === 'jdt' && /^\/(?:test-)?classes\//.test(path);
}

/**
 * The Java extension cannot tell the two versions of a Maven module apart. Code that uses the module leads to either
 * version, or to the classes compiled from it. This finds the same code on the side the user is on.
 */
export async function findCounterparts(
  locations: readonly vscode.Location[], side: Side, session: ReviewSession, view: DiffView,
): Promise<vscode.Location[]> {
  const found = await Promise.all(locations.slice(0, 20).map((location) =>
    findCounterpart(location, side, session, view).catch(() => [])));
  return found.flat();
}

async function findCounterpart(
  { uri, range }: vscode.Location, side: Side, session: ReviewSession, view: DiffView,
): Promise<vscode.Location[]> {
  const other = view.locate(uri);
  let paths: string[];
  if (other) {
    const path = view.map.pair(other)[side];
    if (path === undefined) return [];
    const line = range.start.line + 1;
    const moved = await findMovedLines(
      session.root, `${shaOf(session.pullRequest, other.side)}:${other.path}`, `${shaOf(session.pullRequest, side)}:${path}`, { start: line, end: line });
    if (moved) {
      const start = new vscode.Position(moved.start - 1, range.start.character);
      return [new vscode.Location(view.uri(side, { base: path, head: path }), start)];
    }
    paths = [path];
  } else if (isCompiled(uri)) {
    paths = await findSources(uri, side === 'base' ? session.basePath : session.headPath);
  } else {
    return [];
  }
  const document = await vscode.workspace.openTextDocument(uri);
  const name = document.getText(document.getWordRangeAtPosition(range.start));
  return (await Promise.all(paths.map((path) => findDeclarations(view.uri(side, { base: path, head: path }), name)))).flat();
}

/** The files a class may come from. Its address holds the output folder, the package and the class. */
async function findSources({ path }: vscode.Uri, worktree: string): Promise<string[]> {
  const [, , ...parts] = path.split('/');
  const file = (parts.pop() ?? '').replace(/(?:\$.*)?\.class$/, '.java');
  const source = [...parts.join('/').split('.'), file].join('/');
  const files = (await git(['ls-files', '-z'], { cwd: worktree })).split('\0');
  return files.filter((candidate) => `/${candidate}`.endsWith(`/${source}`));
}

async function findDeclarations(uri: vscode.Uri, name: string): Promise<vscode.Location[]> {
  await vscode.workspace.openTextDocument(uri);
  const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[] | undefined>('vscode.executeDocumentSymbolProvider', uri);
  const found: vscode.Location[] = [];
  const visit = (symbol: vscode.DocumentSymbol) => {
    // Java adds the parameters to the name.
    if (symbol.name.replace(/[(<].*/, '') === name) found.push(new vscode.Location(uri, symbol.selectionRange));
    symbol.children.forEach(visit);
  };
  symbols?.forEach(visit);
  return found;
}
