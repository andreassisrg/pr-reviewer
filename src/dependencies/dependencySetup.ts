import * as vscode from 'vscode';
import { redact } from '../redact';
import type { ReviewSession } from '../review/session';
import { describeCommand } from './commands';
import { Dependencies, type DependencyState, type MissingDependencies } from './dependencies';
import { printable } from './paths';
import { hasPython, useInterpreter } from './pythonInterpreter';

/** Prepares the dependencies of the review window in the background and offers to install the missing ones. */
export class DependencySetup {
  /** Replaced in tests, which cannot click a modal. */
  confirm = confirmInstall;
  private readonly dependencies: Dependencies;
  private readonly closing = new AbortController();
  private latest: Promise<DependencyState>;
  private installing: Promise<void> | undefined;
  /** What was missing when the user was last asked. */
  private offered = '';

  constructor(
    private readonly session: ReviewSession, private readonly memory: vscode.Memento, private readonly log: vscode.LogOutputChannel,
  ) {
    this.dependencies = new Dependencies(session);
    this.latest = this.refresh();
  }

  register(): vscode.Disposable {
    void this.offer();
    return vscode.Disposable.from(
      vscode.commands.registerCommand('prReviewer.installDependencies', () => this.install()),
      vscode.workspace.onDidGrantWorkspaceTrust(() => {
        this.latest = this.latest.then(() => this.refresh());
        void this.offer();
      }),
      { dispose: () => this.closing.abort() },
    );
  }

  /** Settles when the dependencies found so far are in place. */
  async missing(): Promise<MissingDependencies[]> {
    return (await this.latest).missing;
  }

  /** Changes the files under review while nothing is linked or installed, and prepares the dependencies again. */
  async whileHeld(work: () => Promise<void>): Promise<void> {
    if (this.installing) throw new Error('Dependencies are being installed. Update the review when that ends.');
    const changed = this.latest.then(work);
    this.latest = changed.catch(() => undefined).then(() => this.refresh());
    await changed;
    void this.offer();
  }

  install(): Promise<void> {
    this.installing ??= this.askAndInstall().finally(() => { this.installing = undefined; });
    return this.installing;
  }

  private async refresh(): Promise<DependencyState> {
    try {
      const state = await this.dependencies.reuse();
      if (!hasPython()) state.missing = state.missing.filter(({ root }) => root.language !== 'python');
      if (vscode.workspace.isTrusted) await this.apply(state);
      return state;
    } catch (error) {
      this.log.error(`Could not prepare the dependencies: ${messageOf(error)}`);
      return { linked: false, interpreters: {}, missing: [] };
    }
  }

  private async apply({ linked, interpreters }: DependencyState): Promise<void> {
    // The TypeScript server does not always notice packages that appear after it started. It may not be running.
    if (linked) await vscode.commands.executeCommand('typescript.restartTsServer').then(undefined, () => undefined);
    for (const [side, path] of [['head', this.session.headPath], ['base', this.session.basePath]] as const) {
      const interpreter = interpreters[side];
      if (interpreter) await useInterpreter(vscode.Uri.file(path), interpreter, this.memory);
    }
  }

  private async offer(): Promise<void> {
    const missing = await this.missing();
    const asked = JSON.stringify(missing.map(({ side, root: { language, dir } }) => [side, language, dir]));
    if (missing.length === 0 || this.offered === asked || !vscode.workspace.isTrusted) return;
    this.offered = asked;
    const install = 'Install...';
    const places = [...new Set(missing.map((entry) => this.placeOf(entry)))];
    const listed = places.length > 3 ? `${places.slice(0, 3).join(', ')} and ${places.length - 3} more` : places.join(', ');
    const choice = await vscode.window.showInformationMessage(
      `Your clone does not have the same dependencies installed for ${listed}. Code navigation into them is limited.`, install);
    if (choice === install) await this.install();
  }

  private async askAndInstall(): Promise<void> {
    const missing = await this.missing();
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showInformationMessage('Dependencies can only be installed after you trust this window.');
      return;
    }
    if (missing.length === 0) {
      void vscode.window.showInformationMessage('There are no dependencies left to install.');
      return;
    }
    const { number, author } = this.session.pullRequest;
    const commands = missing.map((entry) => `${this.placeOf(entry)}:\n${entry.commands.map(describeCommand).join('\n')}`);
    const accepted = await this.confirm(
      `Install dependencies of pull request #${number} by @${author}?`,
      `This is third-party code. Installing it can run scripts on this machine.\n\n${commands.join('\n\n')}`,
    );
    if (!accepted) return;

    const failures = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Installing dependencies', cancellable: true },
      (progress, cancellation) => this.installAll(missing, progress, cancellation),
    );
    if (failures.length === 0) return;
    const showLog = 'Show Log';
    void vscode.window.showErrorMessage(`Some dependencies were not installed. ${failures.join(' ')}`, showLog)
      .then((choice) => { if (choice === showLog) this.log.show(); });
  }

  private async installAll(
    missing: MissingDependencies[], progress: vscode.Progress<{ message: string }>, cancellation: vscode.CancellationToken,
  ): Promise<string[]> {
    const cancelled = new AbortController();
    cancellation.onCancellationRequested(() => cancelled.abort());
    const signal = AbortSignal.any([cancelled.signal, this.closing.signal]);
    const failures: string[] = [];
    for (const entry of missing) {
      if (signal.aborted) break;
      const place = this.placeOf(entry);
      progress.report({ message: place });
      for (const command of entry.commands) this.log.info(`${place}: ${describeCommand(command)}`);
      try {
        await this.dependencies.install(entry, { signal, onLine: (line) => this.log.info(redact(line)) });
      } catch (error) {
        if (signal.aborted) break;
        this.log.error(`${place}: ${messageOf(error)}`);
        failures.push(`${place}: ${messageOf(error)}`);
      }
    }
    if (this.closing.signal.aborted) return [];
    // Also brings back the links that were removed for the installation.
    this.latest = this.refresh().then(async (state) => {
      if (!state.linked && vscode.workspace.isTrusted) await this.apply({ ...state, linked: true, interpreters: {} });
      return state;
    });
    await this.latest;
    return failures;
  }

  private placeOf({ side, root: { dir } }: MissingDependencies): string {
    const name = side === 'head' ? `PR #${this.session.pullRequest.number}` : 'Base';
    return dir ? `${name} (${printable(dir)})` : name;
  }
}

async function confirmInstall(message: string, detail: string): Promise<boolean> {
  const install = 'Install Anyway';
  return (await vscode.window.showWarningMessage(message, { modal: true, detail }, install)) === install;
}

function messageOf(error: unknown): string {
  return redact(error instanceof Error ? error.message : String(error));
}
