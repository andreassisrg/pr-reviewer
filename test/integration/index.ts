import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import Mocha from 'mocha';

/** Entry point VS Code loads. The stage selects which suite runs in this window. */
export async function run(): Promise<void> {
  const mocha = new Mocha({ ui: 'bdd', timeout: 30_000, color: true });
  const suites = join(__dirname, 'suite');
  for (const file of readdirSync(suites)) {
    if (file === `${process.env['PR_REVIEWER_STAGE']}.test.js`) mocha.addFile(join(suites, file));
  }
  await new Promise<void>((resolve, reject) => {
    const runner = mocha.run((failures) => (failures ? reject(new Error(`${failures} tests failed`)) : resolve()));
    if (runner.total === 0) reject(new Error('No tests found'));
  });
}
