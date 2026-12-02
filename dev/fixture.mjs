// Creates a demo workspace for the dev harness and for manual testing:
//   <dir>/shop            root repository
//   <dir>/shop/repos/api  nested repository
//   <dir>/shop/repos/web  nested repository
//   <dir>/remotes/*.git   bare "servers"
// Usage: node dev/fixture.mjs <dir> [--conflict] [--big N]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] ?? 'demo');
const conflict = process.argv.includes('--conflict');
const bigIdx = process.argv.indexOf('--big');
const big = bigIdx > 0 ? +process.argv[bigIdx + 1] : 0;

if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
mkdirSync(path.join(dir, 'remotes'), { recursive: true });
const cfg = path.join(dir, 'gitconfig');
writeFileSync(cfg, '[user]\n\tname = Alex Demo\n\temail = alex@example.com\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n[protocol "file"]\n\tallow = always\n');

const authors = [
  ['Alex Demo', 'alex@example.com'],
  ['Maria Petrova', 'maria@example.com'],
  ['John Smith', 'john@example.com'],
  ['Li Wei', 'li@example.com'],
];
let clock = Math.floor(Date.now() / 1000) - 40 * 86400;
let n = 0;

function git(cwd, ...args) {
  clock += 3600 * (2 + (n % 7));
  const a = authors[n % authors.length];
  const date = `${Math.min(clock, Math.floor(Date.now() / 1000) - 60)} +0000`;
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, GIT_AUTHOR_NAME: a[0], GIT_AUTHOR_EMAIL: a[1], GIT_COMMITTER_NAME: a[0], GIT_COMMITTER_EMAIL: a[1] },
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}
function write(cwd, file, content) {
  const p = path.join(cwd, file);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, content);
}
function commit(cwd, file, content, message) {
  n++;
  write(cwd, file, content);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', message);
}
function repo(name, where) {
  const bare = path.join(dir, 'remotes', name + '.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', bare);
  mkdirSync(where, { recursive: true });
  git(where, 'init', '-q', '-b', 'main');
  git(where, 'remote', 'add', 'origin', bare);
  return where;
}

// ---------------- shop (root)
const shop = repo('shop', path.join(dir, 'shop'));
commit(shop, 'README.md', '# Shop\n\nDemo project.\n', 'Initial commit');
commit(shop, 'src/cart.ts', 'export const cart = [];\n', 'Add cart module');
commit(shop, 'src/price.ts', 'export function price(x: number) {\n  return x;\n}\n', 'Add price calculation');
git(shop, 'tag', 'v1.0');
git(shop, 'checkout', '-q', '-b', 'feature/checkout');
commit(shop, 'src/checkout.ts', 'export function checkout() {}\n', 'Checkout: page skeleton');
commit(shop, 'src/checkout.ts', 'export function checkout() {\n  return "ok";\n}\n', 'Checkout: payment step');
git(shop, 'checkout', '-q', 'main');
commit(shop, 'src/cart.ts', 'export const cart: string[] = [];\nexport function add(x: string) {\n  cart.push(x);\n}\n', 'Cart: add items');
n++;
git(shop, 'merge', '-q', '--no-ff', 'feature/checkout', '-m', "Merge branch 'feature/checkout'");
commit(shop, 'src/price.ts', 'export function price(x: number, tax = 0.2) {\n  return x * (1 + tax);\n}\n', 'Price: include tax');
git(shop, 'tag', '-a', 'v1.1', '-m', 'Release 1.1');
commit(shop, 'docs/guide.md', '# Guide\n', 'Docs: start the user guide');
git(shop, 'push', '-q', '-u', 'origin', 'main', 'feature/checkout', '--tags');
git(shop, 'checkout', '-q', '-b', 'feature/search');
commit(shop, 'src/search.ts', 'export function search(q: string) {\n  return [];\n}\n', 'Search: basic API');
commit(shop, 'src/search.ts', 'export function search(q: string) {\n  return [q];\n}\n', 'Search: return matches');
git(shop, 'push', '-q', '-u', 'origin', 'feature/search');
commit(shop, 'src/search.ts', 'export function search(q: string) {\n  return [q.trim()];\n}\n', 'Search: trim the query');
git(shop, 'checkout', '-q', 'main');
// A colleague pushes to the server (we will be 1 behind).
const other = path.join(dir, 'other-shop');
git(dir, 'clone', '-q', path.join(dir, 'remotes', 'shop.git'), other);
commit(other, 'src/cart.ts', 'export const cart: string[] = [];\nexport function add(x: string) {\n  cart.push(x);\n}\nexport function clear() {\n  cart.length = 0;\n}\n', 'Cart: clear all items');
git(other, 'push', '-q');
rmSync(other, { recursive: true, force: true });
// Two local commits not pushed yet.
commit(shop, 'src/price.ts', 'export function price(x: number, tax = 0.2) {\n  return Math.round(x * (1 + tax) * 100) / 100;\n}\n', 'Price: round to cents');
commit(shop, 'docs/guide.md', '# Guide\n\n## Prices\nPrices include tax.\n', 'Docs: describe prices');
git(shop, 'fetch', '-q');
// A stash and uncommitted work.
write(shop, 'src/cart.ts', 'export const cart: string[] = [];\n// experiment\n');
git(shop, 'stash', 'push', '-q', '-m', 'Experiment with cart');
write(shop, 'README.md', '# Shop\n\nDemo project for MegaGit.\n\nRun `npm start`.\n');
write(shop, 'src/checkout.ts', 'export function checkout() {\n  return "paid";\n}\n');
write(shop, 'src/discount.ts', 'export const discount = 0.1;\n');
write(shop, 'notes.txt', 'todo: ask about delivery\n');
git(shop, 'add', 'src/checkout.ts');

// ---------------- repos/api
const api = repo('api', path.join(shop, 'repos', 'api'));
commit(api, 'server.js', 'console.log("api");\n', 'Initial commit');
commit(api, 'routes/cart.js', 'module.exports = {};\n', 'Routes: cart');
commit(api, 'routes/orders.js', 'module.exports = {};\n', 'Routes: orders');
git(api, 'push', '-q', '-u', 'origin', 'main');
git(api, 'checkout', '-q', '-b', 'feature/search');
commit(api, 'routes/search.js', 'module.exports = { q: 1 };\n', 'Routes: search endpoint');
git(api, 'checkout', '-q', 'main');
commit(api, 'server.js', 'console.log("api v2");\n', 'Server: bump version');
write(api, 'routes/cart.js', 'module.exports = { limit: 10 };\n');

// ---------------- repos/web
const web = repo('web', path.join(shop, 'repos', 'web'));
commit(web, 'index.html', '<h1>Shop</h1>\n', 'Initial commit');
commit(web, 'style.css', 'h1 { color: black; }\n', 'Add styles');
git(web, 'push', '-q', '-u', 'origin', 'main');
git(web, 'checkout', '-q', '-b', 'feature/search');
commit(web, 'search.html', '<input>\n', 'Search page');
git(web, 'checkout', '-q', '-b', 'redesign', 'main');
commit(web, 'style.css', 'h1 { color: navy; }\n', 'Redesign: navy headings');
git(web, 'checkout', '-q', 'main');
commit(web, 'style.css', 'h1 { color: darkgreen; }\n', 'Headings: dark green');
if (conflict) {
  try {
    git(web, 'merge', 'redesign');
  } catch {
    /* expected: conflict */
  }
}

// ---------------- optional big history for performance checks
if (big) {
  const bigRepo = path.join(dir, 'big');
  mkdirSync(bigRepo);
  git(bigRepo, 'init', '-q', '-b', 'main');
  let s = '';
  let t = Math.floor(Date.now() / 1000) - big * 600;
  for (let i = 1; i <= big; i++) {
    t += 600;
    const br = i % 9 === 0 ? 'refs/heads/side' + (i % 5) : 'refs/heads/main';
    const body = `file ${i}\n`;
    const msg = `Commit number ${i}: change module ${i % 50}\n`;
    s += `commit ${br}\nmark :${i}\nauthor Dev ${i % 12} <dev${i % 12}@example.com> ${t} +0000\ncommitter Dev <dev@example.com> ${t} +0000\ndata ${Buffer.byteLength(msg)}\n${msg}`;
    if (i > 1 && i % 9 === 0 && i > 9) s += `from :${i - 1}\n`;
    if (i % 45 === 0) s += `merge :${i - 9}\n`;
    s += `M 100644 inline mod${i % 50}/f${i % 400}.txt\ndata ${Buffer.byteLength(body)}\n${body}\n`;
  }
  execFileSync('git', ['fast-import', '--quiet'], { cwd: bigRepo, input: s, env: { ...process.env, GIT_CONFIG_GLOBAL: cfg } });
  git(bigRepo, 'reset', '-q', '--hard', 'main');
}
console.log(dir);
