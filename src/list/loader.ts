import type { LocalRepository } from '../git/repositories';
import type { PullRequestGroups } from '../github/client';

export interface LoadedPullRequests {
  /** After a failed refresh, what was loaded before it. */
  groups?: PullRequestGroups;
  error?: unknown;
}

export const repositoryKey = ({ clonePath, owner, repo }: LocalRepository) => `${clonePath}\n${owner}/${repo}`;

/** Loads each repository on demand and keeps the last good result when a refresh fails. */
export class PullRequestLoader {
  private readonly entries = new Map<string, { result: Promise<LoadedPullRequests>; stale: boolean }>();

  constructor(private readonly list: (repository: LocalRepository) => Promise<PullRequestGroups>) {}

  get(repository: LocalRepository): Promise<LoadedPullRequests> {
    const key = repositoryKey(repository);
    const entry = this.entries.get(key);
    if (entry && !entry.stale) return entry.result;
    const result = this.load(repository, entry?.result);
    this.entries.set(key, { result, stale: false });
    return result;
  }

  refresh(): void {
    for (const entry of this.entries.values()) entry.stale = true;
  }

  clear(): void {
    this.entries.clear();
  }

  private async load(repository: LocalRepository, previous?: Promise<LoadedPullRequests>): Promise<LoadedPullRequests> {
    try {
      return { groups: await this.list(repository) };
    } catch (error) {
      return { groups: (await previous)?.groups, error };
    }
  }
}
