import { spawn } from 'node:child_process';
import {
  constants, createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey,
  generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes, type KeyObject,
} from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { finished, pipeline } from 'node:stream/promises';
import { isDeepStrictEqual } from 'node:util';
import { Client } from 'pg';

// Sign-in state is never copied, so a restore cannot revive an old session.
const emptied = ['sessions', 'verifications', 'login_attempts'];
const magic = 'CASHEW-BACKUP-1';
const tagBytes = 16;
const oaep = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' };

export class BackupError extends Error {}

// File layout: magic line, JSON header line, AES-256-GCM ciphertext, 16-byte tag.
// The plaintext is a 4-byte manifest length, the manifest and a pg_dump archive.
type Header = { created_at: string; key_id: string; key: string; iv: string };
export type Manifest = Awaited<ReturnType<typeof inspect>>;

export function createKeys(passphrase: string, modulusLength = 4096) {
  if (passphrase.length < 16) throw new BackupError('Use a backup passphrase of at least 16 characters');
  return generateKeyPairSync('rsa', {
    modulusLength,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase },
  });
}

const keyId = (key: KeyObject) => createHash('sha256')
  .update((key.type === 'public' ? key : createPublicKey(key as never)).export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16);

export function publicKey(pem: string) {
  if (/PRIVATE/.test(pem)) throw new BackupError('Backups take the public key only');
  return createPublicKey(pem);
}

export function privateKey(pem: string, passphrase: string) {
  try {
    return createPrivateKey({ key: pem, passphrase });
  } catch {
    throw new BackupError('The private key or its passphrase is wrong');
  }
}

// Passing the password in the environment keeps it out of the process list.
function pgEnv(connectionString: string) {
  const url = new URL(connectionString);
  if (/-pooler\./.test(url.hostname)) throw new BackupError('Use the direct database URL, not the pooled one');
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  return {
    ...process.env,
    PGHOST: url.hostname.replace(/^\[|\]$/g, ''), PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    ...(local ? {} : { PGSSLMODE: 'verify-full', PGSSLROOTCERT: process.env.PGSSLROOTCERT || 'system' }),
  };
}

function run(command: string, args: string[], connectionString: string) {
  const child = spawn(command, args, { env: pgEnv(connectionString), stdio: ['pipe', 'pipe', 'pipe'] });
  let notes = '';
  child.stderr.setEncoding('utf8').on('data', text => { notes = (notes + text).slice(-4000); });
  child.stdin.on('error', () => { /* Reported through the exit code. */ });
  const done = new Promise<void>((resolve, reject) => {
    child.once('error', () => reject(new BackupError(`Could not start ${command}. Put PostgreSQL's bin folder on PATH`)));
    child.once('close', code => {
      if (code === 0) return resolve();
      // Later lines can quote row values, so only the first line is shown.
      reject(new BackupError(`${command} failed: ${notes.split('\n')[0].trim() || 'exit code ' + code}`));
    });
  });
  done.catch(() => { /* Awaited by the caller after its stream ends. */ });
  return { child, done };
}

async function session<T>(connectionString: string, work: (client: Client) => Promise<T>) {
  const client = new Client({ connectionString, connectionTimeoutMillis: 10000 });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';

// Counts and digests every table, then adds the figures an owner would check.
export async function inspect(client: Client) {
  await client.query(`SET LOCAL TIME ZONE 'UTC'`);
  const rows = async (text: string) => (await client.query(text)).rows;
  const names = await rows(`SELECT schemaname AS schema, tablename AS name FROM pg_tables
    WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2`);
  const tables: Record<string, { rows: string; digest: string }> = {};
  for (const { schema, name } of names) {
    const where = schema === 'public' && emptied.includes(name) ? 'WHERE false' : '';
    [tables[`${schema}.${name}`]] = await rows(`SELECT count(*) AS rows,
      md5(coalesce(string_agg(h, '' ORDER BY h), '')) AS digest
      FROM (SELECT md5(t::text) AS h FROM ${quote(schema)}.${quote(name)} t ${where}) x`);
  }
  return {
    tables,
    balances: await rows(`SELECT user_id, wallet_id, currency, paid, sum(amount)::text AS total, count(*) AS entries
      FROM transactions WHERE deleted_at IS NULL GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4`),
    jobs: await rows(`SELECT state, count(*) AS jobs FROM pending_jobs GROUP BY 1 ORDER BY 1`),
    receipts: await rows(`SELECT state, count(*) AS receipts FROM sms_receipts GROUP BY 1 ORDER BY 1`),
    deleted: await rows(`SELECT count(*) AS transactions FROM transactions WHERE deleted_at IS NOT NULL`),
  };
}

export async function createBackup(connectionString: string, key: KeyObject, file: string) {
  pgEnv(connectionString);
  return session(connectionString, async client => {
    // The manifest and the dump read the same snapshot, even while the app writes.
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const [{ snapshot }] = (await client.query('SELECT pg_export_snapshot() AS snapshot')).rows;
    const manifest = await inspect(client);
    const secret = randomBytes(32);
    const iv = randomBytes(12);
    const header: Header = {
      created_at: new Date().toISOString(), key_id: keyId(key),
      key: publicEncrypt({ key, ...oaep }, secret).toString('base64'), iv: iv.toString('base64'),
    };
    const head = Buffer.from(`${magic}\n${JSON.stringify(header)}\n`);
    const cipher = createCipheriv('aes-256-gcm', secret, iv).setAAD(head);
    const partial = file + '.partial';
    const out = createWriteStream(partial, { flags: 'wx', mode: 0o600 });
    try {
      out.write(head);
      const body = Buffer.from(JSON.stringify(manifest));
      const size = Buffer.alloc(4);
      size.writeUInt32BE(body.length);
      cipher.write(Buffer.concat([size, body]));
      const dump = run('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--snapshot=' + snapshot,
        ...emptied.map(name => '--exclude-table-data=public.' + name)], connectionString);
      dump.child.stdin.end();
      await Promise.all([pipeline(dump.child.stdout, cipher, out, { end: false }), dump.done]);
      out.end(cipher.getAuthTag());
      await finished(out);
      await rename(partial, file);
    } catch (error) {
      out.destroy();
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await rm(partial, { force: true });
      throw error;
    }
    return manifest;
  });
}

export async function readHeader(file: string) {
  const handle = await open(file);
  try {
    const { size } = await handle.stat();
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(8192), 0, 8192, 0);
    const start = buffer.subarray(0, bytesRead);
    const first = start.indexOf(10);
    const second = start.indexOf(10, first + 1);
    if (start.toString('utf8', 0, first) !== magic || second < 0 || size < second + 1 + tagBytes) {
      throw new BackupError('This is not a complete Cashew backup');
    }
    const tag = Buffer.alloc(tagBytes);
    await handle.read(tag, 0, tagBytes, size - tagBytes);
    return { header: JSON.parse(start.toString('utf8', first + 1, second)) as Header,
      head: Buffer.from(start.subarray(0, second + 1)), tag, end: size - tagBytes };
  } finally {
    await handle.close();
  }
}

// Streams the plaintext to `sink`. GCM only proves the content at the end.
async function decrypt(file: string, key: KeyObject, sink: (chunk: Buffer) => unknown) {
  const { header, head, tag, end } = await readHeader(file);
  if (header.key_id !== keyId(key)) throw new BackupError('This backup was made for key ' + header.key_id);
  try {
    const secret = privateDecrypt({ key, ...oaep }, Buffer.from(header.key, 'base64'));
    const decipher = createDecipheriv('aes-256-gcm', secret, Buffer.from(header.iv, 'base64'))
      .setAAD(head).setAuthTag(tag);
    if (end > head.length) {
      for await (const chunk of createReadStream(file, { start: head.length, end: end - 1 })) {
        await sink(decipher.update(chunk as Buffer));
      }
    }
    await sink(decipher.final());
  } catch (error) {
    if (error instanceof BackupError) throw error;
    throw new BackupError('The backup is damaged or was changed');
  }
}

// Separates the manifest from the archive that follows it.
function splitter(archive: (chunk: Buffer) => unknown) {
  let pending: Buffer | null = Buffer.alloc(0);
  let manifest: Manifest | undefined;
  return {
    manifest: () => manifest!,
    push(chunk: Buffer) {
      if (!pending) return archive(chunk);
      pending = Buffer.concat([pending, chunk]);
      if (pending.length < 4 || pending.length < 4 + pending.readUInt32BE(0)) return;
      const end = 4 + pending.readUInt32BE(0);
      manifest = JSON.parse(pending.toString('utf8', 4, end));
      const rest = pending.subarray(end);
      pending = null;
      return archive(rest);
    },
  };
}

// Reads the whole file and proves it is intact, without writing any plaintext.
export async function verifyBackup(file: string, key: KeyObject) {
  const parts = splitter(() => undefined);
  await decrypt(file, key, parts.push);
  return parts.manifest();
}

export function differences(expected: Manifest, actual: Manifest) {
  const names = new Set([...Object.keys(expected.tables), ...Object.keys(actual.tables)]);
  const found = [...names].filter(name => !isDeepStrictEqual(expected.tables[name], actual.tables[name]))
    .map(name => 'table ' + name);
  for (const name of ['balances', 'jobs', 'receipts', 'deleted'] as const) {
    if (!isDeepStrictEqual(expected[name], actual[name])) found.push(name);
  }
  return found;
}

export async function restoreBackup(file: string, key: KeyObject, connectionString: string) {
  const expected = await verifyBackup(file, key);
  await session(connectionString, async client => {
    const { rows } = await client.query(`SELECT 1 FROM pg_tables
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema') LIMIT 1`);
    if (rows.length) throw new BackupError('Restore into an empty database. This one already has tables');
  });
  const restore = run('pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error', '--single-transaction',
    '--dbname=' + pgEnv(connectionString).PGDATABASE], connectionString);
  restore.child.stdout.resume();
  const { stdin } = restore.child;
  const parts = splitter(chunk => stdin.destroyed || stdin.write(chunk) || Promise.race([
    new Promise(resolve => stdin.once('drain', resolve)), restore.done,
  ]));
  try {
    await decrypt(file, key, parts.push);
  } finally {
    stdin.end();
  }
  await restore.done;
  const actual = await session(connectionString, async client => {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return inspect(client);
  });
  const found = differences(expected, actual);
  if (found.length) throw new BackupError('The restored data does not match the backup: ' + found.join(', '));
  // Open browsers may have seen changes made after the backup. A jump past any
  // cursor they hold makes each one download the restored budget again.
  await session(connectionString, client => client.query('UPDATE users SET cursor = cursor + 1000000'));
  return actual;
}

export const backupName = (now: Date) => `cashew-${now.toISOString().replace(/[-:]|\.\d+/g, '')}.backup`;
const namePattern = /^cashew-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z\.backup$/;

// Keeps the newest backup of each of the latest seven days and four weeks that have one.
export function expired(names: string[]) {
  const dated = names.flatMap(name => {
    const parts = namePattern.exec(name)?.slice(1).map(Number);
    return parts ? [{ name, at: Date.UTC(parts[0], parts[1] - 1, parts[2], parts[3], parts[4], parts[5]) }] : [];
  }).sort((a, b) => b.at - a.at);
  const keep = new Set<string>();
  const day = 86_400_000;
  // Day zero was a Thursday. The offset starts each week on Monday.
  for (const [period, limit] of [[(at: number) => Math.floor(at / day), 7],
    [(at: number) => Math.floor((at / day + 3) / 7), 4]] as const) {
    const seen = new Set<number>();
    for (const { name, at } of dated) {
      if (seen.size === limit && !seen.has(period(at))) break;
      if (!seen.has(period(at))) keep.add(name);
      seen.add(period(at));
    }
  }
  return dated.filter(({ name }) => !keep.has(name)).map(({ name }) => name);
}
