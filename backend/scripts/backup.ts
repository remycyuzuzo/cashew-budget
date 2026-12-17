import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BackupError, backupName, createBackup, createKeys, expired, privateKey, publicKey, readHeader,
  restoreBackup, verifyBackup, type Manifest,
} from './backup-core';

function env(name: string) {
  const value = process.env[name];
  if (!value) throw new BackupError('Set ' + name);
  return value;
}

// Never prints amounts, names or identifiers.
function summary({ tables, balances, jobs, receipts }: Manifest) {
  const rows = Object.values(tables).reduce((sum, table) => sum + Number(table.rows), 0);
  const states = jobs.map(({ state, jobs: count }) => `${count} ${state}`).join(', ') || 'none';
  const messages = receipts.reduce((sum, row) => sum + Number(row.receipts), 0);
  return `${Object.keys(tables).length} tables, ${rows} rows, ${balances.length} wallet totals, ` +
    `${messages} receipts. Jobs: ${states}.`;
}

async function main() {
  const [action, path, flag] = process.argv.slice(2);
  if (!path) throw new BackupError('Usage: backup.ts <keys|create|verify|restore|prune> <folder or file>');
  const opener = () => privateKey(readFileSync(env('CASHEW_BACKUP_PRIVATE_KEY'), 'utf8'), env('CASHEW_BACKUP_PASSPHRASE'));
  if (action === 'keys') {
    const keys = createKeys(env('CASHEW_BACKUP_PASSPHRASE'));
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'backup-private.pem'), keys.privateKey, { flag: 'wx', mode: 0o600 });
    writeFileSync(join(path, 'backup-public.pem'), keys.publicKey, { flag: 'wx' });
    console.log('Created backup-public.pem and backup-private.pem. Move the private key off this machine.');
  } else if (action === 'create') {
    const key = publicKey(readFileSync(env('CASHEW_BACKUP_PUBLIC_KEY'), 'utf8'));
    const source = process.env.MIGRATION_DATABASE_URL || env('DATABASE_URL');
    mkdirSync(path, { recursive: true });
    const file = join(path, backupName(new Date()));
    const manifest = await createBackup(source, key, file);
    console.log(`Wrote ${file} for key ${(await readHeader(file)).header.key_id}. ${summary(manifest)}`);
  } else if (action === 'verify') {
    console.log('Intact. ' + summary(await verifyBackup(path, opener())));
  } else if (action === 'restore') {
    console.log('Restored and reconciled. ' + summary(await restoreBackup(path, opener(), env('RESTORE_DATABASE_URL'))));
  } else if (action === 'prune') {
    const names = expired(readdirSync(path));
    if (flag === '--delete') for (const name of names) rmSync(join(path, name));
    console.log([`${flag === '--delete' ? 'Deleted' : 'Would delete'} ${names.length} expired backups.`, ...names].join('\n'));
  } else {
    throw new BackupError('Unknown action');
  }
}

main().catch(error => {
  const code = (error as NodeJS.ErrnoException).code;
  console.error('Backup command failed.', error instanceof BackupError ? error.message : code ?? 'Check the configuration');
  process.exitCode = 1;
});
