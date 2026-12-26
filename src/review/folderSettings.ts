import { mkdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from '../git/git';
import type { Side } from './sideMap';

const settingsPath = '.vscode/settings.json';
const template = 'java.import.maven.projectNameTemplate';

/** What the review window relies on. */
export const reviewSettings = {
  'files.readonlyInclude': { '**': true },
  'files.readonlyExclude': {},
  'git.enabled': false,
  'diffEditor.renderSideBySide': true,
  'diffEditor.useInlineViewWhenSpaceIsLimited': false,
  'diffEditor.hideUnchangedRegions.enabled': false,
  'diffEditor.ignoreTrimWhitespace': false,
};

/**
 * The settings of a repository that help code navigation. Nothing else is taken over: many settings change what the
 * reviewer sees, and there are several ways to write each one.
 */
const accepted = [
  template, 'files.associations', 'go.buildTags', 'java.import.exclusions', 'java.project.referencedLibraries',
  'java.project.sourcePaths', 'python.analysis.exclude', 'python.analysis.extraPaths', 'python.analysis.include',
];

/**
 * The C# extension opens a solution by itself only when it finds a single one, and here each side has its own. When it
 * finds none, it opens every project of both sides.
 */
const solutions = ['*.sln', '*.slnx'];

/** Whether the file on disk may differ from the one the repository tracks. File systems may ignore case. */
export function isExtendedByReview(path: string): boolean {
  return path.toLowerCase() === settingsPath;
}

/**
 * The settings of a folder win over the ones of the window, so a pull request could undo what the review relies on.
 *
 * The Java extension skips a Maven project whose name it already imported, and both sides have the same
 * names. It only reads the setting that tells them apart from the settings of each folder.
 */
export async function applySettings(worktree: string, side: Side): Promise<void> {
  const folder = join(worktree, '.vscode');
  const file = join(worktree, settingsPath);
  const [folderInfo, fileInfo] = await Promise.all([folder, file].map((path) => stat(path).catch(() => undefined)));
  if ((folderInfo && !folderInfo.isDirectory()) || (fileInfo && !fileInfo.isFile())) return;

  const tracked = (fileInfo && parseSettings(await readFile(file, 'utf8'))) ?? {};
  const own = Object.fromEntries(Object.entries(tracked).filter(([name]) => accepted.includes(name)));
  const has = async (...names: string[]) => (await git(['ls-files', '-z', '--', ...names.map((pattern) => `:(glob)**/${pattern}`)], { cwd: worktree })) !== '';
  const [isMaven, hasSolution] = await Promise.all([has('pom.xml'), has(...solutions)]);
  const name = typeof own[template] === 'string' && own[template] ? own[template] : '[groupId]-[artifactId]';
  const excluded = [
    ...(fileInfo ? [] : [folderInfo ? settingsPath : '.vscode']),
    ...(hasSolution ? solutions.map((pattern) => `**/${pattern}`) : []),
  ];
  const hidden = {
    ...(fileInfo && { 'search.exclude': { [settingsPath]: true } }),
    ...(excluded.length > 0 && { 'files.exclude': Object.fromEntries(excluded.map((pattern) => [pattern, true])) }),
  };
  await mkdir(folder, { recursive: true });
  await writeFile(file, JSON.stringify({ ...own, ...hidden, ...reviewSettings, ...(isMaven && { [template]: `${name}-${side}` }) }, null, 2));
}

/** What VS Code has to know before a file is shown: the Java extension reads the names once, when it starts. */
export async function readEssentialSettings(worktree: string): Promise<Record<string, unknown>> {
  const written = parseSettings(await readFile(join(worktree, settingsPath), 'utf8').catch(() => '')) ?? {};
  return Object.fromEntries(Object.entries(written).filter(([name]) => name === 'files.readonlyInclude' || name === template));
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
