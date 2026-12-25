import { parseGitHubRemote, type RepositoryId } from '../github/remote';
import { git } from './git';

export interface LocalRepository extends RepositoryId {
  clonePath: string;
}

/** The distinct GitHub repositories that the given folders have as remotes. */
export async function findGitHubRepositories(folders: readonly string[]): Promise<LocalRepository[]> {
  const found = new Map<string, LocalRepository>();
  for (const folder of folders) {
    let remotes: string;
    let clonePath: string;
    try {
      clonePath = (await git(['rev-parse', '--show-toplevel'], { cwd: folder })).trim();
      remotes = await git(['config', '--get-regexp', '^remote\\..*\\.url$'], { cwd: folder });
    } catch {
      continue; // Not a repository, or one without remotes.
    }
    for (const line of remotes.split('\n')) {
      const id = parseGitHubRemote(line.slice(line.indexOf(' ') + 1));
      if (id) found.set(`${clonePath}\n${id.owner}/${id.repo}`.toLowerCase(), { ...id, clonePath });
    }
  }
  return [...found.values()];
}
