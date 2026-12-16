// Run the release checks locally and in CI: node scripts/check.mjs [repo] [backend] [web]
// Nothing here deploys. Install backend packages first with `npm ci`.
import { execSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const backend = join(root, 'backend');
const budget = join(root, 'budget');
// Workers Free limits for static assets.
const maxFiles = 20_000;
const maxBytes = 25 * 1024 * 1024;

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/DATABASE|SECRET|TOKEN|CREDENTIAL|FIREBASE|CLOUDFLARE|^(CF|VERCEL|SMS|BETTER_AUTH|PG)_?/i.test(name)));
// Defined values win over backend/.env.local, so a developer's own settings never reach a check.
for (const [, name] of readFileSync(join(backend, '.env.example'), 'utf8').matchAll(/^(\w+)=/gm)) env[name] = '';

function run(command, cwd, extra = {}) {
  console.log('\n> ' + command);
  const { status } = spawnSync(command, { cwd, env: { ...env, ...extra }, shell: true, stdio: 'inherit' });
  if (status !== 0) throw new Error('Failed: ' + command);
}

const freePort = () => new Promise((done, fail) => {
  const server = createServer().once('error', fail).listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});

async function withDatabase(work) {
  // CI supplies an empty service container. The same limits apply as in the tests.
  if (process.env.TEST_DATABASE_URL) {
    const url = new URL(process.env.TEST_DATABASE_URL);
    if (!['127.0.0.1', 'localhost'].includes(url.hostname) || url.pathname !== '/cashew_test' || url.search) {
      throw new Error('TEST_DATABASE_URL must be a disposable loopback database named cashew_test');
    }
    return work(url.href);
  }
  const dir = mkdtempSync(join(tmpdir(), 'cashew-check-'));
  const data = join(dir, 'data');
  const port = await freePort();
  const pg = command => execSync(command, { env, stdio: ['ignore', 'ignore', 'inherit'] });
  try {
    pg(`initdb -D "${data}" -U cashew_test -A trust -E UTF8 --locale=C`);
    pg(`pg_ctl -D "${data}" -o "-h 127.0.0.1 -p ${port}" -l "${join(dir, 'log')}" -w start`);
    pg(`createdb -h 127.0.0.1 -p ${port} -U cashew_test cashew_test`);
    return await work(`postgresql://cashew_test@127.0.0.1:${port}/cashew_test`);
  } finally {
    try { pg(`pg_ctl -D "${data}" -m immediate -w stop`); } catch { /* It never started. */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

const checks = {
  repo() {
    run('node --test scripts/progress.test.mjs scripts/hosting.test.mjs qa/inventory.test.mjs cloudflare/worker.test.mjs', root);
  },
  async backend() {
    run('npm run lint', backend);
    run('npm run typecheck', backend);
    run('npm run db:check', backend);
    await withDatabase(url => {
      const database = { DATABASE_URL: url, MIGRATION_DATABASE_URL: url };
      run('npm run db:migrate', backend, database);
      run('npm run db:migrate', backend, database);
      run('npm test', backend, { TEST_DATABASE_URL: url });
    });
    run('npm run build', backend);
  },
  web() {
    run('flutter pub get --enforce-lockfile', budget);
    run('flutter test', budget);
    run('flutter build web --release --no-tree-shake-icons --no-wasm-dry-run', budget);
    checkAssets(join(budget, 'build', 'web'));
  },
};

function checkAssets(dir) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(file => file.isFile())
    .map(file => resolve(file.parentPath, file.name));
  for (const name of ['index.html', 'main.dart.js']) statSync(join(dir, name));
  const large = files.filter(file => statSync(file).size > maxBytes);
  if (files.length > maxFiles) throw new Error(`${files.length} assets exceed the limit of ${maxFiles}`);
  if (large.length) throw new Error('Assets over 25 MiB: ' + large.join(', '));
  console.log(`\n${files.length} assets, all within the Cloudflare limits`);
}

const names = process.argv.slice(2);
const unknown = names.filter(name => !Object.hasOwn(checks, name));
try {
  if (unknown.length) throw new Error('Unknown check: ' + unknown.join(', '));
  for (const name of names.length ? names : Object.keys(checks)) await checks[name]();
  console.log('\nChecks passed.');
} catch (error) {
  console.error('\n' + error.message);
  process.exitCode = 1;
}
