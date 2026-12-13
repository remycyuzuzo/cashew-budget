// Run with node --test scripts/progress.test.mjs. The real diary is never written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const sample = [
  '| SPEC-01 | Assignment summary | intentionally repeated | here |',
  '## Task register',
  '| ID | Owner | Needs | Deliverable | Completion check |',
  '|---|---|---|---|---|',
  '| SPEC-01 | Lead | - | Draft contract | Validate |',
  '| API-01 | Backend | - | Build | Test |',
  '| DB-01 | Data | SPEC-01, API-01 | Migrate | Verify |',
  '| AUTH-01 | Auth | DB-01 | Log in | Sign out |',
  '## Task handoffs',
].join('\r\n');

function fixture(t, plan = sample) {
  const root = mkdtempSync(join(tmpdir(), 'cashew-tracker-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const docs = join(root, 'docs');
  mkdirSync(docs);
  mkdirSync(join(root, 'scripts'));
  const cli = join(root, 'scripts', 'progress.mjs');
  copyFileSync(new URL('./progress.mjs', import.meta.url), cli);
  writeFileSync(join(docs, 'development-plan.md'), plan);
  function run(expected, ...args) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: root });
    assert.equal(result.status, expected, result.error?.message || result.stderr || result.stdout);
    return expected ? result.stderr : result.stdout;
  }
  return { docs, pass: (...args) => run(0, ...args), fail: (...args) => run(1, ...args) };
}

test('status is read-only and rejects premature or duplicate claims', t => {
  const { pass, fail, docs } = fixture(t);
  assert.match(pass(), /0\/4.*READY.*SPEC-01.*API-01.*prerequisites: 2/s);
  assert.match(pass('show', 'DB-01'), /Waiting for: SPEC-01, API-01/);
  assert.match(fail('start', 'DB-01', 'worker'), /Waiting for/);
  assert.equal(existsSync(join(docs, 'checkpoints')), false);
  pass('start', 'SPEC-01', 'one');
  pass('start', 'API-01', 'two');
  assert.match(fail('start', 'SPEC-01', 'two'), /Active owner: one/);
  assert.match(pass(), /SPEC-01 \[one\].*API-01 \[two\]/s);
});

test('a fresh process recovers active work and retains the previous owner and failure', t => {
  const { pass, fail } = fixture(t);
  pass('start', 'SPEC-01', 'one');
  pass('log', 'SPEC-01', 'active', 'Drafted', 'example.yaml', 'invalid scale', 'Fix amount');
  assert.match(pass(), /ACTIVE.*Fix amount/s);
  pass('log', 'SPEC-01', 'paused', 'Fixed', 'example.yaml', 'Not run', 'Rerun checks');
  pass('start', 'SPEC-01', 'two');
  assert.match(pass('show', 'SPEC-01'), /one.*invalid scale.*paused.*active \| two.*Rerun checks/s);
  assert.match(fail('log', 'SPEC-01', 'done', 'Edited', 'example.yaml', 'Not run', 'Next'), /evidence/);
  pass('log', 'SPEC-01', 'blocked', 'Draft', 'example.yaml', 'missing input', 'Get example');
  assert.match(pass(), /BLOCKED.*Get example/s);
  pass('log', 'SPEC-01', 'review', 'Reviewed', 'example.yaml', 'passed', 'Check output');
  assert.match(pass(), /REVIEW.*Check output/s);
});

test('gates unlock after both inputs and a reopened input blocks descendants', t => {
  const { pass } = fixture(t);
  for (const id of ['SPEC-01', 'API-01', 'DB-01']) {
    assert.match(pass('show', id), /ready/);
    pass('start', id, 'one');
    pass('log', id, 'done', 'Finished', 'file', 'test passed', 'Check board');
  }
  assert.match(pass('show', 'AUTH-01'), /ready/);
  pass('log', 'SPEC-01', 'paused', 'Reopen', 'file', 'regression', 'Fix contract');
  assert.match(pass('show', 'DB-01'), /review/);
  assert.match(pass('show', 'AUTH-01'), /Waiting for: DB-01/);
});

test('bad dependency and interrupted checkpoint writes are visible', t => {
  assert.match(fixture(t, sample.replace('| DB-01 | Log', '| BAD-01 | Log')).fail(), /Unknown prerequisite/);
  assert.match(fixture(t, sample.replace('Lead | -', 'Lead | DB-01')).fail(), /Dependency cycle/);
  const { pass, fail, docs } = fixture(t);
  pass('start', 'SPEC-01', 'one');
  writeFileSync(join(docs, 'checkpoints', 'SPEC-01.md'), '# SPEC-01\n\n## partial');
  assert.match(fail(), /Incomplete checkpoint/);
});
