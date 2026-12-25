import { mkdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from '../git/git';
import type { Side } from '../review/sideMap';

const settingsPath = '.vscode/settings.json';
const template = 'java.import.maven.projectNameTemplate';

/** Whether the file on disk may differ from the one the repository tracks. File systems may ignore case. */
export function isExtendedByReview(path: string): boolean {
  return path.toLowerCase() === settingsPath;
}

/**
 * The Java extension skips a Maven project whose name it already imported, and both sides have the same
 * names. It only reads the setting that tells them apart from the settings of each folder.
 */
export async function separateMavenProjects(worktree: string, side: Side, signal?: AbortSignal): Promise<void> {
  if (!(await git(['ls-files', '-z', '--', ':(glob)**/pom.xml'], { cwd: worktree, signal }))) return;
  const folder = join(worktree, '.vscode');
  const file = join(worktree, settingsPath);
  const [folderInfo, fileInfo] = await Promise.all([folder, file].map((path) => stat(path).catch(() => undefined)));
  if ((folderInfo && !folderInfo.isDirectory()) || (fileInfo && !fileInfo.isFile())) return;

  const own = fileInfo ? parseSettings(await readFile(file, 'utf8')) : {};
  if (!own) return;
  const name = typeof own[template] === 'string' && own[template] ? own[template] : '[groupId]-[artifactId]';
  const hidden = fileInfo
    ? { 'search.exclude': { ...(own['search.exclude'] as object | undefined), [settingsPath]: true } }
    : { 'files.exclude': { [folderInfo ? settingsPath : '.vscode']: true } };
  await mkdir(folder, { recursive: true });
  await writeFile(file, JSON.stringify({ ...own, ...hidden, [template]: `${name}-${side}` }, null, 2));
}

/** Removes the settings of the review. Checking out the version again brings back the ones of the repository. */
export async function removeSettings(worktree: string): Promise<void> {
  // Without a settings folder there is nothing to remove, and a folder with other files stays.
  await rm(join(worktree, settingsPath), { force: true }).catch(() => undefined);
  await rmdir(join(worktree, '.vscode')).catch(() => undefined);
}

/** Reads JSON with comments and trailing commas. Returns nothing when even that fails. */
function parseSettings(text: string): Record<string, unknown> | undefined {
  try {
    const json = text
      .replace(/^\uFEFF/, '')
      .replace(/("(?:\\.|[^"\\])*(?:"|$))|\/\/.*|\/\*[\s\S]*?(?:\*\/|$)/g, (_match, string?: string) => string ?? '')
      .replace(/("(?:\\.|[^"\\])*(?:"|$))|,(?=\s*[}\]])/g, (_match, string?: string) => string ?? '');
    const value: unknown = json.trim() ? JSON.parse(json) : {};
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
