export type DiffSide = 'LEFT' | 'RIGHT';

export interface ReviewComment {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  /** Part of a review that was not submitted, so only its author sees it. */
  pending: boolean;
  mine: boolean;
}

export interface Lines {
  start: number;
  end: number;
}

export interface ReviewThread {
  id: string;
  path: string;
  side: DiffSide;
  subject: 'line' | 'file';
  /** Where the thread sits in the latest version, when it still has a place there. */
  lines?: Lines;
  /** Where the thread was written, in the version it was written for. */
  originalLines?: Lines;
  originalCommitSha?: string;
  outdated: boolean;
  resolved: boolean;
  resolvedBy?: string;
  canReply: boolean;
  canResolve: boolean;
  canUnresolve: boolean;
  comments: ReviewComment[];
}

export interface PendingReview {
  id: string;
  commitSha?: string;
  draftCount: number;
  /** The summary, which only the website saves before submitting. */
  body: string;
}

export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

export interface SubmittedReview {
  id: string;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED';
  body: string;
  url: string;
  commitSha?: string;
}

export interface ReviewState {
  pullRequestId: string;
  /** The latest commit of the pull request, which may be newer than the one under review. */
  headSha: string;
  viewer: string;
  viewerDidAuthor: boolean;
  status: 'OPEN' | 'CLOSED' | 'MERGED';
  /** The review this account started and has not submitted. GitHub allows one per pull request. */
  pending?: PendingReview;
}

/** Where a new thread goes. Without lines it is about the whole file. */
export interface NewThread {
  path: string;
  side: DiffSide;
  lines?: Lines;
}

const commentFields = `pageInfo { hasNextPage endCursor }
  nodes { id body createdAt state viewerDidAuthor author { login } originalCommit { oid } }`;

export const reviewQuery = `query Review($owner: String!, $repo: String!, $number: Int!, $threads: Boolean!, $after: String) {
  viewer { login }
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      id
      headRefOid
      state
      viewerDidAuthor
      reviews(first: 10, states: PENDING) { nodes { id body viewerDidAuthor commit { oid } comments { totalCount } } }
      reviewThreads(first: 50, after: $after) @include(if: $threads) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id path diffSide subjectType line startLine originalLine originalStartLine startDiffSide
          isOutdated isResolved resolvedBy { login } viewerCanReply viewerCanResolve viewerCanUnresolve
          comments(first: 50) { ${commentFields} }
        }
      }
    }
  }
}`;

export const commentsQuery = `query ThreadComments($thread: ID!, $after: String) {
  node(id: $thread) { ... on PullRequestReviewThread { comments(first: 100, after: $after) { ${commentFields} } } }
}`;

export const startReviewMutation = `mutation StartReview($input: AddPullRequestReviewInput!) {
  addPullRequestReview(input: $input) { pullRequestReview { id comments(first: 1) { nodes { id } } } }
}`;

export const addThreadMutation = `mutation AddThread($input: AddPullRequestReviewThreadInput!) {
  addPullRequestReviewThread(input: $input) { thread { comments(first: 1) { nodes { id } } } }
}`;

export const replyMutation = `mutation Reply($input: AddPullRequestReviewThreadReplyInput!) {
  addPullRequestReviewThreadReply(input: $input) { comment { id } }
}`;

export const resolveMutation = `mutation Resolve($input: ResolveReviewThreadInput!) {
  resolveReviewThread(input: $input) { thread { id } }
}`;

export const unresolveMutation = `mutation Unresolve($input: UnresolveReviewThreadInput!) {
  unresolveReviewThread(input: $input) { thread { id } }
}`;

const submittedFields = 'id state body url commit { oid }';

export const submittedReviewsQuery = `query SubmittedReviews($owner: String!, $repo: String!, $number: Int!, $author: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviews(last: 50, author: $author, states: [APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED]) { nodes { ${submittedFields} } }
    }
  }
}`;

export const submitPendingMutation = `mutation SubmitPending($input: SubmitPullRequestReviewInput!) {
  result: submitPullRequestReview(input: $input) { pullRequestReview { ${submittedFields} } }
}`;

export const submitNewMutation = `mutation SubmitNew($input: AddPullRequestReviewInput!) {
  result: addPullRequestReview(input: $input) { pullRequestReview { ${submittedFields} } }
}`;

export const deleteReviewMutation = `mutation DeleteReview($input: DeletePullRequestReviewInput!) {
  deletePullRequestReview(input: $input) { pullRequestReview { id } }
}`;

export interface SubmittedNode {
  id: string;
  state: SubmittedReview['state'];
  body: string;
  url: string;
  commit: { oid: string } | null;
}

export function toSubmittedReview({ commit, ...review }: SubmittedNode): SubmittedReview {
  return { ...review, commitSha: commit?.oid };
}

export interface Page<T> {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: T[];
}

export interface CommentNode {
  id: string;
  body: string;
  createdAt: string;
  state: 'PENDING' | 'SUBMITTED';
  viewerDidAuthor: boolean;
  author: { login: string } | null;
  originalCommit: { oid: string } | null;
}

export interface ThreadNode {
  id: string;
  path: string;
  diffSide: DiffSide;
  startDiffSide: DiffSide | null;
  subjectType: 'LINE' | 'FILE';
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  originalStartLine: number | null;
  isOutdated: boolean;
  isResolved: boolean;
  resolvedBy: { login: string } | null;
  viewerCanReply: boolean;
  viewerCanResolve: boolean;
  viewerCanUnresolve: boolean;
  comments: Page<CommentNode>;
}

export interface ReviewResponse {
  viewer: { login: string };
  repository: {
    pullRequest: {
      id: string;
      headRefOid: string;
      state: ReviewState['status'];
      viewerDidAuthor: boolean;
      reviews: { nodes: { id: string; body: string; viewerDidAuthor: boolean; commit: { oid: string } | null; comments: { totalCount: number } }[] };
      reviewThreads?: Page<ThreadNode>;
    };
  };
}

export function toReviewState({ viewer, repository: { pullRequest } }: ReviewResponse): ReviewState {
  const pending = pullRequest.reviews.nodes.find(({ viewerDidAuthor }) => viewerDidAuthor);
  return {
    pullRequestId: pullRequest.id,
    headSha: pullRequest.headRefOid,
    viewer: viewer.login,
    viewerDidAuthor: pullRequest.viewerDidAuthor,
    status: pullRequest.state,
    pending: pending && {
      id: pending.id, commitSha: pending.commit?.oid, draftCount: pending.comments.totalCount, body: pending.body,
    },
  };
}

export function toReviewThread(node: ThreadNode, comments: CommentNode[]): ReviewThread {
  const isFile = node.subjectType === 'FILE';
  // A range may start on the other side, where its first line number means something else.
  const sameSide = !node.startDiffSide || node.startDiffSide === node.diffSide;
  const lines = (start: number | null, end: number | null) =>
    isFile || end === null ? undefined : { start: (sameSide ? start : null) ?? end, end };
  return {
    id: node.id,
    path: node.path,
    side: node.diffSide,
    subject: isFile ? 'file' : 'line',
    lines: lines(node.startLine, node.line),
    originalLines: lines(node.originalStartLine, node.originalLine),
    originalCommitSha: comments[0]?.originalCommit?.oid,
    outdated: node.isOutdated,
    resolved: node.isResolved,
    resolvedBy: node.resolvedBy?.login,
    canReply: node.viewerCanReply,
    canResolve: node.viewerCanResolve,
    canUnresolve: node.viewerCanUnresolve,
    comments: comments.map(({ id, author, body, createdAt, state, viewerDidAuthor }) => ({
      id, author: author?.login ?? 'ghost', body, createdAt, pending: state === 'PENDING', mine: viewerDidAuthor,
    })),
  };
}

/** The shape GraphQL and REST share, apart from the names of the range fields. */
export function threadPosition({ side, lines }: NewThread): { side: DiffSide; line: number; start?: number } | undefined {
  if (!lines) return undefined;
  return { side, line: lines.end, start: lines.start === lines.end ? undefined : lines.start };
}
