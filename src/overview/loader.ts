import type { Check } from '../github/checks';
import { GitHubError, type PullRequestDetails } from '../github/client';

export interface OverviewSource {
  details(): Promise<PullRequestDetails>;
  checks(): Promise<Check[]>;
}

/** Keeps the last good answers, and follows checks that are still running while someone is looking. */
export class OverviewLoader {
  details?: PullRequestDetails;
  checks?: Check[];
  /** Why the latest request failed. */
  error?: unknown;
  private visible = false;
  private disposed = false;
  private timer?: NodeJS.Timeout;
  /** Whether the latest request for the details worked. */
  private detailsLoaded = false;
  private lastRequest = 0;
  private refreshing?: Promise<void>;
  private polling?: Promise<void>;

  constructor(private readonly source: OverviewSource, private readonly changed: () => void, private readonly interval = 30_000) {}

  setVisible(visible: boolean): void {
    this.visible = visible;
    if (visible && this.lastRequest === 0) void this.refresh();
    else this.schedule();
  }

  refresh(): Promise<void> {
    this.refreshing ??= (this.polling ?? Promise.resolve())
      .then(() => this.load([this.loadDetails(), this.loadChecks()]))
      .finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
  }

  private poll(): void {
    if (this.refreshing || this.polling) return;
    const requests = this.detailsLoaded ? [this.loadChecks()] : [this.loadDetails(), this.loadChecks()];
    this.polling = this.load(requests).finally(() => { this.polling = undefined; });
  }

  private async loadDetails(): Promise<void> {
    this.detailsLoaded = false;
    this.details = await this.source.details();
    this.detailsLoaded = true;
  }

  private async loadChecks(): Promise<void> {
    this.checks = await this.source.checks();
  }

  private async load(requests: Promise<void>[]): Promise<void> {
    clearTimeout(this.timer);
    this.lastRequest = Date.now();
    const failed = (await Promise.allSettled(requests)).find((result) => result.status === 'rejected');
    this.error = failed?.reason;
    if (this.disposed) return;
    this.changed();
    this.schedule();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    const running = this.checks?.some(({ state }) => state === 'pending');
    // Asking again only helps with problems that go away on their own.
    const hopeless = this.error !== undefined && !(this.error instanceof GitHubError && ['offline', 'server'].includes(this.error.kind));
    if (!this.visible || this.disposed || !running || hopeless) return;
    this.timer = setTimeout(() => this.poll(), Math.max(0, this.lastRequest + this.interval - Date.now()));
  }
}
