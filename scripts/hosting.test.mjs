import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const at = path => new URL('../' + path, import.meta.url);
const read = path => readFileSync(at(path), 'utf8');
const list = (path, pattern) => readdirSync(at(path)).filter(name => pattern.test(name)).map(name => path + name);

// Remy decides at cutover whether to remove the inherited Firebase files.
test('no automated deploy targets the original Firebase project', () => {
  const firebase = /firebase|budget-app-flutter|budget-track/i;
  for (const path of list('.github/workflows/', /\.ya?ml$/)) {
    const workflow = read(path);
    if (!firebase.test(workflow)) continue;
    const jobs = workflow.match(/^    runs-on:/gm)?.length;
    assert.equal(workflow.match(/^    if: false\r?$/gm)?.length, jobs, path + ' must keep every job disabled');
  }
  for (const path of ['scripts/check.mjs', 'backend/package.json', 'backend/vercel.json', 'cloudflare/wrangler.jsonc']) {
    assert.doesNotMatch(read(path), /firebase (deploy|hosting)|budget-app-flutter|budget-track/i, path);
  }
});

test('pull request checks are read-only and receive no secrets', () => {
  const workflow = read('.github/workflows/checks.yml');
  assert.match(workflow, /^permissions:\r?\n  contents: read\r?$/m);
  assert.doesNotMatch(workflow, /secrets\.|pull_request_target|: write|deploy/);
});

test('the preview Worker is separate and has no production backend', () => {
  const config = JSON.parse(read('cloudflare/wrangler.jsonc'));
  assert.equal(config.preview_urls, false);
  assert.ok(config.env.preview.name);
  assert.notEqual(config.env.preview.name, config.name);
  assert.ok(!config.env.preview.vars?.API_ORIGIN);
});
