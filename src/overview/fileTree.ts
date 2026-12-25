import type { ChangedFile } from '../review/changedFiles';

export interface FolderNode {
  kind: 'folder';
  /** Relative to the repository root. */
  path: string;
  /** Several levels when each contains nothing but the next. */
  name: string;
  children: FileTreeNode[];
}

export interface FileNode {
  kind: 'file';
  name: string;
  file: ChangedFile;
}

export type FileTreeNode = FolderNode | FileNode;

/** Arranges the changed files by folder: folders first, then files, by name. */
export function buildFileTree(files: readonly ChangedFile[]): FileTreeNode[] {
  return level(files.map((file) => ({ file, parts: file.path.split('/') })), 0);
}

/** The files in the order the tree shows them. */
export function filesInOrder(nodes: readonly FileTreeNode[]): ChangedFile[] {
  return nodes.flatMap((node) => (node.kind === 'file' ? [node.file] : filesInOrder(node.children)));
}

function level(entries: { file: ChangedFile; parts: string[] }[], depth: number): FileTreeNode[] {
  const folders = new Map<string, typeof entries>();
  const leaves: FileNode[] = [];
  for (const entry of entries) {
    const name = entry.parts[depth] ?? '';
    if (entry.parts.length === depth + 1) leaves.push({ kind: 'file', name, file: entry.file });
    else {
      const inside = folders.get(name);
      if (inside) inside.push(entry);
      else folders.set(name, [entry]);
    }
  }
  const nested = [...folders].map(([name, inside]): FolderNode => {
    const children = level(inside, depth + 1);
    const [only] = children;
    if (children.length === 1 && only?.kind === 'folder') return { ...only, name: `${name}/${only.name}` };
    return { kind: 'folder', path: inside[0]?.parts.slice(0, depth + 1).join('/') ?? name, name, children };
  });
  return [...nested.sort(byName), ...leaves.sort(byName)];
}

function byName(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name, 'en', { numeric: true });
}
