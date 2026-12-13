// Run from any directory. No npm install, network or Git writes.
import { readFileSync, existsSync, mkdirSync, appendFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const docs = fileURLToPath(new URL('../docs/', import.meta.url));
const notes = join(docs, 'checkpoints');
const tasks = new Map();
const states = ['active', 'paused', 'blocked', 'review', 'done'];
const labels = ['Work', 'Files', 'Evidence', 'Next'];
const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');

function requireThat(condition, error) {
  if (!condition) throw new Error(error);
}

function loadPlan() {
  const plan = read(join(docs, 'development-plan.md'));
  const register = plan.split('## Task register\n')[1]?.split('\n## ')[0];
  requireThat(register, 'Missing Task register section in docs/development-plan.md.');
  for (const row of register.split('\n')) {
    if (!row.startsWith('|') || row.startsWith('| ID |') || row.startsWith('|---')) continue;
    const cols = row.slice(1, -1).split('|').map(s => s.trim());
    const [id, role, prerequisites, work, check] = cols;
    requireThat(row.trimEnd().endsWith('|') && cols.length === 5 && cols.every(Boolean) && /^[A-Z]+-\d{2}$/.test(id), 'Invalid task row: ' + row);
    requireThat(!tasks.has(id), 'Duplicate task ' + id);
    const needs = prerequisites === '-' ? [] : prerequisites.split(/,\s*/);
    const file = join(notes, id + '.md');
    const history = existsSync(file) ? read(file) : '';
    const task = { id, role, needs, work, check, file, history };
    if (existsSync(file)) {
      const entries = history.trimEnd().split('\n## ').slice(1);
      requireThat(entries.length > 0, 'Missing checkpoint in ' + file);
      for (const entry of entries) {
        const [header, ...lines] = entry.split('\n');
        const [date, state, owner] = header.split(' | ');
        const complete = labels.every(key => lines.some(s => s.startsWith('- ' + key + ' · ') && s.split(' · ')[1]?.trim()));
        requireThat(complete && states.includes(state) && owner && Number.isFinite(Date.parse(date)),
          'Incomplete checkpoint in ' + file + '. Inspect the tree and repair the last entry before continuing.');
        Object.assign(task, { state, owner, date, next: lines.find(s => s.startsWith('- Next · ')).slice(9) });
      }
    }
    tasks.set(id, task);
  }
  requireThat(tasks.size, 'No task rows found in the development plan.');
  const visited = new Set();
  function visit(id, stack = []) {
    requireThat(tasks.has(id), 'Unknown prerequisite ' + id + ' in ' + stack.join(' -> '));
    requireThat(!stack.includes(id), 'Dependency cycle: ' + [...stack, id].join(' -> '));
    if (visited.has(id)) return;
    for (const dep of tasks.get(id).needs) visit(dep, [...stack, id]);
    const task = tasks.get(id);
    task.pending = task.needs.filter(dep => {
      const parent = tasks.get(dep);
      return parent.state !== 'done' || parent.pending.length;
    });
    visited.add(id);
  }
  for (const id of tasks.keys()) visit(id);
  if (existsSync(notes)) {
    for (const name of readdirSync(notes)) {
      if (/^[A-Z]+-\d+\.md$/.test(name)) requireThat(tasks.has(name.slice(0,-3)), 'Unmapped checkpoint ' + name);
    }
  }
}

const missing = task => task.pending;
const stateOf = task => task.state === 'done' && missing(task).length
  ? 'review' : task.state || (missing(task).length ? 'waiting' : 'ready');

function report() {
  const all = [...tasks.values()];
  const group = state => all.filter(t => stateOf(t) === state);
  console.log('Cashew · ' + group('done').length + '/' + all.length + ' delivery tasks done');
  for (const state of ['active', 'paused', 'blocked', 'review', 'ready']) {
    const list = group(state);
    if (list.length) console.log('\n' + state.toUpperCase());
    for (const t of list) {
      console.log(t.id + ' [' + (t.owner || t.role) + '] ' + (t.next || t.work));
    }
  }
  console.log('\nWaiting on prerequisites: ' + group('waiting').length);
  for (const t of all) {
    if (t.state && missing(t).length) console.warn('Recheck ' + t.id + ' after changes to ' + missing(t).join(', '));
  }
  console.log('Inspect one assignment with node scripts/progress.mjs show <ID>');
}

function run() {
  loadPlan();
  const [command, id, ...args] = process.argv.slice(2);
  if (!command) return report();
  const task = tasks.get(id);
  requireThat(task, 'Expected a task ID from docs/development-plan.md after show, start or log.');
  const pending = missing(task);
  if (command === 'show') {
    console.log([task.id + ' · ' + task.role + ' · ' + stateOf(task),
      'Needs: ' + (task.needs.join(', ') || 'none'), 'Waiting for: ' + (pending.join(', ') || 'nothing'),
      'Deliver: ' + task.work, 'Verify: ' + task.check, task.history || 'No checkpoint yet.'].join('\n'));
    return;
  }
  requireThat(args.every(arg => arg.trim() && !/[\r\n]/.test(arg)), 'Use nonempty, single-line checkpoint fields.');
  let state, owner, fields;
  if (command === 'start') {
    requireThat(args.length === 1 && /^[A-Za-z0-9_.-]+$/.test(args[0]), 'Usage: start <ID> <owner-label>');
    requireThat(!pending.length, 'Waiting for ' + pending.join(', '));
    requireThat(task.state !== 'done', 'Already done. Record a reason with log <ID> paused before reopening.');
    requireThat(task.state !== 'active' || task.owner === args[0],
      'Active owner: ' + task.owner + '. Check for live work and log a paused handoff before transferring.');
    const other = [...tasks.values()].find(t => t.id !== id && t.role === task.role && t.state === 'active');
    if (other) console.warn('Coordinate shared files with ' + other.owner + ' on ' + other.id);
    state = 'active';
    owner = args[0];
    fields = [task.state ? 'Resumed. Inspect the previous entry before editing.' : 'Claimed task.',
      'Inspect git status including untracked files', 'Not run on this attempt', task.next || task.work];
  } else {
    requireThat(command === 'log' && args.length === 5 && states.includes(args[0]),
      'Usage: log <ID> <active|paused|blocked|review|done> "<work>" "<files>" "<evidence>" "<next>"');
    requireThat(task.owner, 'Use start before logging a checkpoint.');
    [state, ...fields] = args;
    owner = task.owner;
    if (state === 'done') {
      requireThat(!pending.length, 'Recheck incomplete dependencies: ' + pending.join(', '));
      requireThat(!/^(not run|pending|untested|skipped|n\/a)\b/i.test(fields[2].trim()), 'Add verification evidence before completion.');
    }
  }
  const entry = ['## ' + new Date().toISOString() + ' | ' + state + ' | ' + owner, '',
    ...labels.map((key, i) => '- ' + key + ' · ' + fields[i]), ''].join('\n');
  mkdirSync(dirname(task.file), { recursive: true });
  const prefix = task.history ? '\n' : '# ' + id + ' · ' + task.role + '\n\n';
  appendFileSync(task.file, prefix + entry, { flag: task.history ? 'a' : 'wx', flush: true });
  console.log(entry);
}
try {
  run();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
