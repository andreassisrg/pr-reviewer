import * as vscode from 'vscode';
import { suggestExtension } from '../languages/suggestExtension';
import type { DiffView } from '../review/diffView';
import type { ReviewSession } from '../review/session';
import type { Side } from '../review/sideMap';
import { findCounterparts } from './counterparts';
import { locationsOnSide, toLocations, type ProviderResult } from './locations';

interface Target {
  /** The native command, replaced so that its shortcuts and menus open diffs. */
  command: string;
  /** The native command that shows several results over the focused editor. */
  peek: string;
  provider: string;
  name: string;
}

const definition: Target = {
  command: 'editor.action.revealDefinition', peek: 'editor.action.peekDefinition', provider: 'vscode.executeDefinitionProvider', name: 'definition',
};
const references: Target = {
  command: 'editor.action.goToReferences', peek: 'editor.action.referenceSearch.trigger', provider: 'vscode.executeReferenceProvider', name: 'references',
};
const targets: Target[] = [
  definition,
  references,
  { command: 'editor.action.revealDeclaration', peek: 'editor.action.peekDeclaration', provider: 'vscode.executeDeclarationProvider', name: 'declaration' },
  { command: 'editor.action.goToTypeDefinition', peek: 'editor.action.peekTypeDefinition', provider: 'vscode.executeTypeDefinitionProvider', name: 'type definition' },
  { command: 'editor.action.goToImplementation', peek: 'editor.action.peekImplementation', provider: 'vscode.executeImplementationProvider', name: 'implementation' },
];

/** Makes native code navigation keep the comparison on screen. Only active in the review window. */
export class Navigator {
  /** The side navigation started from, still relevant while reading library code outside the review. */
  private side: Side | undefined;

  constructor(private readonly view: DiffView, private readonly session: ReviewSession) {}

  register(): vscode.Disposable {
    return vscode.Disposable.from(
      ...targets.map((target) => vscode.commands.registerCommand(target.command, () => this.go(target))),
    );
  }

  private async go(target: Target): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const { uri } = editor.document;
    const position = editor.selection.active;
    this.side = this.view.sideOf(uri) ?? this.side;

    const { locations, all } = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `Finding ${target.name}...` }, () =>
      this.find(target, uri, position));
    if (vscode.window.activeTextEditor !== editor || !editor.selection.active.isEqual(position)) return;

    // Some servers only answer with the point where a name starts.
    const here = editor.document.getWordRangeAtPosition(position);
    const isHere = ({ uri: found, range }: vscode.Location) =>
      found.toString() === uri.toString() && (range.contains(position) || (here?.contains(range.start) ?? false));
    const elsewhere = locations.filter((location) => !isHere(location));
    const [only] = elsewhere;

    if (!only) {
      // Like VS Code: asking for the definition while standing on it shows who uses it.
      if (target === definition && locations.length > 0) return this.go(references);
      const word = editor.document.getText(editor.document.getWordRangeAtPosition(position));
      vscode.window.setStatusBarMessage(`$(info) No ${target.name} found for '${word.slice(0, 40)}'`, 4000);
      void suggestExtension(editor.document);
      return;
    }
    if (elsewhere.length === 1) return this.view.reveal(only);
    if (all) {
      await vscode.commands.executeCommand(target.peek);
      return;
    }
    // The native peek cannot leave out the other version, so list the results of this side.
    await this.pick(target, elsewhere);
  }

  /** Finds the results of the current side, and tells whether they are all there is. */
  private async find(target: Target, uri: vscode.Uri, position: vscode.Position): Promise<{ locations: vscode.Location[]; all: boolean }> {
    const { side } = this;
    const { map } = this.view;
    const results = await vscode.commands.executeCommand<ProviderResult>(target.provider, uri, position);
    const found = toLocations(results);
    const locations = locationsOnSide(results, side, map);
    if (locations.length === 0 && side && target !== references) {
      return { locations: locationsOnSide(await findCounterparts(found, side, this.session, this.view), side, map), all: false };
    }
    return { locations, all: locations.length === new Set(found.map(key)).size };
  }

  private async pick(target: Target, locations: vscode.Location[]): Promise<void> {
    const items = await Promise.all(locations.map(async (location) => {
      const document = await vscode.workspace.openTextDocument(location.uri);
      const { line } = location.range.start;
      const path = this.view.map.locate(location.uri.fsPath)?.path ?? vscode.workspace.asRelativePath(location.uri);
      return { label: document.lineAt(line).text.trim() || '(empty line)', description: `${path}:${line + 1}`, location };
    }));
    const picked = await vscode.window.showQuickPick(items, { title: `${items.length} ${target.name}`, matchOnDescription: true });
    if (picked) await this.view.reveal(picked.location);
  }
}

function key({ uri, range }: vscode.Location): string {
  return `${uri.toString()}#${range.start.line}:${range.start.character}`;
}
