import { randomUUID } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/client';
import { account, session, user } from '../db/schema';

export const emailAddress = z.string().trim().toLowerCase().pipe(z.email().max(254));

// Admin CLI only. No public registration or password reset token endpoint.
export async function manageAccount(db: Database, action: 'create' | 'reset', address: string, secret: string) {
  const email = emailAddress.parse(address);
  const password = await hashPassword(z.string().min(12).max(128).parse(secret));
  return db.transaction(async tx => {
    if (action === 'create') {
      const id = randomUUID();
      await tx.insert(user).values({ id, name: 'Cashew', email });
      await tx.insert(account).values({ id: randomUUID(), userId: id, accountId: id,
        providerId: 'credential', password });
      return id;
    }
    const [owner] = await tx.select({ id: user.id }).from(user).where(eq(user.email, email)).for('update');
    if (!owner) throw new Error('Missing account');
    const updated = await tx.update(account).set({ password })
      .where(and(eq(account.userId, owner.id), eq(account.providerId, 'credential'))).returning({ id: account.id });
    if (updated.length !== 1) throw new Error('Missing credential');
    await tx.delete(session).where(eq(session.userId, owner.id));
    return owner.id;
  });
}
