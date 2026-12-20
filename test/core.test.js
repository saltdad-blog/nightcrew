import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFakeClock, createSystemClock } from '../src/clock.js';
import { createCheckpointStore, describeCheckpoint, isResumableCheckpoint, isTerminalCheckpoint } from '../src/checkpoint.js';
import { envConfig, parseArgs, readPackageJson, resolvePath, resolveShiftOptions } from '../src/config.js';
import { createLedger, summariseLedger } from '../src/ledger.js';
import { createNullLog, createShiftLog } from '../src/log.js';
import { createNightMemory, WORKSPACE_ID } from '../src/memory.js';
import { createUi } from '../src/ui.js';
import { cleanup, tempDir } from './helpers.js';

const CLOCK = { now: () => 1_000_000 };

test('parseArgs handles flags, equals form, booleans and positionals', () => {
  const parsed = parseArgs(['shift', '--repo', 'examples/x', '--hours=6', '--offline-ok', '--model', 'ollama:qwen2.5:3b', 'extra']);
  assert.deepEqual(parsed.positionals, ['shift', 'extra']);
  assert.deepEqual(parsed.flags, { repo: 'examples/x', hours: '6', 'offline-ok': true, model: 'ollama:qwen2.5:3b' });
  assert.deepEqual(parseArgs([]), { positionals: [], flags: {} });
  assert.equal(parseArgs(['--flag', '--other']).flags.flag, true);
});

test('envConfig and resolveShiftOptions apply defaults and overrides', () => {
  const defaults = envConfig({});
  assert.equal(defaults.model, 'scripted');
  assert.equal(defaults.everyMin, 30);
  assert.equal(defaults.heartbeatSec, 60);
  assert.equal(defaults.maxFixes, 2);
  assert.equal(defaults.tirionBin, 'tirion');
  assert.equal(defaults.sonar.apiUrl, 'https://sonarcloud.io');
  const custom = envConfig({
    NIGHTCREW_MODEL: 'ollama:qwen2.5:3b',
    NIGHTCREW_EVERY_MIN: '15',
    NIGHTCREW_HEARTBEAT_SEC: '30',
    NIGHTCREW_MAX_FIXES: '3',
    TIRION_BIN: '/opt/tirion',
    TIRION_TIMEOUT_SEC: '90',
    NIGHTCREW_TEST_TIMEOUT_SEC: '60',
    SONAR_TOKEN: 'tok',
    SONAR_PROJECT_KEY: 'proj',
    SONAR_ORGANIZATION: 'org',
    SONAR_BRANCH: 'dev',
    SONAR_API_URL: 'https://sonar.example'
  });
  assert.equal(custom.model, 'ollama:qwen2.5:3b');
  assert.equal(custom.everyMin, 15);
  assert.equal(custom.heartbeatSec, 30);
  assert.equal(custom.maxFixes, 3);
  assert.equal(custom.tirionBin, '/opt/tirion');
  assert.equal(custom.tirionTimeoutSec, 90);
  assert.equal(custom.testTimeoutSec, 60);
  assert.deepEqual(custom.sonar, { token: 'tok', projectKey: 'proj', organization: 'org', branch: 'dev', apiUrl: 'https://sonar.example' });
  assert.equal(envConfig({ NIGHTCREW_EVERY_MIN: 'bad' }).everyMin, 30);

  const opts = resolveShiftOptions({
    flags: { repo: 'r', id: 'shift-1', hours: '6', 'every-min': '30', 'heartbeat-sec': '60', 'max-fixes': '2', model: 'ollama:qwen2.5:3b', tirion: 'none', 'offline-ok': true, 'require-sonar': true },
    env: {},
    cwd: '/work'
  });
  assert.equal(opts.repo, '/work/r');
  assert.equal(opts.shiftId, 'shift-1');
  assert.equal(opts.durationMs, 6 * 3600 * 1000);
  assert.equal(opts.everyMs, 30 * 60 * 1000);
  assert.equal(opts.heartbeatMs, 60 * 1000);
  assert.equal(opts.tirionBin, null);
  assert.equal(opts.offlineOk, true);
  assert.equal(opts.requireSonar, true);

  const withMinutes = resolveShiftOptions({ flags: { minutes: '2', tirion: '/bin/tirion', 'max-fixes': '1.9' }, env: {}, cwd: '/work' });
  assert.equal(withMinutes.durationMs, 120000);
  assert.equal(withMinutes.tirionBin, '/bin/tirion');
  assert.equal(withMinutes.maxFixes, 1);
  assert.equal(withMinutes.shiftId, null);
  assert.equal(withMinutes.repo, '/work/examples/rotting-service');
  assert.throws(() => resolveShiftOptions({ flags: { hours: 'zero' }, env: {}, cwd: '/work' }), /Invalid value/);
});

test('resolvePath, readPackageJson and ui helpers', () => {
  assert.equal(resolvePath('/work', undefined, 'runs'), '/work/runs');
  assert.equal(resolvePath('/work', true, 'runs'), '/work/runs');
  assert.equal(resolvePath('/work', 'custom', 'runs'), '/work/custom');
  assert.equal(readPackageJson('/definitely/missing/dir'), null);

  let out = '';
  let err = '';
  const stream = (append) => ({ isTTY: false, write: (chunk) => append(chunk) });
  const plain = createUi({ stdout: stream((c) => (out += c)), stderr: stream((c) => (err += c)), env: { NO_COLOR: '1' } });
  plain.out('line');
  plain.err('oops');
  plain.rule(4);
  assert.match(out, /line\n/);
  assert.match(err, /oops\n/);
  assert.match(out, /────/);
  assert.equal(plain.ok('done'), '✓ done');
  assert.equal(plain.warn('hmm'), '! hmm');
  assert.equal(plain.bad('no'), '✗ no');

  let coloredOut = '';
  const tty = createUi({ stdout: { isTTY: true, write: (c) => (coloredOut += c) }, stderr: { isTTY: true, write: () => {} }, env: {} });
  const esc = String.fromCharCode(27);
  assert.equal(tty.bold('x'), `${esc}[1mx${esc}[0m`);
  assert.equal(tty.red('x'), `${esc}[31mx${esc}[0m`);
  tty.out(tty.green('ok'));
  assert.equal(coloredOut, `${esc}[32mok${esc}[0m\n`);
});

test('shift log writes jsonl, readable text and bounded heartbeats', () => {
  const dir = tempDir('log-');
  try {
    const mirrored = [];
    const log = createShiftLog({
      jsonlPath: join(dir, 'run.jsonl'),
      textPath: join(dir, 'run.log'),
      shiftId: 's1',
      clock: CLOCK,
      mirror: (type) => mirrored.push(type)
    });
    log.event('shift.started', { a: 1 }, 'shift started');
    for (let beat = 0; beat < 7; beat += 1) log.heartbeat({ passesDone: 0 }, beat, 5, `beat ${beat}`);
    const jsonl = readFileSync(join(dir, 'run.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(jsonl.length, 8);
    assert.equal(jsonl[0].type, 'shift.started');
    assert.equal(jsonl[0].shiftId, 's1');
    assert.equal(jsonl[0].ts, '1970-01-01T00:16:40.000Z');
    const text = readFileSync(join(dir, 'run.log'), 'utf8');
    assert.match(text, /shift started/);
    assert.match(text, /beat 0/);
    assert.match(text, /beat 5/);
    assert.doesNotMatch(text, /beat 1$/m);
    assert.equal(mirrored.length, 8);
    const bare = createShiftLog({ jsonlPath: null, textPath: null, shiftId: 's2', clock: CLOCK });
    assert.equal(bare.event('x', {}, null).type, 'x');
    assert.equal(bare.heartbeat({}, 1, 5, null).type, 'heartbeat');
    log.resetHeartbeat();
    assert.equal(log.getLastHeartbeatMinute(), -1);
    log.setLastHeartbeatMinute(3);
    assert.equal(log.getLastHeartbeatMinute(), 3);
    const nullLog = createNullLog();
    assert.equal(nullLog.event('x'), null);
    assert.equal(nullLog.heartbeat(), null);
    nullLog.resetHeartbeat();
    nullLog.setLastHeartbeatMinute(1);
    assert.equal(nullLog.getLastHeartbeatMinute(), -1);
  } finally {
    cleanup(dir);
  }
});

test('checkpoint store saves atomically, keeps history and classifies phases', () => {
  const dir = tempDir('cp-');
  try {
    const store = createCheckpointStore({ checkpointFile: join(dir, 'checkpoint.json'), historyFile: join(dir, 'history.jsonl'), clock: CLOCK });
    assert.equal(store.load(), null);
    store.save({ kind: 'workflow.step.started', checkpoint: { phase: 'after_superstep' } });
    assert.equal(store.load(), null);
    store.save({
      kind: 'workflow.checkpointed',
      workflowRunId: 'run-1',
      checkpoint: { id: 'cp1', phase: 'after_superstep', superstep: 3, completedNodeIds: ['input', 'scan'], nextNodeIds: ['apply'] }
    });
    const saved = store.load();
    assert.equal(saved.workflowRunId, 'run-1');
    assert.equal(saved.checkpoint.id, 'cp1');
    assert.equal(saved.savedAt, 1_000_000);
    const history = readFileSync(join(dir, 'history.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(history.length, 1);
    assert.deepEqual(history[0].next, ['apply']);
    assert.equal(isTerminalCheckpoint(saved.checkpoint), false);
    assert.equal(isResumableCheckpoint(saved.checkpoint), true);
    assert.equal(isTerminalCheckpoint({ phase: 'finished' }), true);
    assert.equal(isTerminalCheckpoint({ phase: 'failed' }), true);
    assert.equal(isResumableCheckpoint({ phase: 'finished' }), false);
    assert.equal(isResumableCheckpoint(null), false);
    assert.match(describeCheckpoint(saved.checkpoint), /after_superstep @ superstep 3/);
    assert.equal(describeCheckpoint(null), 'no checkpoint');
    writeFileSync(join(dir, 'broken.json'), '{not json');
    const brokenStore = createCheckpointStore({ checkpointFile: join(dir, 'broken.json'), historyFile: null, clock: CLOCK });
    assert.equal(brokenStore.load(), null);
  } finally {
    cleanup(dir);
  }
});

test('ledger records effects and summarises them for proof', () => {
  const dir = tempDir('ledger-');
  try {
    const ledger = createLedger({ filePath: join(dir, 'effects.jsonl'), passId: 'p1', shiftId: 's1', clock: CLOCK });
    ledger.record('tool.scan', {});
    ledger.record('model.call', { agent: 'triage' });
    ledger.record('model.call', { agent: 'chronicler' });
    ledger.record('fix.applied', { itemId: 'a' });
    ledger.record('fix.applied', { itemId: 'b' });
    ledger.record('fix.skipped', { itemId: 'a', reason: 'already-fixed' });
    ledger.record('tirion.result', { sessionId: 'ses_1' });
    ledger.record('tool.verify.start', {});
    assert.equal(ledger.readAll().length, 8);
    assert.equal(ledger.count((entry) => entry.type === 'fix.applied'), 2);
    const summary = summariseLedger(join(dir, 'effects.jsonl'));
    assert.equal(summary.entries, 8);
    assert.equal(summary.scans, 1);
    assert.equal(summary.verifyRuns, 1);
    assert.equal(summary.modelCalls, 2);
    assert.deepEqual(summary.modelCallsByAgent, { triage: 1, chronicler: 1 });
    assert.deepEqual(summary.appliedByItem, { a: 1, b: 1 });
    assert.equal(summary.skippedAlreadyFixed, 1);
    assert.deepEqual(summary.tirionSessions, ['ses_1']);
    const emptyLedger = createLedger({ filePath: null, clock: CLOCK });
    assert.equal(emptyLedger.record('x').type, 'x');
    assert.deepEqual(emptyLedger.readAll(), []);
  } finally {
    cleanup(dir);
  }
});

test('night memory remembers states and keeps the latest per item', async () => {
  const dir = tempDir('mem-');
  try {
    const empty = createNightMemory({ filePath: null });
    assert.deepEqual(await empty.listKnown(), []);
    assert.equal(await empty.remember('x', 'resolved'), null);

    const memoryFile = join(dir, 'memory.json');
    const memory = createNightMemory({ filePath: memoryFile });
    await memory.remember('item-1', 'needs_human', 'waiting for owner');
    await memory.remember('item-2', 'resolved', 'fixed');
    await memory.remember('item-1', 'resolved', 'later fixed');
    await memory.store.put({
      kind: 'working',
      scope: 'workspace',
      workspaceId: WORKSPACE_ID,
      content: 'free note without item metadata',
      tags: ['nightcrew'],
      importance: 0.1
    });
    const known = await memory.listKnown();
    assert.deepEqual(known.map((entry) => `${entry.itemId}:${entry.state}`), ['item-1:resolved', 'item-2:resolved']);
    const reloaded = createNightMemory({ filePath: memoryFile });
    assert.equal((await reloaded.listKnown()).length, 2);
    assert.equal(existsSync(memoryFile), true);
  } finally {
    cleanup(dir);
  }
});

test('system and fake clocks', async () => {
  const system = createSystemClock();
  assert.equal(typeof system.now(), 'number');
  const started = Date.now();
  await system.sleep(5);
  assert.ok(Date.now() - started >= 3);
  await system.sleep(0);
  const controller = new AbortController();
  const pending = system.sleep(5000, controller.signal);
  controller.abort();
  await pending;
  const fake = createFakeClock(100);
  assert.equal(fake.now(), 100);
  await fake.sleep(50);
  assert.equal(fake.now(), 150);
  fake.advance(25);
  assert.equal(fake.now(), 175);
  await fake.sleep(-10);
  assert.equal(fake.now(), 175);
});
