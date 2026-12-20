#!/usr/bin/env node
/**
 * Check that a shift run log proves an unattended window of at least N hours.
 *   node scripts/verify-log.mjs --id night-shift-20261221 [--runs-dir runs] [--hours 6]
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
function flag(name, fallback) {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const next = args[index + 1];
  return next && !next.startsWith('--') ? next : fallback;
}

const id = flag('id', null);
if (!id) {
  process.stderr.write('usage: node scripts/verify-log.mjs --id <shift id> [--runs-dir runs] [--hours 6]\n');
  process.exit(2);
}
const runsDir = resolve(process.cwd(), flag('runs-dir', 'runs'));
const needHours = Number(flag('hours', '6'));
const jsonlFile = join(runsDir, `${id}.jsonl`);
const logFile = join(runsDir, `${id}.log`);
if (!existsSync(jsonlFile)) {
  process.stderr.write(`missing ${jsonlFile}\n`);
  process.exit(2);
}
const events = readFileSync(jsonlFile, 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line));
const first = events[0];
const last = events.at(-1);
const startedAt = Date.parse(first.ts);
const endedAt = Date.parse(last.ts);
const hours = (endedAt - startedAt) / 3600000;
const completed = events.filter((event) => event.type === 'shift.completed');
const completedIndex = events.findIndex((event) => event.type === 'shift.completed');
const tailClean = completedIndex !== -1 && events.slice(completedIndex).every((event) => event.type === 'shift.completed' || event.type === 'shift.report');
const passCompleted = events.filter((event) => event.type === 'shift.pass.completed');
const passFailed = events.filter((event) => event.type === 'shift.pass.failed');
const heartbeats = events.filter((event) => event.type === 'heartbeat');
const model = events.find((event) => event.type === 'shift.started')?.model ?? 'unknown';
const sonarChecked = events.filter((event) => event.type === 'tool.sonar.result' && event.checked === true).length;
const checks = [
  ['started with shift.started', first.type === 'shift.started'],
  ['ended with shift.completed (+ report line)', completed.length === 1 && tailClean],
  [`span >= ${needHours}h`, hours >= needHours],
  ['at least one pass completed', passCompleted.length >= 1],
  ['no failed passes', passFailed.length === 0],
  ['heartbeats logged', heartbeats.length >= 1],
  ['live (non-scripted) model', model !== 'scripted' && model !== 'unknown'],
  ['SonarQube gate was queried', sonarChecked >= 1],
  ['human log file exists', existsSync(logFile)]
];
process.stdout.write(`\n${id}  ${first.ts} → ${last.ts}  (${hours.toFixed(3)} h)\n`);
process.stdout.write(`model ${model} · passes ${passCompleted.length} · heartbeats ${heartbeats.length} · sonar checks ${sonarChecked}\n\n`);
let failed = 0;
for (const [name, ok] of checks) {
  if (!ok) failed += 1;
  process.stdout.write(`  ${ok ? 'PASS' : 'FAIL'}  ${name}\n`);
}
process.stdout.write(failed === 0 ? '\nLOG OK\n' : `\n${failed} CHECK(S) FAILED\n`);
process.exit(failed === 0 ? 0 : 1);
