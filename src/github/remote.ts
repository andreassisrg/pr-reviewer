export interface RepositoryId {
  owner: string;
  repo: string;
}

const patterns = [
  /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?(?:ssh\.)?github\.com(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i,
  /^(?:[^@/]+@)?github\.com:([^/]+)\/([^/]+?)(?:\.git)?\/?$/i,
];

export function parseGitHubRemote(url: string): RepositoryId | undefined {
  for (const pattern of patterns) {
    const [, owner, repo] = pattern.exec(url.trim()) ?? [];
    if (owner && repo) return { owner, repo };
  }
  return undefined;
}
