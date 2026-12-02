// Publishes the freshly packaged .vsix to Open VSX (the registry Cursor installs from).
// Usage: set OVSX_PAT to your Open VSX access token, then `npm run publish:ovsx`.
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const vsix = `${pkg.name}-${pkg.version}.vsix`;

if (!process.env.OVSX_PAT) {
  console.error('OVSX_PAT is not set. Create a token at https://open-vsx.org/user-settings/tokens');
  console.error('PowerShell:  $env:OVSX_PAT = "<token>"');
  process.exit(1);
}
if (!existsSync(join(root, vsix))) {
  console.error(`${vsix} not found. Run "npm run package" first.`);
  process.exit(1);
}

console.log(`Publishing ${vsix} to Open VSX (namespace "${pkg.publisher}")...`);
// Run the ovsx CLI through node directly: no shell, so paths with spaces ("AI Stuff") stay intact.
const ovsx = join(root, 'node_modules', 'ovsx', 'bin', 'ovsx');
const r = spawnSync(process.execPath, [ovsx, 'publish', vsix], { cwd: root, stdio: 'inherit' });
process.exit(r.status ?? 1);
