// Build script: bundles the extension host code, the webview UI and helper scripts with esbuild.
import * as esbuild from 'esbuild';
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';

const args = new Set(process.argv.slice(2));
const prod = args.has('--prod');
const watch = args.has('--watch');
const common = { bundle: true, minify: prod, sourcemap: prod ? false : 'linked', logLevel: 'info', legalComments: 'none', charset: 'utf8' };
const node = { ...common, platform: 'node', format: 'cjs', target: 'node18' };

mkdirSync('dist', { recursive: true });
copyFileSync('node_modules/@vscode/codicons/dist/codicon.css', 'dist/codicon.css');
copyFileSync('node_modules/@vscode/codicons/dist/codicon.ttf', 'dist/codicon.ttf');
writeFileSync('dist/askpass.sh', '#!/bin/sh\nELECTRON_RUN_AS_NODE=1 "$MEGAGIT_NODE" "$MEGAGIT_ASKPASS_MAIN" "$@"\n', { mode: 0o755 });

const editor = { ...node, entryPoints: ['src/ext/git-editor.ts'], outfile: 'dist/git-editor.js' };
const web = [
  { ...common, platform: 'browser', format: 'iife', target: 'chrome108', entryPoints: ['src/web/main.ts'], outfile: 'dist/web.js' },
  { ...common, entryPoints: ['src/web/style.css'], outfile: 'dist/web.css' },
];
const builds = [editor];
const only = args.has('--test') || args.has('--harness');
if (!only || args.has('--all')) {
  builds.push(
    { ...node, entryPoints: ['src/ext/extension.ts'], outfile: 'dist/extension.js', external: ['vscode'] },
    { ...node, entryPoints: ['src/ext/askpass-main.ts'], outfile: 'dist/askpass-main.js' },
    ...web,
  );
}
if (args.has('--harness')) builds.push({ ...node, entryPoints: ['dev/harness.ts'], outfile: 'dist/harness.js' }, ...web);
if (args.has('--test') || args.has('--all')) {
  const tests = readdirSync('test').filter(f => f.endsWith('.test.ts')).map(f => 'test/' + f);
  builds.push({ ...node, entryPoints: tests, outdir: 'dist/test', sourcemap: 'inline' });
}

if (watch) {
  for (const b of builds) (await esbuild.context(b)).watch();
} else {
  await Promise.all(builds.map(b => esbuild.build(b)));
}
