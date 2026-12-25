import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { downloadAndUnzipVSCode, runTests } from '@vscode/test-electron';
import { SessionStore } from '../../src/review/session';
import { git, write } from '../fixtures';
import { emulateFocus, freePort } from '../integration/focus';
import { projects, type Language } from './projects';

/** Runs the real language extensions of this machine, copied, over a review of each project. macOS only for now. */
const checkout = resolve(__dirname, '../../..');
const logs = join(checkout, 'out', 'languages');
const installed = join(homedir(), '.vscode', 'extensions');
const gradle = { version: '8.14.3', sha256: 'bd71102213493060956ec229d946beee57158dbd89d0e62b91bca0fa2c5f3531' };
/** Only a safety net: the tests have shorter limits of their own. */
const limit = 300_000;

class Skipped extends Error {}

type Stage = Language | 'restricted';

/** The newest installed copy of an extension. */
function findExtension(id: string): string {
  const copies = readdirSync(installed)
    .filter((name) => name.startsWith(`${id}-`) && /^\d/.test(name.slice(id.length + 1)))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const newest = copies.at(-1);
  if (!newest) throw new Skipped(`${id} is not installed`);
  return newest;
}

async function installGradle(root: string): Promise<string> {
  const response = await fetch(`https://services.gradle.org/distributions/gradle-${gradle.version}-bin.zip`);
  if (!response.ok) throw new Error(`Gradle download failed: ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(archive).digest('hex') !== gradle.sha256) throw new Error('Gradle checksum does not match');
  const folder = join(root, 'dist');
  mkdirSync(folder);
  writeFileSync(join(folder, 'gradle.zip'), archive);
  execFileSync('unzip', ['-q', 'gradle.zip'], { cwd: folder });
  return join(folder, `gradle-${gradle.version}`);
}

/** Gradle 8.14 does not run on the Java 25 bundled with the Java extension. */
function findJava21(): string {
  try {
    return execFileSync('/usr/libexec/java_home', ['-F', '-v', '21'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    throw new Skipped('no Java 21 to run Gradle');
  }
}

async function userSettings(stage: Stage, root: string, caches: string): Promise<object> {
  const quiet = {
    'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false, 'telemetry.telemetryLevel': 'off', 'redhat.telemetry.enabled': false,
    'java.jdt.ls.vmargs': '-Xmx1G', 'java.configuration.maven.userSettings': join(root, 'maven.xml'),
    'java.import.gradle.user.home': join(caches, 'gradle'),
    'go.toolsManagement.autoUpdate': false, 'go.toolsManagement.checkForUpdates': 'off', 'go.survey.prompt': false,
  };
  writeFileSync(join(root, 'maven.xml'), `<settings><localRepository>${join(caches, 'maven')}</localRepository></settings>`);
  if (stage === 'gradle') {
    write(join(caches, 'gradle'), { 'gradle.properties': 'org.gradle.daemon.idletimeout=10000\norg.gradle.jvmargs=-Xmx512m\n' });
    return { ...quiet, 'java.import.gradle.java.home': findJava21(), 'java.import.gradle.home': await installGradle(root) };
  }
  if (stage === 'go') {
    const gopls = join(homedir(), 'go', 'bin', 'gopls');
    if (!existsSync(gopls)) throw new Skipped('gopls is not installed');
    // A copy, so that its process can be told apart from the ones of the user.
    execFileSync('cp', ['-c', gopls, join(root, 'gopls')]);
    return { ...quiet, 'go.alternateTools': { gopls: join(root, 'gopls') } };
  }
  return quiet;
}

async function run(stage: Stage, vscodeExecutablePath: string): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'prl-')));
  const port = await freePort();
  const stopEmulation = emulateFocus(port);
  const deadline = setTimeout(() => stop(root), limit);
  try {
    const parts = stage === 'restricted' ? Object.values(projects) : [projects[stage]];
    const extensions = [...new Set(parts.flatMap((project) => project.extensions))].map(findExtension);
    mkdirSync(join(root, 'x'));
    for (const extension of extensions) execFileSync('cp', ['-cR', join(installed, extension), join(root, 'x', extension)]);
    const caches = join(root, 'caches');
    write(join(root, 'u', 'User'), { 'settings.json': JSON.stringify(await userSettings(stage, root, caches)) });

    const remote = join(root, 'remote');
    mkdirSync(remote);
    git(remote, 'init', '-q', '-b', 'main');
    git(remote, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    const commit = (side: 'base' | 'head') => {
      for (const { files } of parts) write(remote, files[side]);
      git(remote, 'add', '-A');
      git(remote, 'commit', '-qm', side);
      return git(remote, 'rev-parse', 'HEAD');
    };
    const mergeBaseSha = commit('base');
    git(remote, 'rm', '-rq', '.');
    const headSha = commit('head');
    const store = new SessionStore(join(root, 'u', 'User', 'globalStorage', 'andreassisrg.pr-reviewer', 'sessions'));
    const session = await store.prepare({
      clonePath: remote, fetchUrl: remote,
      pullRequest: { owner: 'octo', repo: 'demo', number: 7, title: 'Modernize', author: 'someone', url: 'https://github.com/octo/demo/pull/7', headSha, mergeBaseSha },
    });
    // As if the user had agreed. Nobody can answer here.
    await store.trust(session);
    const { workspaceFile } = session;

    const log = createWriteStream(join(logs, `${stage}.log`));
    await runTests({
      vscodeExecutablePath,
      extensionDevelopmentPath: checkout,
      extensionTestsPath: join(checkout, 'out', 'test', 'integration', 'index.js'),
      enableWorkspaceTrust: stage === 'restricted',
      extensionTestsEnv: {
        PR_REVIEWER_STAGE: stage === 'restricted' ? 'languagesRestricted' : 'languages',
        PR_REVIEWER_LANGUAGE: stage,
        PR_REVIEWER_CACHES: caches,
        // Keeps the caches of the user as they are.
        GRADLE_USER_HOME: join(caches, 'gradle'),
        GOPATH: join(caches, 'go'),
        GOCACHE: join(caches, 'go', 'build'),
        GOPLSCACHE: join(caches, 'go', 'gopls'),
      },
      launchArgs: [workspaceFile, '--extensions-dir', join(root, 'x'), '--user-data-dir', join(root, 'u'), `--remote-debugging-port=${port}`],
      stdout: log,
      stderr: log,
    });
  } finally {
    stopEmulation();
    clearTimeout(deadline);
    stop(root);
    // Go makes the modules it downloads read-only.
    execFileSync('chmod', ['-R', 'u+w', root]);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

/** Ends whatever still runs from the temporary folder, such as a Gradle daemon, or has its caches there, such as `go`. Nothing else names it. */
function stop(root: string): void {
  for (const line of execFileSync('ps', ['-axwwE', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n')) {
    if (!line.includes(`${root}/`)) continue;
    try {
      process.kill(Number.parseInt(line, 10), 'SIGKILL');
    } catch {
      // It ended by itself.
    }
  }
}

async function main(): Promise<void> {
  rmSync(logs, { recursive: true, force: true });
  mkdirSync(logs, { recursive: true });
  const all: Stage[] = ['gradle', 'go', 'python', 'maven', 'maven-modules', 'restricted'];
  const queue = process.argv.length > 2 ? all.filter((stage) => process.argv.includes(stage)) : all;
  let failed = queue.length === 0;
  const vscodeExecutablePath = await downloadAndUnzipVSCode(process.env['VSCODE_TEST_VERSION'] ?? 'stable');
  const worker = async () => {
    for (let stage = queue.shift(); stage; stage = queue.shift()) {
      const started = Date.now();
      const report = (result: string) => console.log(`${result}: ${stage} (${Math.round((Date.now() - started) / 1000)}s)`);
      try {
        await run(stage, vscodeExecutablePath);
        report('PASSED');
      } catch (error) {
        if (error instanceof Skipped) {
          report(`SKIPPED, ${error.message}`);
          continue;
        }
        failed = true;
        const log = join(logs, `${stage}.log`);
        if (existsSync(log)) console.error(readFileSync(log, 'utf8').split('\n').slice(-60).join('\n'));
        console.error(error);
        report('FAILED');
      }
    }
  };
  // Each instance may hold a Java server, so no more than two at once.
  await Promise.all([worker(), worker()]);
  if (failed) process.exitCode = 1;
}

void main();
