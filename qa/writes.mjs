import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function candidates() {
  const root = fileURLToPath(new URL('../budget/lib/', import.meta.url));
  const rows = [];
  for (const file of readdirSync(root, { recursive: true }).sort()) {
    if (!file.endsWith('.dart') || file.endsWith('.g.dart')) continue;
    const source = readFileSync(join(root, file), 'utf8');
    const calls = /\b(?:database|db|newDatabase|oldDatabase)\s*\.\s*((?:create|delete|remove|insert|update|set|move|force|batch|merge|pay|shift|fix|cleanup|import|add|customStatement|into)\w*)\s*\(/gi;
    for (const match of source.matchAll(calls)) {
      const line = source.slice(0, match.index).split('\n').length;
      rows.push({ method: match[1], file: file.replaceAll('\\', '/'), line });
    }
  }
  return rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const { method, file, line } of candidates()) console.log(method, file + ':' + line);
}
