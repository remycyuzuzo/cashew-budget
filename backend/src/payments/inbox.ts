import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { SmsKeys } from '../config';
import type { Database } from '../db/client';
import { loginAttempts, pendingJobs, smsDevices, smsReceipts } from '../db/schema';

export const submission = z.strictObject({
  delivery_id: z.uuid(),
  sender: z.string().min(1).max(80),
  received_at: z.iso.datetime({ offset: true }).refine(v => Number.isFinite(Date.parse(v))),
  message: z.string().min(1).max(2048),
  // Messages still waiting on the phone after this one. Not part of the replay
  // fingerprint, because it changes between attempts.
  pending_count: z.number().int().min(0).max(1_000_000).optional(),
});

export class IntakeError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

const keyVersion = 1;
const retentionMs = 7 * 86_400_000;
const deviceLimit = 60;

// A one-time code next to its label. A "never share your PIN" footer on a real
// payment confirmation does not match, and neither does an amount of money.
const label = String.raw`\b(?:otp|pin|passcode|password|verification code|security code|one[- ]time code)\b`;
const code = String.raw`\b\d{4,8}\b(?!\s*(?:rwf|usd|kes|ksh)\b)`;
const secretCode = new RegExp(`${label}[^.]{0,30}?${code}|${code}[^.]{0,30}?${label}`, 'i');

export type SealedBody = {
  bodyCiphertext: string | null; bodyIv: string | null; bodyAuthTag: string | null;
};

export function createInboxCipher(keys: SmsKeys) {
  const key = Buffer.from(keys.SMS_ENCRYPTION_KEY, 'hex');
  // Binding the row identity stops a ciphertext being moved to another receipt.
  const context = (owner: string, receiptId: string) => Buffer.from(JSON.stringify([owner, receiptId]));
  return {
    seal(owner: string, receiptId: string, message: string) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(context(owner, receiptId));
      const body = Buffer.concat([cipher.update(message, 'utf8'), cipher.final()]);
      return {
        bodyCiphertext: body.toString('base64'), bodyIv: iv.toString('base64'),
        bodyAuthTag: cipher.getAuthTag().toString('base64'), keyVersion,
      };
    },
    open(owner: string, receiptId: string, row: SealedBody) {
      if (!row.bodyCiphertext || !row.bodyIv || !row.bodyAuthTag) return null;
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(row.bodyIv, 'base64'))
        .setAAD(context(owner, receiptId)).setAuthTag(Buffer.from(row.bodyAuthTag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(row.bodyCiphertext, 'base64')), decipher.final()])
        .toString('utf8');
    },
    fingerprint: (...parts: string[]) =>
      createHmac('sha256', keys.SMS_FINGERPRINT_KEY).update(JSON.stringify(parts)).digest('base64url'),
  };
}
export type InboxCipher = ReturnType<typeof createInboxCipher>;

type Device = { owner: string; device_id: string; source: string };

export function createInbox(db: Database, cipher: InboxCipher) {
  // Shares the expiring counter table used for logins, under a separate prefix.
  async function allow(deviceId: string) {
    const key = 'sms:' + deviceId;
    await db.delete(loginAttempts).where(and(
      eq(loginAttempts.key, key), lt(loginAttempts.expiresAt, sql`now()`)));
    const [row] = await db.insert(loginAttempts).values({
      key, expiresAt: sql`now() + interval '5 minutes'`, attempts: 1,
    }).onConflictDoUpdate({
      target: loginAttempts.key,
      set: { attempts: sql`${loginAttempts.attempts} + 1` },
      setWhere: sql`${loginAttempts.attempts} < ${deviceLimit}`,
    }).returning({ attempts: loginAttempts.attempts });
    return Boolean(row);
  }

  async function accept(device: Device, input: unknown) {
    if (!await allow(device.device_id)) throw new IntakeError(429, 'rate_limited');
    const value = submission.parse(input);
    if (value.sender !== device.source) throw new IntakeError(403, 'forbidden');
    if (secretCode.test(value.message)) throw new IntakeError(422, 'invalid_input');
    const receivedAt = new Date(value.received_at);
    const payloadFingerprint = cipher.fingerprint(
      'payload', value.sender, receivedAt.toISOString(), value.message);
    const id = randomUUID();
    return db.transaction(async tx => {
      if (value.pending_count !== undefined) {
        await tx.update(smsDevices).set({ pendingCount: value.pending_count })
          .where(and(eq(smsDevices.userId, device.owner), eq(smsDevices.id, device.device_id)));
      }
      const [created] = await tx.insert(smsReceipts).values({
        userId: device.owner, id, deviceId: device.device_id, deliveryId: value.delivery_id,
        payloadFingerprint, senderFingerprint: cipher.fingerprint('sender', value.sender),
        ...cipher.seal(device.owner, id, value.message),
        bodyExpiresAt: new Date(Date.now() + retentionMs), receivedAt,
      }).onConflictDoNothing({
        target: [smsReceipts.userId, smsReceipts.deviceId, smsReceipts.deliveryId],
      }).returning({ id: smsReceipts.id });
      if (created) {
        await tx.insert(pendingJobs).values({ userId: device.owner, receiptId: id });
        return { receipt_id: id };
      }
      const [original] = await tx.select({
        id: smsReceipts.id, fingerprint: smsReceipts.payloadFingerprint,
      }).from(smsReceipts).where(and(
        eq(smsReceipts.userId, device.owner), eq(smsReceipts.deviceId, device.device_id),
        eq(smsReceipts.deliveryId, value.delivery_id),
      ));
      if (original.fingerprint !== payloadFingerprint) throw new IntakeError(409, 'delivery_conflict');
      return { receipt_id: original.id };
    });
  }

  return { accept };
}
export type Inbox = ReturnType<typeof createInbox>;
