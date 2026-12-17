import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/client';
import { smsDevices, smsReceipts, wallets } from '../db/schema';

const tokenPattern = /^csh_sms_[A-Za-z0-9_-]{43}$/;
export const deviceId = z.uuid();
export const issueDeviceInput = z.strictObject({
  name: z.string().trim().min(1).max(120),
  source: z.string().trim().min(1).max(80),
  wallet_id: z.string().min(1).max(128),
  expires_in_days: z.number().int().min(1).max(365).default(90),
});

export class DeviceError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

type DeviceRow = typeof smsDevices.$inferSelect;
type LastReceipt = { state: string; received_at: string };
function dto(row: DeviceRow, now: Date, lastReceipt: LastReceipt | null = null) {
  return {
    id: row.id,
    name: row.name,
    scope: row.scope,
    source: row.allowedSource,
    wallet_id: row.walletId,
    expires_at: row.expiresAt.toISOString(),
    revoked_at: row.revokedAt?.toISOString() ?? null,
    last_used_at: row.lastUsedAt?.toISOString() ?? null,
    pending_count: row.pendingCount,
    status: row.revokedAt ? 'revoked' : row.expiresAt <= now ? 'expired' : 'active',
    last_receipt: lastReceipt,
  };
}

export function createDeviceService(
  db: Database,
  secret: string,
  clock: () => Date = () => new Date(),
) {
  const digest = (token: string) => createHmac('sha256', secret)
    .update('sms-device:' + token).digest('base64url');

  async function issue(owner: string, input: unknown) {
    const value = issueDeviceInput.parse(input);
    const [wallet] = await db.select({ id: wallets.id }).from(wallets).where(and(
      eq(wallets.userId, owner), eq(wallets.id, value.wallet_id), isNull(wallets.deletedAt),
    )).limit(1);
    if (!wallet) throw new DeviceError(422, 'invalid_input');
    const now = clock();
    const token = 'csh_sms_' + randomBytes(32).toString('base64url');
    const [row] = await db.insert(smsDevices).values({
      userId: owner,
      id: randomUUID(),
      name: value.name,
      tokenHash: digest(token),
      allowedSource: value.source,
      walletId: value.wallet_id,
      expiresAt: new Date(now.getTime() + value.expires_in_days * 86_400_000),
    }).returning();
    return { device: dto(row, now), token };
  }

  async function list(owner: string) {
    const now = clock();
    const latest = await db.selectDistinctOn([smsReceipts.deviceId], {
      deviceId: smsReceipts.deviceId, state: smsReceipts.state, createdAt: smsReceipts.createdAt,
    }).from(smsReceipts).where(eq(smsReceipts.userId, owner))
      .orderBy(smsReceipts.deviceId, desc(smsReceipts.createdAt));
    const receipts = new Map(latest.map(row =>
      [row.deviceId, { state: row.state, received_at: row.createdAt.toISOString() }]));
    return (await db.select().from(smsDevices)
      .where(eq(smsDevices.userId, owner))
      .orderBy(asc(smsDevices.createdAt), asc(smsDevices.id)))
      .map(row => dto(row, now, receipts.get(row.id)));
  }

  async function revoke(owner: string, id: string) {
    const now = clock();
    const [row] = await db.update(smsDevices).set({
      revokedAt: sql`coalesce(${smsDevices.revokedAt}, ${now})`,
    }).where(and(eq(smsDevices.userId, owner), eq(smsDevices.id, deviceId.parse(id))))
      .returning();
    if (!row) throw new DeviceError(404, 'not_found');
    return dto(row, now);
  }

  // Phone intake calls this instead of browser identity. A cookie alone can
  // never authorize submission, and the caller must name the required scope.
  async function authorize(headers: Headers, requiredScope = 'sms:submit') {
    const authorization = headers.get('authorization');
    if (!authorization?.startsWith('Bearer ')) return null;
    const token = authorization.slice(7);
    if (!tokenPattern.test(token)) return null;
    const now = clock();
    const [row] = await db.update(smsDevices).set({ lastUsedAt: now }).where(and(
      eq(smsDevices.tokenHash, digest(token)),
      eq(smsDevices.scope, requiredScope),
      isNull(smsDevices.revokedAt),
      gt(smsDevices.expiresAt, now),
    )).returning({
      owner: smsDevices.userId,
      device_id: smsDevices.id,
      source: smsDevices.allowedSource,
      wallet_id: smsDevices.walletId,
      scope: smsDevices.scope,
    });
    return row ?? null;
  }

  return { issue, list, revoke, authorize };
}

export type DeviceService = ReturnType<typeof createDeviceService>;
