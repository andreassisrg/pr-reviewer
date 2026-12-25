import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { git } from '../git/git';
import type { ChangedFile } from './changedFiles';
import { isExtendedByReview } from './folderSettings';
import type { ReviewSession } from './session';
import { pairOf, SideMap, type FilePair, type Location, type Side } from './sideMap';

const emptyScheme = 'pr-reviewer-empty';
/** Shows a file as committed, when the one on disk was extended by the review or may be another one. */
const committedScheme = 'pr-reviewer-committed';
/** VS Code previews these as media, which cannot show the empty side of a comparison. */
const media = /\.(?:jpe?g|jpe|png|bmp|gif|ico|webp|avif|mp3|wav|ogg|oga|mp4|webm)$/i;

/** Shows files of the review, always as a comparison of both versions. */
export class DiffView {
  map: SideMap;
  /** The last plain editor turned into a diff. Its entry stays in the editor history. */
  private converted: { uri: string; line: number } | undefined;
  private current: string | undefined;
  private converting = false;
  /** A plain editor opened while another one was being turned into a diff. */
  private waiting: vscode.TextEditor | undefined;
  /** Files of the review that are not on disk, although they should be. */
  private readonly lost = new Set<string>();
  private readonly committedChanged = new vscode.EventEmitter<vscode.Uri>();

  constructor(private readonly session: ReviewSession) {
    this.map = new SideMap(session.basePath, session.headPath, session.files);
  }

  register(): vscode.Disposable {
    return vscode.Disposable.from(
      vscode.workspace.registerTextDocumentContentProvider(emptyScheme, { provideTextDocumentContent: () => '' }),
      this.committedChanged,
      vscode.workspace.registerTextDocumentContentProvider(committedScheme, {
        onDidChange: this.committedChanged.event,
        provideTextDocumentContent: (uri) => {
          const { side, path } = this.locate(uri)!;
          return git(['cat-file', 'blob', `HEAD:${path}`], { cwd: side === 'base' ? this.session.basePath : this.session.headPath });
        },
      }),
      vscode.window.onDidChangeActiveTextEditor((editor) => void this.follow(editor)),
      keepEmptySideNeutral(),
    );
  }

  /** The file of the review that a document shows. */
  locate(uri: vscode.Uri): Location | undefined {
    if (uri.scheme === committedScheme) {
      const [, side, ...path] = uri.path.split('/');
      return { side: side === 'base' ? 'base' : 'head', path: path.join('/') };
    }
    return uri.scheme === 'file' ? this.map.locate(uri.fsPath) : undefined;
  }

  sideOf(uri: vscode.Uri): Side | undefined {
    if (uri.scheme === emptyScheme) return uri.path.startsWith('/base/') ? 'base' : 'head';
    return this.locate(uri)?.side;
  }

  /** Whether the version under review has a file. */
  async exists({ side, path }: Location): Promise<boolean> {
    const cwd = side === 'base' ? this.session.basePath : this.session.headPath;
    return git(['cat-file', '-e', `HEAD:${path}`], { cwd }).then(() => true, () => false);
  }

  /** Points the open comparisons at the version now under review, and closes the ones whose files are gone. */
  async sessionChanged(renames: Record<Side, Map<string, string>>): Promise<void> {
    this.map = new SideMap(this.session.basePath, this.session.headPath, this.session.files);
    this.converted = undefined;
    this.lost.clear();
    for (const { uri } of vscode.workspace.textDocuments) if (uri.scheme === committedScheme) this.committedChanged.fire(uri);
    const focused = vscode.window.tabGroups.activeTabGroup.viewColumn;
    for (const { tabs, viewColumn, activeTab } of [...vscode.window.tabGroups.all]) {
      const shown = activeTab?.input;
      let next = shown instanceof vscode.TabInputTextDiff ? { base: shown.original, head: shown.modified } : undefined;
      let changed = false;
      for (const { input, isPreview, isActive } of [...tabs]) {
        const uris = input instanceof vscode.TabInputTextDiff ? [input.modified, input.original]
          : input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom ? [input.uri] : [];
        const locations = uris.map((uri) => this.locate(uri)).filter((location) => location !== undefined);
        if (locations.length === 0) continue;
        const pair = await this.successor(locations, renames);
        const now = pair && { base: this.uri('base', pair), head: this.uri('head', pair) };
        if (input instanceof vscode.TabInputTextDiff) {
          if (now?.base.toString() === input.original.toString() && now.head.toString() === input.modified.toString()) continue;
          if (now) await vscode.commands.executeCommand('vscode.diff', now.base, now.head, this.title(pair), { viewColumn, preserveFocus: true, preview: isPreview });
          if (isActive) next = now;
        } else if (pair) {
          continue;
        }
        changed = true;
        const same = tabKey(input);
        await vscode.window.tabGroups.close(vscode.window.tabGroups.all.filter((group) => group.viewColumn === viewColumn)
          .flatMap((group) => group.tabs).filter((tab) => tabKey(tab.input) === same), true);
      }
      // Opening the others may have covered the one on screen.
      if (changed && next) {
        await vscode.commands.executeCommand('vscode.diff', next.base, next.head, this.titleOf(next), { viewColumn, preserveFocus: viewColumn !== focused });
      }
    }
  }

  private titleOf({ base, head }: Record<Side, vscode.Uri>): string | undefined {
    const found = this.locate(head) ?? this.locate(base);
    return found && this.title(this.map.pair(found));
  }

  /** The comparison that shows a file in the version now under review. The pull request's side decides. */
  private async successor(locations: Location[], renames: Record<Side, Map<string, string>>): Promise<FilePair | undefined> {
    for (const { side, path } of locations) {
      for (const candidate of new Set([renames[side].get(path) ?? path, path])) {
        if (await this.exists({ side, path: candidate })) return this.map.pair({ side, path: candidate });
      }
    }
    return undefined;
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

  title(pair: FilePair): string {
    return `${(pair.head ?? pair.base ?? '').split('/').pop()} (PR #${this.session.pullRequest.number})`;
  }

  /** Opens a changed file, or only the side that exists when it is not text. */
  async openChanged(file: ChangedFile): Promise<void> {
    const pair = pairOf(file);
    const side = pair.base === undefined ? 'head' : pair.head === undefined ? 'base' : undefined;
    if (side && (file.binary || media.test(file.path))) {
      await vscode.commands.executeCommand('vscode.open', this.uri(side, pair), { preview: true });
    } else {
      await this.open(pair, { preview: true });
    }
  }

  async open(pair: FilePair, options: { side?: Side; selection?: vscode.Range; preview?: boolean } = {}): Promise<void> {
    pair = await this.onDisk(pair);
    const { side = pair.head === undefined ? 'base' : 'head', selection, preview = false } = options;
    await vscode.commands.executeCommand(
      'vscode.diff', this.uri('base', pair), this.uri('head', pair), this.title(pair),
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

  /** Leaves out a side whose file is missing, as with code that was generated on the other side only. */
  private async onDisk(pair: FilePair): Promise<FilePair> {
    const [base, head] = await Promise.all((['base', 'head'] as const).map(async (side) => {
      const uri = this.uri(side, pair);
      const path = pair[side];
      if (path === undefined || uri.scheme !== 'file' || (await stat(uri.fsPath).then(() => true, () => false))) return path;
      if (!(await this.exists({ side, path }))) return undefined;
      // Hiding a file that the commit has could hide a change.
      this.lost.add(`${side}/${path}`);
      return path;
    }));
    return base === undefined && head === undefined ? pair : { base, head };
  }

  /** The document of one side of the diff, or an empty one named after `fallback` when that side has no file. */
  uri(side: Side, pair: FilePair, fallback = pair.base ?? pair.head): vscode.Uri {
    const path = pair[side];
    if (path !== undefined && (isExtendedByReview(path) || this.session.ambiguous[side].includes(path) || this.lost.has(`${side}/${path}`))) return vscode.Uri.from({ scheme: committedScheme, path: `/${side}/${path}` });
    if (path !== undefined) return vscode.Uri.file(join(side === 'base' ? this.session.basePath : this.session.headPath, path));
    return vscode.Uri.from({ scheme: emptyScheme, path: `/${side}/${fallback}` });
  }

  /** Ctrl+click, search and the explorer open plain files, which are replaced by their diff. */
  private async follow(editor: vscode.TextEditor | undefined): Promise<void> {
    if (!editor) return;
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    if (this.converting) {
      if (tab?.input instanceof vscode.TabInputText && tab.input.uri.toString() === editor.document.uri.toString()) this.waiting = editor;
      return;
    }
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
      if (this.waiting && this.waiting.document.uri.toString() !== uri) {
        // Another file replaced this one, and is handled below.
      } else if (returning) {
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
    const { waiting } = this;
    this.waiting = undefined;
    if (!waiting || waiting.document.uri.toString() === uri) return;
    // The diff may have opened over the newer file.
    if (vscode.window.activeTextEditor === waiting) await this.follow(waiting);
    else await vscode.window.showTextDocument(waiting.document.uri, { selection: waiting.selection });
  }
}

/** An empty document still has one line, which would show as removed in a new file and as added in a deleted one. */
function keepEmptySideNeutral(): vscode.Disposable {
  const neutral = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    // Above the color of the comparison, which is drawn in the same layer.
    backgroundColor: 'var(--vscode-editor-background); z-index: 1',
  });
  const cover = (editors: readonly vscode.TextEditor[]) => {
    for (const editor of editors) {
      if (editor.document.uri.scheme === emptyScheme) editor.setDecorations(neutral, [new vscode.Range(0, 0, 0, 0)]);
    }
  };
  cover(vscode.window.visibleTextEditors);
  return vscode.Disposable.from(neutral, vscode.window.onDidChangeVisibleTextEditors(cover));
}

function tabKey(input: unknown): string | undefined {
  if (input instanceof vscode.TabInputTextDiff) return `${input.original.toString()}\n${input.modified.toString()}`;
  return input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom ? input.uri.toString() : undefined;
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
