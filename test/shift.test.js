import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFakeClock } from '../src/clock.js';
import { defaultShiftId, runShift } from '../src/shift.js';
import { cleanup, quietEnv, SAMPLE_REPO, tempDir, writeTree } from './helpers.js';

const T0 = Date.parse('2026-12-21T00:00:00Z');

function shiftInput(dir, overrides = {}) {
  return {
    cwd: process.cwd(),
    env: quietEnv(),
    clock: createFakeClock(T0),
    shiftId: 'shift-test',
    repoAbs: SAMPLE_REPO,
    repoDisplay: 'examples/rotting-service',
    runsDir: join(dir, 'runs'),
    workRoot: join(dir, 'work'),
    durationMs: 60000,
    everyMs: 20000,
    heartbeatMs: 10000,
    maxFixes: 2,
    model: 'scripted',
    tirionBin: null,
    tirionTimeoutMs: 5000,
    testTimeoutMs: 30000,
    sonar: { token: '', projectKey: '', organization: '', branch: 'main', apiUrl: 'https://sonarcloud.io' },
    requireSonar: false,
    offlineOk: true,
    ...overrides
  };
}

test('defaultShiftId is derived from the UTC date', () => {
  assert.equal(defaultShiftId(T0), 'night-shift-20261221');
});

test('a fake-clock shift runs three passes, logs heartbeats and writes the report bundle', async () => {
  const dir = tempDir('shift-');
  try {
    const events = [];
    const mirror = (type, data, text) => events.push({ type, data, text });
    const result = await runShift(shiftInput(dir, { mirror }));
    assert.equal(result.status, 'completed');
    assert.equal(result.state.status, 'completed');
    assert.equal(result.state.passes.length, 3);
    assert.equal(result.state.failures.length, 0);
    assert.equal(result.data.durationMs, 60000);
    assert.equal(result.data.counts.passes, 3);
    assert.equal(result.data.counts.fixed, 3);
    assert.equal(result.data.counts.needsYou, 5);
    assert.equal(result.data.counts.open, 0);
    assert.equal(result.data.recoveryEvents.length, 0);
    assert.match(result.data.tldr, /Fixed 3 of 8/);
    assert.equal(result.data.firstAction, 'Restore the image or remove the embed.');
    assert.equal(typeof result.data.guardrails?.[0], 'string');

    const logPath = join(dir, 'runs', 'shift-test.log');
    const jsonlPath = join(dir, 'runs', 'shift-test.jsonl');
    const log = readFileSync(logPath, 'utf8');
    assert.match(log, /shift shift-test started/);
    assert.match(log, /pass 1 done · 2 fixed/);
    assert.match(log, /pass 2 done · 1 fixed/);
    assert.match(log, /pass 3 done · 0 fixed, 0 deferred, 0 need a human, 5 known/);
    assert.match(log, /heartbeat · shift alive/);
    assert.match(log, /shift shift-test COMPLETED · elapsed 1m 0s · passes 3 · fixed 3 · needs you 5/);
    assert.match(log, /morning report: runs\/shift-test\/morning-report\.md/);
    const jsonl = readFileSync(jsonlPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(jsonl[0].type, 'shift.started');
    assert.equal(jsonl.at(-1).type, 'shift.report');
    assert.equal(jsonl.at(-1).ts, '2026-12-21T00:01:00.000Z');
    const beats = jsonl.filter((line) => line.type === 'heartbeat');
    assert.equal(beats.length, 6);
    assert.equal(beats[0].beat, 1);
    assert.equal(jsonl.filter((line) => line.type === 'shift.pass.completed').length, 3);
    assert.ok(events.some((entry) => entry.type === 'shift.started'));
    assert.ok(events.some((entry) => entry.type === 'shift.completed'));

    for (const passNumber of [1, 2, 3]) {
      assert.equal(existsSync(join(dir, 'runs', 'shift-test', 'passes', `pass-00${passNumber}`, 'pass.json')), true);
    }
    assert.equal(existsSync(join(dir, 'runs', 'shift-test', 'morning-report.md')), true);
    assert.equal(existsSync(join(dir, 'runs', 'shift-test', 'morning-report.json')), true);
    assert.equal(existsSync(join(dir, 'runs', 'shift-test', 'dashboard.html')), true);
    assert.equal(existsSync(join(dir, 'runs', 'shift-test', 'shift-state.json')), true);
    assert.equal(existsSync(join(dir, 'work', 'shifts', 'shift-test', 'state.json')), true);
    const html = readFileSync(join(dir, 'runs', 'shift-test', 'dashboard.html'), 'utf8');
    assert.match(html, /Shift complete/);
    assert.match(html, /Uninterrupted/);
    assert.match(html, /Night shift · 1m 0s window/);

    const again = await runShift(shiftInput(dir));
    assert.equal(again.status, 'already-completed');
    assert.equal(again.data.id, 'shift-test');
  } finally {
    cleanup(dir);
  }
});

test('a shift resumes its active pass, then keeps the schedule', async () => {
  const dir = tempDir('shift-resume-');
  try {
    const stateDir = join(dir, 'work', 'shifts', 'shift-resume');
    const prior = {
      shiftId: 'shift-resume',
      repoPath: 'examples/rotting-service',
      repoAbs: SAMPLE_REPO,
      startedAt: T0 - 30000,
      plannedEndAt: T0 + 30000,
      durationMs: 60000,
      everyMs: 30000,
      heartbeatMs: 10000,
      maxFixes: 2,
      model: 'scripted',
      tirionBin: null,
      requireSonar: false,
      status: 'running',
      passes: [],
      activePass: { passNumber: 1, passId: 'pass-001', startedAt: T0 - 30000 },
      failures: [],
      interruptions: [],
      completedAt: null
    };
    writeTree(dir, { 'work/shifts/shift-resume/state.json': JSON.stringify(prior) });
    assert.equal(existsSync(join(stateDir, 'state.json')), true);

    const result = await runShift(shiftInput(dir, { shiftId: 'shift-resume', durationMs: 60000, everyMs: 30000, clock: createFakeClock(T0) }));
    assert.equal(result.status, 'completed');
    assert.equal(result.state.passes.length, 2);
    assert.equal(result.data.counts.passes, 2);
    assert.equal(result.data.counts.fixed, 3);
    const log = readFileSync(join(dir, 'runs', 'shift-resume.log'), 'utf8');
    assert.match(log, /shift shift-resume RESUMED/);
    assert.match(log, /shift resuming active pass 1 \(pass-001\)/);
    assert.match(log, /pass 2 done · 1 fixed/);
  } finally {
    cleanup(dir);
  }
});

test('a pass that throws is recorded as failed and the shift still finishes', async () => {
  const dir = tempDir('shift-fail-');
  try {
    const result = await runShift(shiftInput(dir, { shiftId: 'shift-fail', durationMs: 30000, everyMs: 30000, model: 'openai:gpt-4o-mini', offlineOk: false, env: quietEnv() }));
    assert.equal(result.status, 'completed');
    assert.equal(result.state.failures.length, 1);
    assert.equal(result.state.passes[0].status, 'failed');
    const log = readFileSync(join(dir, 'runs', 'shift-fail.log'), 'utf8');
    assert.match(log, /pass 1 failed:/);
    assert.match(log, /shift shift-fail COMPLETED/);
    assert.equal(readdirSync(join(dir, 'runs', 'shift-fail')).includes('dashboard.html'), true);
  } finally {
    cleanup(dir);
  }
});
