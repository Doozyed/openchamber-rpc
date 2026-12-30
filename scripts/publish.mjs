// Publishes openchamber-rpc with an npm token supplied via NODE_AUTH_TOKEN.
// The token is handed to npm through a throwaway .npmrc in the temp dir (which
// references the env var, never the literal value) and removed afterwards.
//   NODE_AUTH_TOKEN=npm_xxx node scripts/publish.mjs
// Extra args (e.g. --dry-run, --tag next) are passed through to `npm publish`.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.NODE_AUTH_TOKEN) {
  console.error('NODE_AUTH_TOKEN is required');
  process.exit(2);
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-rpc-publish-'));
const rc = path.join(dir, '.npmrc');
fs.writeFileSync(rc, 'registry=https://registry.npmjs.org/\n//registry.npmjs.org/:_authToken=${NODE_AUTH_TOKEN}\n');
const res = spawnSync('npm', ['publish', '--access', 'public', '--userconfig', rc, ...process.argv.slice(2)], {
  cwd: root, stdio: 'inherit', shell: process.platform === 'win32', timeout: 120000,
  env: { ...process.env, npm_config_userconfig: rc },
});
try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
process.exit(res.status ?? 1);
