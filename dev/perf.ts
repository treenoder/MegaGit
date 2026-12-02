// Performance check of the core on a big repository.
//   node dev/fixture.mjs <dir> --big 30000 && npx esbuild dev/perf.ts --bundle --platform=node --outfile=dist/perf.js && node dist/perf.js <dir>/big
import { mkdirSync, writeFileSync } from 'fs';
import * as path from 'path';
import { App } from '../src/core/app';
import { Git } from '../src/core/git/exec';
import { layoutGraph } from '../src/core/graph';
import { Host } from '../src/core/host';
import { LogBackend } from '../src/core/views/log';

const dir = path.resolve(process.argv[2]);
const dirty = +(process.argv[3] ?? 0);

async function time<T>(label: string, fn: () => Promise<T> | T): Promise<T> {
  const t0 = performance.now();
  const r = await fn();
  console.log(`${label.padEnd(44)} ${(performance.now() - t0).toFixed(0).padStart(6)} ms`);
  return r;
}

void (async () => {
  if (dirty) {
    for (let i = 0; i < dirty; i++) {
      const f = path.join(dir, `gen${i % 40}`, `file${i}.txt`);
      mkdirSync(path.dirname(f), { recursive: true });
      writeFileSync(f, 'x' + i);
    }
  }
  const settings: Record<string, unknown> = { untrackedFiles: 'all', logOrder: 'date', guidance: 'full' };
  const host = { setting: (k: string) => settings[k], getState: (_k: string, d: unknown) => d, setState: () => undefined, notify: () => undefined } as unknown as Host;
  const app = new App(new Git('git'), host);
  await time('discover + first status/refs', () => app.repos.discover([dir], 3));
  const repo = app.repos.repos[0];
  console.log(`  files in status: ${repo.status?.files.length}${repo.status?.truncated ? ' (truncated)' : ''}, refs: ${repo.refs.length}`);
  await time('status again', () => app.repos.refreshNow(repo, false));
  await time('refs + status again', () => app.repos.refreshNow(repo, true));
  const log = new LogBackend(app, () => undefined);
  const first = (await time('log: first page', () => log.handle('load', { reset: true, filter: {} }))) as { rows: unknown[][]; done: boolean };
  console.log(`  rows: ${first.rows.length}, done: ${first.done}`);
  let total = first.rows.length;
  const all = [...first.rows];
  const next = (await time('log: next page', () => log.handle('load', {}))) as { rows: unknown[][]; done: boolean };
  total += next.rows.length;
  all.push(...next.rows);
  let done = next.done;
  await time('log: all remaining pages', async () => {
    while (!done) {
      const p = (await log.handle('load', { count: 4000 })) as { rows: unknown[][]; done: boolean };
      all.push(...p.rows);
      total += p.rows.length;
      done = p.done;
    }
  });
  console.log(`  total commits: ${total}`);
  await time('graph layout of all commits', () => layoutGraph(all.map(r => ({ hash: r[0] as string, parents: (r[1] as string).split(" ").filter(Boolean) }))));
  await time('log: search text "module 7"', () => log.handle('load', { reset: true, filter: { text: 'module 7' } }));
  await time('commit details', () => log.handle('details', { repo: 0, hash: all[10][0] }));
  const mem = process.memoryUsage();
  console.log(`heap used: ${(mem.heapUsed / 1e6).toFixed(0)} MB, rss: ${(mem.rss / 1e6).toFixed(0)} MB`);
})();
