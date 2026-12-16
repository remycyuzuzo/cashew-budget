import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import SwaggerParser from '@apidevtools/swagger-parser';
import Ajv from 'ajv/dist/2020';
import formats from 'ajv-formats';
import { parse } from 'yaml';

const specPath = resolve('../contracts/openapi.yaml');
const spec = parse(readFileSync(specPath, 'utf8'));
const samples = JSON.parse(readFileSync('../contracts/examples/payment.json', 'utf8'));
const automation = JSON.parse(readFileSync('../contracts/examples/automation.json', 'utf8'));
const ajv = new Ajv({ strict: false, allErrors: true });
formats(ajv);
const compiled = Object.fromEntries(Object.keys(spec.components.schemas).map(name =>
  [name, ajv.compile({ components: spec.components, $ref: '#/components/schemas/' + name })]));

test('OpenAPI document and internal references are valid', async () => {
  await SwaggerParser.validate(specPath);
  assert.deepEqual(spec.paths['/api/v1/sms'].post.security, [{ phone: [] }]);
  assert.deepEqual(spec.security, [{ browser: [] }]);
});

test('fictional request, receipt, error and account-scoped sync examples', () => {
  for (const [key, schema] of Object.entries({
    login: 'Login', identity: 'Identity', submission: 'Submission', receipt: 'Receipt',
    replay_conflict: 'Submission', conflict: 'Failure', bootstrap: 'Bootstrap', changes: 'Changes',
    issued_device: 'IssuedDevice', unresolved_receipt: 'UnresolvedReceipt',
  })) {
    const validate = compiled[schema];
    assert.ok(validate(samples[key]), key + ': ' + ajv.errorsText(validate.errors));
  }
  const { transaction: tx, submission, replay_conflict: retry } = samples;
  assert.equal(tx.amount, '-1000');
  assert.equal(tx.fee, '0');
  assert.equal(Date.parse(tx.occurred_at), Date.parse('2026-12-10T17:19:31+02:00'));
  assert.equal(retry.delivery_id, submission.delivery_id);
  assert.notEqual(retry.message, submission.message);
  assert.ok(spec.paths['/api/v1/sms'].post.responses['409']);
  assert.ok(compiled.Transaction({ ...tx, currency: 'USD', amount: '-0.05', fee: null }));
  const change = { op: 'upsert', entity: 'transaction', id: tx.id, version: tx.version, record: tx };
  assert.ok(compiled.Change(change));
  assert.ok(!compiled.Change({ ...change, op: 'delete' }));
  assert.ok(!compiled.Change({ ...change, entity: 'wallet' }));
});

test('reject wrong owner, direction, precision, numeric money and unknown currency', () => {
  for (const { schema, patch, reason } of samples.invalid) {
    const candidate = { ...samples[schema.toLowerCase()], ...patch };
    assert.equal(compiled[schema](candidate), false, reason);
  }
});

test('versioned templates, typed rules, simulations and review actions validate', () => {
  for (const [index, template] of automation.templates.entries()) {
    assert.ok(compiled.TemplateVersion(template),
      `template ${index}: ${ajv.errorsText(compiled.TemplateVersion.errors)}`);
  }
  for (const [index, rule] of automation.rules.entries()) {
    assert.ok(compiled.RuleDefinition(rule),
      `rule ${index}: ${ajv.errorsText(compiled.RuleDefinition.errors)}`);
  }
  for (const [index, action] of automation.review_actions.entries()) {
    assert.ok(compiled.ReviewAction(action),
      `review action ${index}: ${ajv.errorsText(compiled.ReviewAction.errors)}`);
  }
  for (const [index, simulation] of automation.simulations.entries()) {
    const { template_index, rule_indexes, ...input } = simulation.request;
    const request = {
      ...input,
      template: automation.templates[template_index],
      rules: rule_indexes.map((ruleIndex: number) => automation.rules[ruleIndex]),
    };
    assert.ok(compiled.SimulationRequest(request),
      `simulation request ${index}: ${ajv.errorsText(compiled.SimulationRequest.errors)}`);
    assert.ok(compiled.SimulationResult(simulation.result),
      `simulation result ${index}: ${ajv.errorsText(compiled.SimulationResult.errors)}`);
  }
  for (const [index, result] of automation.review_results.entries()) {
    assert.ok(compiled.SimulationResult(result),
      `review result ${index}: ${ajv.errorsText(compiled.SimulationResult.errors)}`);
    assert.equal(Object.prototype.hasOwnProperty.call(result, 'proposed_transaction'), false);
  }

  assert.equal(compiled.TemplateVersion({ ...automation.templates[0], immutable: false }), false);
  assert.equal(compiled.ReviewAction({ action: 'approve', category_id: 'books' }), false);
  assert.equal(compiled.RuleCondition({ type: 'currency', currency: 'ZZZ' }), false);
});

test('UTF-8 byte spans round-trip multibyte text and preserve exact money semantics', () => {
  const transactions = [];
  for (const simulation of automation.simulations) {
    const bytes = Buffer.from(simulation.request.message, 'utf8');
    for (const extraction of simulation.result.extractions) {
      const { start, end, unit } = extraction.span;
      assert.equal(unit, 'utf8_byte');
      assert.ok(start < end);
      assert.equal(bytes.subarray(start, end).toString('utf8'), extraction.raw,
        `${simulation.result.template_id}:${extraction.field}`);
    }
    transactions.push(simulation.result.proposed_transaction);
  }

  assert.deepEqual(transactions.map(tx => tx.income), [false, false, true]);
  assert.equal(transactions[0].currency, 'KES');
  assert.equal(transactions[0].amount, '-2500');
  assert.equal(automation.templates[0].currency_aliases.KSh, 'KES');
  assert.equal(transactions[1].amount, '-12.75');
  assert.equal(transactions[1].fee, '0.25');
  assert.equal(transactions[2].amount, '2500.75');
  assert.equal(transactions[2].fee, null);
  assert.ok(automation.simulations[2].result.warnings.includes('fee_missing'));
});

test('ties and missing required fields are explicit review outcomes', () => {
  const reasons = automation.review_results.map((result: { review_reason: string }) => result.review_reason);
  assert.deepEqual(reasons, ['template_tie', 'missing_required_field', 'rule_tie']);
  assert.deepEqual(automation.review_results[1].missing_fields, ['principal', 'currency']);
  assert.equal(automation.review_results[0].template_id, null);
});
