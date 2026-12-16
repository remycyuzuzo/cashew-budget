import { createHash, randomUUID } from 'node:crypto';
import { and, eq, gt, gte, lte } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/client';
import { changes, operations } from '../db/schema';
import { appendChange, invalid, LedgerError, lockOwner, recordId, type Tx, type Values } from './core';
import { deleteRecord, resources, saveRecord, type Entity, type Resource } from './entities';
import { deleteTransaction, listRows, saveTransaction } from './ledger';
import { deleteRecurrence, saveRecurrence } from './recurring';
import { applyTransfer } from './transfers';

const operation = { operation_id: z.uuid() };
const version = z.string().regex(/^[1-9]\d{0,18}$/);
const record = z.record(z.string(), z.unknown());
const create = z.strictObject({ ...operation, record });
const update = z.strictObject({ ...operation, expected_version: version, record });
const remove = z.strictObject({ ...operation, expected_version: version });

const target = z.enum([...Object.keys(resources) as Resource[], 'transfers']);
const batchInput = z.strictObject({
  ...operation,
  commands: z.array(z.discriminatedUnion('method', [
    // A client-made UUID lets later commands in the batch refer to this record.
    z.strictObject({ method: z.literal('create'), resource: target, id: z.uuid().optional(), record }),
    z.strictObject({ method: z.literal('update'), resource: target, id: recordId, expected_version: version, record }),
    z.strictObject({ method: z.literal('delete'), resource: target, id: recordId, expected_version: version }),
  ])).min(1).max(100),
});

type Method = 'POST' | 'PATCH' | 'DELETE';
type Command = { entity: Entity | 'transfer'; method: Method; id?: string; expected?: string; values: Values };
const methods = { create: 'POST', update: 'PATCH', delete: 'DELETE' } as const;

export function changeDto(row: typeof changes.$inferSelect) {
  return { entity: row.entity, id: row.recordId, version: String(row.version), op: row.op,
    ...(row.op === 'upsert' ? { record: row.record } : {}) };
}

// Operation fingerprints are stored, so this shape has to stay stable.
const signature = ({ entity, method, id, expected, values }: Command) => [
  method, entity, id, expected ?? null, Object.entries(values).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0),
];

// Commits the work, its changes and the operation ID together. A retry returns
// the changes from the first run, even if those records were edited since.
export async function execute(
  db: Database, owner: string, operationId: string, request: unknown, work: (tx: Tx) => Promise<void>,
) {
  const fingerprint = createHash('sha256').update(JSON.stringify(request)).digest('hex');
  try {
    return await db.transaction(async tx => {
      const before = await lockOwner(tx, owner);
      const [seen] = await tx.select().from(operations)
        .where(and(eq(operations.userId, owner), eq(operations.id, operationId)));
      if (seen) {
        if (seen.fingerprint !== fingerprint) throw new LedgerError(409, 'operation_conflict');
        return (await tx.select().from(changes).where(and(eq(changes.userId, owner),
          gte(changes.cursor, seen.firstCursor ?? seen.cursor), lte(changes.cursor, seen.cursor)))
          .orderBy(changes.cursor)).map(changeDto);
      }
      await work(tx);
      const made = await tx.select().from(changes)
        .where(and(eq(changes.userId, owner), gt(changes.cursor, before))).orderBy(changes.cursor);
      if (!made.length) throw invalid();
      await tx.insert(operations).values({
        userId: owner, id: operationId, fingerprint, firstCursor: made[0].cursor, cursor: made.at(-1)!.cursor,
      });
      return made.map(changeDto);
    });
  } catch (error) {
    const cause = error instanceof Error ? error.cause as { code?: string } | undefined : undefined;
    if (cause?.code === '23505') throw new LedgerError(409, 'already_exists');
    throw error;
  }
}

async function apply(tx: Tx, owner: string, command: Command, fresh: string = randomUUID()) {
  const { entity, method, id, expected, values } = command;
  if (method !== 'DELETE' && !Object.keys(values).length) throw invalid();
  if (entity === 'transfer') return applyTransfer(tx, owner, id ?? fresh, method, values, expected);
  if (entity === 'transaction') {
    const [prior] = id === undefined ? [] : await listRows(tx, owner, entity, id);
    check(command, prior);
    // Changing one side alone would unbalance the pair.
    if (prior?.transfer_id) throw new LedgerError(409, 'linked_transfer');
    if (method === 'DELETE') return deleteTransaction(tx, owner, prior);
    await appendChange(tx, owner, entity, await saveTransaction(tx, owner, id ?? fresh, values, prior));
    return;
  }
  const prior = id === undefined ? undefined : (await listRows(tx, owner, entity, id))[0];
  check(command, prior);
  if (method === 'DELETE') {
    return entity === 'recurrence' ? deleteRecurrence(tx, owner, prior!) : deleteRecord(tx, owner, entity, prior!);
  }
  if (entity === 'recurrence') return saveRecurrence(tx, owner, id ?? fresh, values, prior);
  await appendChange(tx, owner, entity, await saveRecord(tx, owner, entity, id ?? fresh, values, prior));
}

function check({ id, expected }: Command, prior: { version: string } | undefined) {
  if (id === undefined) return;
  if (!prior) throw new LedgerError(404, 'not_found');
  if (prior.version !== expected) throw new LedgerError(409, 'version_conflict');
}

// Every change the command made, including the ones to related records.
export async function mutateAll(
  db: Database, owner: string, entity: Command['entity'], method: Method, id: string | undefined, input: unknown,
) {
  if ((method === 'POST') !== (id === undefined)) throw invalid();
  const parsed = (method === 'POST' ? create : method === 'PATCH' ? update : remove).parse(input);
  const command: Command = {
    entity, method, id, values: 'record' in parsed ? parsed.record : {},
    expected: 'expected_version' in parsed ? parsed.expected_version : undefined,
  };
  return execute(db, owner, parsed.operation_id, signature(command), tx => apply(tx, owner, command));
}

// Only the change to the named record. Clients receive the others by syncing.
export async function mutate(
  db: Database, owner: string, entity: Entity, method: Method, id: string | undefined, input: unknown,
) {
  const made = await mutateAll(db, owner, entity, method, id, input);
  return made.findLast(change => change.entity === entity && (id === undefined || change.id === id))!;
}

export async function mutateBatch(db: Database, owner: string, input: unknown) {
  const { operation_id, commands } = batchInput.parse(input);
  const list = commands.map(item => ({
    fresh: item.method === 'create' ? item.id : undefined,
    command: {
      entity: item.resource === 'transfers' ? 'transfer' : resources[item.resource], method: methods[item.method],
      id: item.method === 'create' ? undefined : item.id, values: item.method === 'delete' ? {} : item.record,
      expected: item.method === 'create' ? undefined : item.expected_version,
    } satisfies Command,
  }));
  return execute(db, owner, operation_id, list.map(({ fresh, command }) => [fresh ?? null, signature(command)]), async tx => {
    for (const { fresh, command } of list) await apply(tx, owner, command, fresh);
  });
}
