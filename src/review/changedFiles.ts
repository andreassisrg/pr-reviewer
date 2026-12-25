export interface ChangedFile {
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  /** Path in the head, or in the base when the file was deleted. */
  path: string;
  previousPath?: string;
}

/** Parses `git diff --name-status -z`. */
export function parseNameStatus(output: string): ChangedFile[] {
  const fields = output.split('\0');
  const files: ChangedFile[] = [];
  for (let i = 0; i + 1 < fields.length; ) {
    const code = fields[i++]?.[0];
    const path = fields[i++] ?? '';
    if (code === 'R') files.push({ status: 'renamed', path: fields[i++] ?? '', previousPath: path });
    else if (code === 'C') files.push({ status: 'added', path: fields[i++] ?? '' });
    else files.push({ status: code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified', path });
  }
  return files;
}
