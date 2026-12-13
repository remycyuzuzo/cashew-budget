import { manageAccount } from '../src/auth/manage';
import { database } from '../src/db/client';

async function main() {
  const [action, email] = process.argv.slice(2);
  if (!['create', 'reset'].includes(action) || !email || !process.env.CASHEW_ACCOUNT_PASSWORD) {
    throw new Error('Missing arguments');
  }
  const db = database();
  try {
    await manageAccount(db, action === 'create' ? 'create' : 'reset', email, process.env.CASHEW_ACCOUNT_PASSWORD);
    console.log(action === 'create' ? 'Private account created.' : 'Password reset. All sessions revoked.');
  } finally {
    await db.$client.end();
  }
}

main().catch(() => {
  console.error('Account operation failed. Check configuration, action (create or reset), email and CASHEW_ACCOUNT_PASSWORD (12-128 characters).');
  process.exitCode = 1;
});
