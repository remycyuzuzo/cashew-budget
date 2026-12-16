import { and, asc, eq, inArray, isNotNull, lte, or, sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import { pendingJobs, smsReceipts } from '../db/schema';
import type { Claim, Processor } from './process';

export const maxAttempts = 5;
// 30 s, 1 min, 2 min, 4 min between attempts.
const backoffSeconds = (attempts: number) => 15 * 2 ** attempts;

export function createJobs(
  db: Database, processor: Processor, publish: (receiptId: string) => Promise<unknown>,
) {
  async function dispatch(receiptId: string) {
    try {
      await publish(receiptId);
      await db.update(pendingJobs).set({ state: 'published' })
        .where(and(eq(pendingJobs.receiptId, receiptId), eq(pendingJobs.state, 'pending')));
    } catch {
      console.error('SMS queue publish failed. The stored job remains pending.');
    }
  }

  // Returns false when another processor has taken over the lease.
  async function release(claim: Claim, failed: boolean) {
    return db.transaction(async tx => {
      const [job] = await tx.update(pendingJobs).set({
        state: failed ? 'failed' : 'pending', leaseId: null, leaseExpiresAt: null,
        lastError: 'processing_error',
        nextAttemptAt: sql`now() + make_interval(secs => ${backoffSeconds(claim.attempts)})`,
      }).where(and(eq(pendingJobs.userId, claim.owner), eq(pendingJobs.receiptId, claim.receiptId),
        eq(pendingJobs.leaseId, claim.leaseId))).returning({ id: pendingJobs.receiptId });
      if (!job) return false;
      await tx.update(smsReceipts).set({
        state: failed ? 'failed' : 'accepted', errorCode: failed ? 'processing_error' : null,
      }).where(and(eq(smsReceipts.userId, claim.owner), eq(smsReceipts.id, claim.receiptId)));
      return true;
    });
  }

  // Resolves to null when there is nothing to do, so a replayed queue message
  // is harmless. Never throws the original error: it may describe the message.
  async function run(receiptId: string) {
    const claim = await processor.claim(receiptId);
    if (!claim) return null;
    // A crash can consume attempts without ever reaching release().
    let failed = claim.attempts > maxAttempts;
    if (!failed) {
      try {
        return await processor.post(claim);
      } catch {
        failed = claim.attempts >= maxAttempts;
      }
    }
    if (!await release(claim, failed)) return null;
    return failed ? 'failed' : { retryAfter: backoffSeconds(claim.attempts) };
  }

  // Handles a missed publish, a lost callback and an expired lease.
  async function recover({ owner, limit }: { owner?: string; limit: number }) {
    const due = await db.select({ id: pendingJobs.receiptId }).from(pendingJobs).where(and(
      owner === undefined ? undefined : eq(pendingJobs.userId, owner),
      or(
        and(inArray(pendingJobs.state, ['pending', 'published']), lte(pendingJobs.nextAttemptAt, sql`now()`)),
        and(eq(pendingJobs.state, 'leased'), lte(pendingJobs.leaseExpiresAt, sql`now()`)),
      ),
    )).orderBy(asc(pendingJobs.nextAttemptAt)).limit(limit);
    for (const { id } of due) await run(id);
    return due.length;
  }

  async function purgeExpired() {
    const rows = await db.update(smsReceipts).set({
      bodyCiphertext: null, bodyIv: null, bodyAuthTag: null, keyVersion: null,
      bodyExpiresAt: null, bodyPurgedAt: sql`now()`,
    }).where(and(isNotNull(smsReceipts.bodyCiphertext), lte(smsReceipts.bodyExpiresAt, sql`now()`)))
      .returning({ id: smsReceipts.id });
    return rows.length;
  }

  // Unresolved messages for the signed-in owner. Never includes the body.
  async function unresolved(owner: string, id?: string) {
    const rows = await db.select({ receipt: smsReceipts, job: pendingJobs }).from(smsReceipts)
      .innerJoin(pendingJobs, and(eq(pendingJobs.userId, smsReceipts.userId), eq(pendingJobs.receiptId, smsReceipts.id)))
      .where(and(eq(smsReceipts.userId, owner), id === undefined ? undefined : eq(smsReceipts.id, id),
        inArray(smsReceipts.state, ['accepted', 'processing', 'needs_review', 'failed'])))
      .orderBy(asc(smsReceipts.receivedAt), asc(smsReceipts.id)).limit(200);
    return rows.map(({ receipt, job }) => ({
      id: receipt.id, device_id: receipt.deviceId, state: receipt.state, reason: receipt.errorCode,
      received_at: receipt.receivedAt.toISOString(), attempts: job.attempts,
    }));
  }

  return { dispatch, run, recover, purgeExpired, unresolved };
}
export type Jobs = ReturnType<typeof createJobs>;
