import * as vscode from 'vscode';
import type { ChangedFile } from '../review/changedFiles';
import type { DiffView } from '../review/diffView';
import { pairOf } from '../review/sideMap';
import { plainText } from '../treeMessages';
import { buildFileTree, filesInOrder, type FileTreeNode } from './fileTree';

/** Only the items of this view use it, so no other file in the window changes color. */
const fileScheme = 'pr-reviewer-file';

// Own colors: the ones of the Git extension do not exist until the window is trusted.
const looks: Record<ChangedFile['status'], { badge: string; label: string; color: string }> = {
  added: { badge: 'A', label: 'Added', color: 'prReviewer.addedForeground' },
  deleted: { badge: 'D', label: 'Deleted', color: 'prReviewer.deletedForeground' },
  modified: { badge: 'M', label: 'Modified', color: 'prReviewer.modifiedForeground' },
  renamed: { badge: 'R', label: 'Renamed', color: 'prReviewer.renamedForeground' },
};

export class ChangedFilesView implements vscode.TreeDataProvider<FileTreeNode>, vscode.FileDecorationProvider {
  /** The changed file on screen. */
  current: ChangedFile | undefined;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private roots: FileTreeNode[] = [];
  private files: ChangedFile[] = [];
  private readonly parents = new Map<FileTreeNode, FileTreeNode>();
  private readonly nodes = new Map<ChangedFile, FileTreeNode>();
  private last: ChangedFile | undefined;
  private opened: ChangedFile | undefined;
  private tree?: vscode.TreeView<FileTreeNode>;

  constructor(files: readonly ChangedFile[], private readonly view: DiffView) {
    this.setFiles(files);
  }

  /** Shows the files of another version of the pull request. */
  update(files: readonly ChangedFile[]): void {
    this.setFiles(files);
    this.changed.fire();
    if (this.tree) this.tree.description = String(this.files.length);
    this.current = this.last = this.opened = undefined;
    this.follow();
  }

  private setFiles(files: readonly ChangedFile[]): void {
    this.parents.clear();
    this.nodes.clear();
    this.roots = buildFileTree(files);
    this.files = filesInOrder(this.roots);
    const visit = (node: FileTreeNode) => {
      if (node.kind === 'file') this.nodes.set(node.file, node);
      else for (const child of node.children) { this.parents.set(child, node); visit(child); }
    };
    this.roots.forEach(visit);
  }

  register(): vscode.Disposable {
    const tree = vscode.window.createTreeView('prReviewer.changedFiles', { treeDataProvider: this, showCollapseAll: true });
    tree.description = String(this.files.length);
    this.tree = tree;
    this.follow();
    return vscode.Disposable.from(
      tree,
      tree.onDidChangeVisibility(() => this.mark()),
      vscode.window.registerFileDecorationProvider(this),
      vscode.window.tabGroups.onDidChangeTabs(() => this.follow()),
      vscode.window.tabGroups.onDidChangeTabGroups(() => this.follow()),
      vscode.commands.registerCommand('prReviewer.openChangedFile', (path: unknown) => this.open(this.files.find((file) => file.path === path))),
      vscode.commands.registerCommand('prReviewer.nextChangedFile', () => this.step(1)),
      vscode.commands.registerCommand('prReviewer.previousChangedFile', () => this.step(-1)),
    );
  }

  get first(): ChangedFile | undefined {
    return this.files[0];
  }

  getChildren(node?: FileTreeNode): FileTreeNode[] {
    if (!node) return this.roots;
    return node.kind === 'folder' ? node.children : [];
  }

  getParent(node: FileTreeNode): FileTreeNode | undefined {
    return this.parents.get(node);
  }

  // Labels, descriptions and tooltips stay plain strings: paths are untrusted.
  getTreeItem(node: FileTreeNode): vscode.TreeItem {
    const { None, Expanded } = vscode.TreeItemCollapsibleState;
    const item = new vscode.TreeItem(plainText(node.name), node.kind === 'folder' ? Expanded : None);
    if (node.kind === 'folder') {
      item.id = `${node.path}/`;
      item.tooltip = plainText(node.path);
      item.resourceUri = vscode.Uri.from({ scheme: fileScheme, path: `/${node.path}` });
      return item;
    }
    const { path, status, previousPath, binary } = node.file;
    const { label } = looks[status];
    const previous = previousPath === undefined ? undefined : plainText(previousPath);
    item.id = path;
    // The query tells the decoration provider, which only receives this address, what happened to the file.
    item.resourceUri = vscode.Uri.from({ scheme: fileScheme, path: `/${path}`, query: status });
    item.description = [previous && `← ${previous}`, binary && 'Binary'].filter(Boolean).join(' · ');
    item.tooltip = `${plainText(path)}\n${previous ? `Renamed from ${previous}` : label}${binary ? '\nBinary file' : ''}`;
    item.accessibilityInformation = { label: `${plainText(path)}, ${previous ? `renamed from ${previous}` : label}${binary ? ', binary file' : ''}` };
    item.command = { command: 'prReviewer.openChangedFile', title: 'Open Changes', arguments: [path] };
    return item;
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== fileScheme || !Object.hasOwn(looks, uri.query)) return undefined;
    const { badge, label, color } = looks[uri.query as ChangedFile['status']];
    return new vscode.FileDecoration(badge, label, new vscode.ThemeColor(color));
  }

  async open(file: ChangedFile | undefined): Promise<void> {
    if (!file) return;
    this.opened = file;
    await this.view.openChanged(file);
    this.follow();
  }

  private async step(by: 1 | -1): Promise<void> {
    const from = this.current ?? this.last;
    const target = from ? this.files[this.files.indexOf(from) + by] : this.first;
    if (target) await this.open(target);
    else vscode.window.setStatusBarMessage(`$(info) This is the ${by === 1 ? 'last' : 'first'} changed file`, 4000);
  }

  private follow(): void {
    const shown = this.shown();
    if (shown === this.current) return;
    this.current = shown;
    this.last = shown ?? this.last;
    this.mark();
  }

  private shown(): ChangedFile | undefined {
    const { activeTab, tabs } = vscode.window.tabGroups.activeTabGroup;
    if (!activeTab) return tabs.length > 0 ? this.current : undefined;
    const { input, label } = activeTab;
    if (input instanceof vscode.TabInputTextDiff) return this.fileOf(input.modified) ?? this.fileOf(input.original);
    if (input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom) return this.fileOf(input.uri);
    if (input !== undefined) return undefined;
    // VS Code does not say which files a comparison of images or binary files shows, only its title.
    const isShown = (file: ChangedFile) => this.view.title(pairOf(file)) === label;
    return this.opened && isShown(this.opened) ? this.opened : this.files.find(isShown);
  }

  private fileOf(uri: vscode.Uri): ChangedFile | undefined {
    const found = this.view.locate(uri);
    if (!found) return undefined;
    const { base, head } = this.view.map.pair(found);
    return this.files.find((file) => {
      const pair = pairOf(file);
      return pair.base === base && pair.head === head;
    });
  }

  /** Selects the current file, like the explorer does. Revealing would bring back a view the user has hidden. */
  private mark(): void {
    const node = this.current && this.nodes.get(this.current);
    if (node && this.tree?.visible) void this.tree.reveal(node, { select: true, focus: false }).then(undefined, () => undefined);
  }
}
