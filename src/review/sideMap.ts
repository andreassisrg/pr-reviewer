import { isAbsolute, relative, sep } from 'node:path';
import type { ChangedFile } from './changedFiles';

export type Side = 'base' | 'head';

export interface Location {
  side: Side;
  /** Relative to the repository root, with forward slashes. */
  path: string;
}

/** The path of a file on each side; `undefined` where it does not exist. */
export interface FilePair {
  base: string | undefined;
  head: string | undefined;
}

/** Relates files on one side of the review to their counterpart on the other. */
export class SideMap {
  private readonly byBase = new Map<string, FilePair>();
  private readonly byHead = new Map<string, FilePair>();

  constructor(private readonly basePath: string, private readonly headPath: string, files: readonly ChangedFile[]) {
    for (const file of files) {
      const pair = pairOf(file);
      if (pair.base !== undefined) this.byBase.set(pair.base, pair);
      if (pair.head !== undefined) this.byHead.set(pair.head, pair);
    }
  }

  locate(fsPath: string): Location | undefined {
    for (const [side, root] of [['base', this.basePath], ['head', this.headPath]] as const) {
      const path = relative(root, fsPath);
      if (path && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)) {
        const location = { side, path: path.split(sep).join('/') };
        // Installed packages live inside the worktree without being part of the review.
        return location.path.split('/').includes('node_modules') && !this.changed(location) ? undefined : location;
      }
    }
    return undefined;
  }

  pair(location: Location): FilePair {
    return this.changed(location) ?? { base: location.path, head: location.path };
  }

  private changed({ side, path }: Location): FilePair | undefined {
    return (side === 'base' ? this.byBase : this.byHead).get(path);
  }
}

export function pairOf(file: ChangedFile): FilePair {
  return {
    base: file.status === 'added' ? undefined : (file.previousPath ?? file.path),
    head: file.status === 'deleted' ? undefined : file.path,
  };
}
