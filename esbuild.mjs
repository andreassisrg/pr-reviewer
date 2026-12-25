import { build } from 'esbuild';
import { readdirSync } from 'node:fs';

const production = process.argv.includes('--production');
const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: !production,
  minify: production,
  // Leaves the test environment out of the package.
  define: production ? { 'process.env.PR_REVIEWER_TEST': 'undefined' } : {},
  external: ['vscode', 'mocha', '@vscode/test-electron'],
};

await build({ ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js' });

if (process.argv.includes('--tests')) {
  const suites = readdirSync('test/integration/suite').map((file) => `test/integration/suite/${file}`);
  await build({
    ...common,
    entryPoints: ['test/integration/run.ts', 'test/integration/index.ts', 'test/languages/run.ts', ...suites],
    outbase: '.',
    outdir: 'out',
  });
}
