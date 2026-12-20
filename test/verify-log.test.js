import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { cleanup, ROOT, tempDir, writeTree } from './helpers.js';

function runVerify(dir, id) {
  return spawnSync(process.execPath, [join(ROOT, 'scripts', 'verify-log.mjs'), '--id', id, '--runs-dir', join(dir, 'runs'), '--hours', '6'], {
    encoding: 'utf8'
  });
}

function goodEvents() {
  return [
    { ts: '2026-12-21T00:00:00.000Z', type: 'shift.started', model: 'ollama:qwen2.5:3b' },
    { ts: '2026-12-21T00:30:00.000Z', type: 'shift.pass.completed', passNumber: 1 },
    { ts: '2026-12-21T00:30:05.000Z', type: 'tool.sonar.result', checked: true },
    { ts: '2026-12-21T01:00:00.000Z', type: 'heartbeat', beat: 1 },
    { ts: '2026-12-21T05:59:00.000Z', type: 'heartbeat', beat: 300 },
    { ts: '2026-12-21T06:00:02.000Z', type: 'shift.completed', passes: 12 },
    { ts: '2026-12-21T06:00:02.000Z', type: 'shift.report' }
  ];
}

test('verify-log accepts a six-hour live shift log', () => {
  const dir = tempDir('verify-ok-');
  try {
    const events = goodEvents();
    writeTree(dir, {
      'runs/shift-good.jsonl': events.map((event) => JSON.stringify(event)).join('\n'),
      'runs/shift-good.log': 'shift shift-good started\n'
    });
    const result = runVerify(dir, 'shift-good');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /LOG OK/);
    assert.match(result.stdout, /PASS\s+span >= 6h/);
  } finally {
    cleanup(dir);
  }
});

test('verify-log rejects scripted, short, failed and sonar-less logs', () => {
  const dir = tempDir('verify-bad-');
  try {
    const events = goodEvents()
      .map((event) => (event.type === 'shift.started' ? { ...event, model: 'scripted' } : event))
      .map((event) => (event.type === 'tool.sonar.result' ? { ...event, checked: false } : event));
    events[1] = { ts: '2026-12-21T00:30:00.000Z', type: 'shift.pass.failed', passNumber: 1 };
    events.splice(2, 0, { ts: '2026-12-21T06:00:01.000Z', type: 'shift.interrupted', signal: 'SIGTERM' });
    events[2] = { ts: '2026-12-21T01:00:00.000Z', type: 'shift.completed' };
    writeTree(dir, {
      'runs/shift-bad.jsonl': events.map((event) => JSON.stringify(event)).join('\n')
    });
    const result = runVerify(dir, 'shift-bad');
    assert.equal(result.status, 1);
    assert.match(result.stdout, /CHECK\(S\) FAILED/);
    assert.match(result.stdout, /FAIL\s+live \(non-scripted\) model/);
    assert.match(result.stdout, /FAIL\s+SonarQube gate was queried/);
    assert.match(result.stdout, /FAIL\s+no failed passes/);

    const missing = runVerify(dir, 'does-not-exist');
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /missing/);
  } finally {
    cleanup(dir);
  }
});
