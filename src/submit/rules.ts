import type { PullRequest } from '../github/client';
import type { ReviewEvent, ReviewState } from '../github/reviews';

export const eventLabels: Record<ReviewEvent, string> = { COMMENT: 'Comment', APPROVE: 'Approve', REQUEST_CHANGES: 'Request Changes' };

export function allowedEvents({ viewerDidAuthor }: ReviewState): ReviewEvent[] {
  return viewerDidAuthor ? ['COMMENT'] : ['COMMENT', 'APPROVE', 'REQUEST_CHANGES'];
}

/** Why this review cannot be submitted yet. The API accepts some of these, but the website does not. */
export function findProblem(event: ReviewEvent, summary: string, state: ReviewState): string | undefined {
  if (!allowedEvents(state).includes(event)) return 'On your own pull request you can only comment.';
  if (summary.trim()) return undefined;
  if (event === 'REQUEST_CHANGES') return 'Write a summary that explains the changes you are requesting.';
  if (event === 'COMMENT' && !state.pending?.draftCount) return 'Write a summary. There are no draft comments to submit.';
  return undefined;
}

/** What the user should know while writing the review. */
export function describe(pull: PullRequest, state: ReviewState): string[] {
  const { pending, viewerDidAuthor, status } = state;
  const notes: string[] = [];
  if (pending) {
    notes.push(`Your pending review on GitHub has ${drafts(pending.draftCount)}, including any written on the website. Everything is submitted together.`);
  }
  if (viewerDidAuthor) notes.push('This is your own pull request. GitHub does not let authors approve it or request changes, so you can only comment.');
  if (status !== 'OPEN') {
    notes.push(`This pull request is already ${status.toLowerCase()}. GitHub may not accept an approval or a request for changes. A comment is the safe choice.`);
  }
  return [...notes, ...commitWarnings(pull, state)];
}

/** What the user has to confirm before submitting. */
export function warnings(pull: PullRequest, state: ReviewState, event: ReviewEvent, notSent: number): string[] {
  const found = commitWarnings(pull, state);
  if (found.length > 0 && event === 'APPROVE') found.push('Your approval may count for commits you have not seen here.');
  if (notSent > 0) {
    found.push(`${notSent === 1 ? 'One comment' : `${notSent} comments`} in this window did not reach GitHub and will not be part of the review.`);
  }
  return found;
}

function commitWarnings({ headSha }: PullRequest, { headSha: latest, pending }: ReviewState): string[] {
  const found: string[] = [];
  if (latest !== headSha) {
    found.push(`This pull request has newer commits. You are looking at ${short(headSha)}, and the latest is ${short(latest)}.`);
  }
  if (pending?.commitSha && pending.commitSha !== headSha) {
    const when = latest === headSha ? 'an earlier commit' : pending.commitSha === latest ? 'a newer commit' : 'another commit';
    found.push(`Your pending review was started on ${when}, ${short(pending.commitSha)}. GitHub will submit it for that one, not for ${short(headSha)}.`);
  }
  return found;
}

export function drafts(count: number): string {
  return count === 0 ? 'no draft comments' : count === 1 ? '1 draft comment' : `${count} draft comments`;
}

function short(sha: string): string {
  return sha.slice(0, 7);
}
