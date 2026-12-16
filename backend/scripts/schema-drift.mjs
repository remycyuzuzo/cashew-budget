// Fail when src/db/schema.ts has changes that no committed migration covers.
import { execSync } from 'node:child_process';
import { cpSync, readdirSync, rmSync } from 'node:fs';

const out = 'node_modules/.cache/schema-drift';
const count = dir => readdirSync(dir).filter(name => name.endsWith('.sql')).length;
rmSync(out, { recursive: true, force: true });
cpSync('drizzle', out, { recursive: true });
try {
  execSync(`npx --no-install drizzle-kit generate --dialect postgresql --schema ./src/db/schema.ts --out ./${out}`,
    { stdio: ['ignore', 'inherit', 'inherit'] });
  if (count(out) !== count('drizzle')) throw new Error('The schema changed. Run npm run db:generate and commit the migration.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
