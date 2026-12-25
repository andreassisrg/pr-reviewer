export type CheckState = 'failure' | 'pending' | 'neutral' | 'success';

export interface Check {
  id: string;
  name: string;
  state: CheckState;
  /** What the check says about itself. Untrusted. */
  detail: string;
  url: string | undefined;
}

export interface CheckRunResponse {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string | null;
  details_url: string | null;
  app: { name: string } | null;
}

export interface StatusResponse {
  id: number;
  context: string;
  state: string;
  description: string | null;
  target_url: string | null;
}

/** In the order they are listed: what needs attention comes first. */
export const checkStates: readonly CheckState[] = ['failure', 'pending', 'neutral', 'success'];

const conclusions: Record<string, CheckState> = {
  success: 'success', neutral: 'neutral', skipped: 'neutral', stale: 'neutral',
  failure: 'failure', timed_out: 'failure', startup_failure: 'failure', action_required: 'failure', cancelled: 'failure',
};
const statusStates: Record<string, CheckState> = { success: 'success', pending: 'pending', failure: 'failure', error: 'failure' };

/** Merges check runs and commit statuses, which pages may repeat when new ones arrive meanwhile. */
export function combineChecks(runs: readonly CheckRunResponse[], statuses: readonly StatusResponse[]): Check[] {
  const checks = new Map<string, Check>();
  for (const { id, name, status, conclusion, html_url, details_url, app } of runs) {
    const done = status === 'completed';
    const outcome = capitalize((done ? (conclusion ?? 'completed') : status).replaceAll('_', ' '));
    checks.set(`run ${id}`, {
      id: `run ${id}`, name, state: done ? (conclusions[conclusion ?? ''] ?? 'neutral') : 'pending',
      detail: app ? `${outcome} · ${app.name}` : outcome, url: html_url ?? details_url ?? undefined,
    });
  }
  for (const { id, context, state, description, target_url } of statuses) {
    checks.set(`status ${id}`, {
      id: `status ${id}`, name: context, state: statusStates[state] ?? 'neutral',
      detail: description || capitalize(state), url: target_url ?? undefined,
    });
  }
  return [...checks.values()].sort((a, b) =>
    checkStates.indexOf(a.state) - checkStates.indexOf(b.state) || a.name.localeCompare(b.name));
}

/** The state of all checks together, or `none` without any. */
export function overallState(checks: readonly Check[]): CheckState | 'none' {
  if (checks.length === 0) return 'none';
  return checkStates.find((state) => state !== 'neutral' && checks.some((check) => check.state === state)) ?? 'neutral';
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
