import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { candidates } from './writes.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
test('all schema 46 tables have a named regression scenario and owner', () => {
  const { entities } = JSON.parse(read('../budget/drift_schemas/drift_schema_v46.json'));
  const matrix = read('./local-regression.md');
  const tables = entities.filter(e => e.type === 'table').map(e => e.data.name);
  assert.equal(tables.length, 10);
  assert.deepEqual([...matrix.matchAll(/^\| L\d\d \| (\w+) \| \w+ \|/gm)].map(m => m[1]).sort(), tables.sort());
});

test('inventory covers critical write and startup cleanup methods', () => {
  const rows = candidates();
  for (const name of ['createOrUpdateTransaction', 'deleteWanderingTransactions', 'createOrUpdateWallet',
    'updateCloselyRelatedBalanceTransfer', 'createBatchTransactionsOnly', 'deleteEverything']) {
    assert.ok(rows.some(row => row.method === name), name);
  }
});

test('local baseline excludes unpaid expenses and nets the paired transfer', () => {
  const { wallets, rows } = JSON.parse(read('./ledger.json'));
  for (const { id, expected } of wallets) {
    const paid = rows.filter(r => r.wallet === id && r.paid);
    assert.equal(paid.reduce((sum, row) => sum + row.minor, 0), expected);
  }
  const transfer = rows.filter(row => row.pair === 'transfer1');
  assert.equal(transfer.length, 2);
  assert.equal(transfer[0].minor, -transfer[1].minor);
});
