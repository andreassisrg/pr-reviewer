import { join } from 'node:path';
import * as vscode from 'vscode';
import type { ReviewSession } from './session';
import { SideMap, type FilePair, type Side } from './sideMap';

const emptyScheme = 'pr-reviewer-empty';

/** Shows files of the review, always as a comparison of both versions. */
export class DiffView {
  readonly map: SideMap;
  /** The last plain editor turned into a diff. Its entry stays in the editor history. */
  private converted: { uri: string; line: number } | undefined;
  private current: string | undefined;
  private converting = false;

  constructor(private readonly session: ReviewSession) {
    this.map = new SideMap(session.basePath, session.headPath, session.files);
  }

  register(): vscode.Disposable {
    return vscode.Disposable.from(
      vscode.workspace.registerTextDocumentContentProvider(emptyScheme, { provideTextDocumentContent: () => '' }),
      vscode.window.onDidChangeActiveTextEditor((editor) => void this.follow(editor)),
    );
  }

  sideOf(uri: vscode.Uri): Side | undefined {
    if (uri.scheme === emptyScheme) return uri.path.startsWith('/base/') ? 'base' : 'head';
    return uri.scheme === 'file' ? this.map.locate(uri.fsPath)?.side : undefined;
  }

  /** Opens a location as a diff with the cursor on its own side, or as a regular file when it is outside the review. */
  async reveal(location: vscode.Location): Promise<void> {
    const found = location.uri.scheme === 'file' ? this.map.locate(location.uri.fsPath) : undefined;
    const selection = new vscode.Range(location.range.start, location.range.start);
    await vscode.commands.executeCommand('workbench.action.keepEditor');
    if (!found) {
      await vscode.window.showTextDocument(location.uri, { selection });
      return;
    }
    await this.open(this.map.pair(found), { side: found.side, selection, preview: true });
  }

  async open(pair: FilePair, options: { side?: Side; selection?: vscode.Range; preview?: boolean } = {}): Promise<void> {
    const { side = pair.head === undefined ? 'base' : 'head', selection, preview = false } = options;
    const name = (pair.head ?? pair.base ?? '').split('/').pop();
    await vscode.commands.executeCommand(
      'vscode.diff', this.uri('base', pair), this.uri('head', pair), `${name} (PR #${this.session.pullRequest.number})`,
      { preview, selection: side === 'head' ? selection : undefined },
    );
    if (side === 'base') {
      await vscode.commands.executeCommand('workbench.action.compareEditor.focusSecondarySide');
      const editor = await activeEditor(this.uri('base', pair));
      if (editor && selection) {
        editor.selection = new vscode.Selection(selection.start, selection.start);
        editor.revealRange(selection, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      }
    }
  }

  /** The document of one side of the diff, or an empty one named after `fallback` when that side has no file. */
  uri(side: Side, pair: FilePair, fallback = pair.base ?? pair.head): vscode.Uri {
    const path = pair[side];
    if (path !== undefined) return vscode.Uri.file(join(side === 'base' ? this.session.basePath : this.session.headPath, path));
    return vscode.Uri.from({ scheme: emptyScheme, path: `/${side}/${fallback}` });
  }

  /** Ctrl+click, search and the explorer open plain files, which are replaced by their diff. */
  private async follow(editor: vscode.TextEditor | undefined): Promise<void> {
    if (!editor || this.converting) return;
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    const found = editor.document.uri.scheme === 'file' ? this.map.locate(editor.document.uri.fsPath) : undefined;
    const uri = editor.document.uri.toString();
    const pair = found && this.map.pair(found);
    const pairKey = pair && `${pair.base}\n${pair.head}`;
    if (!pair || !(tab?.input instanceof vscode.TabInputText) || tab.input.uri.toString() !== uri) {
      this.current = pairKey;
      return;
    }
    this.converting = true;
    try {
      // The editor becomes active before its target selection is applied.
      await selectionSettled(editor);
      const { selection } = editor;
      const returning = this.current === pairKey && this.converted?.uri === uri && this.converted.line === selection.active.line;
      if (returning) {
        // Going back from the diff lands on the plain editor it replaced: skip that step.
        await vscode.commands.executeCommand('workbench.action.navigateBack');
      } else {
        this.converted = { uri, line: selection.active.line };
        await this.open(pair, { side: found.side, selection, preview: tab.isPreview });
      }
      const plain = vscode.window.tabGroups.all.flatMap((group) => group.tabs)
        .filter(({ input }) => input instanceof vscode.TabInputText && input.uri.toString() === uri);
      await vscode.window.tabGroups.close(plain, true);
    } finally {
      this.converting = false;
      const active = vscode.window.activeTextEditor?.document.uri;
      const now = active?.scheme === 'file' ? this.map.locate(active.fsPath) : undefined;
      const nowPair = now && this.map.pair(now);
      this.current = nowPair && `${nowPair.base}\n${nowPair.head}`;
    }
  }
}

function selectionSettled(editor: vscode.TextEditor): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      listener.dispose();
      resolve();
    };
    const timer = setTimeout(finish, 100);
    const listener = vscode.window.onDidChangeTextEditorSelection(({ textEditor }) => {
      if (textEditor === editor) finish();
    });
  });
}

async function activeEditor(uri: vscode.Uri): Promise<vscode.TextEditor | undefined> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.uri.toString() === uri.toString()) return editor;
    await new Promise((done) => setTimeout(done, 25));
  }
  return undefined;
}
