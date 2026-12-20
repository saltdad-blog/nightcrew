import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderDashboardHtml, writeDashboard } from '../src/dashboard.js';
import { aggregateFindings, buildReportData, loadPassResults, renderMorningReportMarkdown, writeReportFiles } from '../src/report.js';
import { cleanup, tempDir, writeTree } from './helpers.js';

function samplePass(overrides = {}) {
  return {
    passId: 'pass-001',
    shiftId: 'shift-1',
    passNumber: 1,
    mode: 'shift',
    repo: 'examples/rotting-service',
    model: { spec: 'ollama:qwen2.5:3b', live: true },
    startedAt: 1000,
    finishedAt: 5000,
    durationMs: 4000,
    scan: {
      count: 3,
      stats: { byAction: { apply: 1, tirion: 1, needs_human: 1 } },
      findings: [
        { id: 'f1', kind: 'script-drift', severity: 'high', title: 'Not <script> safe', file: 'README.md', line: 10, suggestion: 'Use demo:local' },
        { id: 'f2', kind: 'doc-flag-drift', severity: 'medium', title: 'Flag missing', file: 'README.md', line: 18, suggestion: 'Implement --port' },
        { id: 'f3', kind: 'todo', severity: 'low', title: 'TODO item', file: 'src/a.js', line: 5, suggestion: 'Make an issue' }
      ]
    },
    sonar: { checked: false, reason: 'Sonar not set', gate: null, issues: null },
    apply: {
      plan: { summary: 'plan', fallbackUsed: false, invalidItems: 0, items: [] },
      processed: [
        { id: 'f1', action: 'apply', status: 'applied', title: 'Not <script> safe', file: 'README.md', line: 10 },
        { id: 'f2', action: 'tirion', status: 'failed', title: 'Flag missing', file: 'README.md', line: 18, error: 'Tirion failed' }
      ],
      appliedCount: 1,
      appliedTotal: 1,
      alreadyFixedCount: 0,
      deferred: [],
      knownSkipped: [],
      needsHuman: [{ id: 'f3', title: 'TODO item', file: 'src/a.js', line: 5, severity: 'low', reason: 'Not safe to automate; a human should decide.' }],
      tirion: { attempted: true, status: 'failed', itemId: 'f2', sessionId: null, outcome: 'failed', durationMs: 100 },
      summaryText: '1 fixed, 0 deferred, 1 need a human'
    },
    verify: {
      tests: { ran: true, ok: true, passed: 3, failed: 0 },
      sonar: { checked: false, reason: 'Sonar not set', gate: null, issues: null },
      gate: { status: 'passed_tests_only', reason: 'tests passed; SonarQube gate not verified', promoted: true, level: 'tests_only' },
      changeSet: { changed: true, branch: 'nightcrew/pass-001', commit: 'abc1234', files: ['README.md'], patchFile: null }
    },
    report: { text: 'Reviewed 3 findings; fixed 1 with safe recipes.' },
    recovery: null,
    ...overrides
  };
}

const RECOVERY = {
  resumed: true,
  checkpoint: { phase: 'after_superstep', superstep: 3, completedNodeIds: ['input', 'scan', 'sonar', 'triage'], nextNodeIds: ['apply'] },
  completedBeforeResume: ['input', 'scan', 'sonar', 'triage'],
  nextBeforeResume: ['apply'],
  lastCheckpointAt: 2000,
  resumedAt: 3000,
  resumedRunId: 'run-2',
  resumedRuns: 2,
  ranAfterResume: ['apply', 'verify', 'chronicler', 'publish', 'final'],
  reusedSteps: ['input', 'scan', 'sonar', 'triage'],
  resumedCheckpointCount: 6,
  killedAt: 2500,
  killedSignal: 'SIGKILL',
  killedPid: 42,
  resumedPid: 43,
  proof: {
    entries: 20,
    scans: 1,
    verifyRuns: 1,
    modelCalls: 2,
    modelCallsByAgent: { triage: 1, chronicler: 1 },
    appliedFixes: 2,
    appliedByItem: { f1: 1, f2: 1 },
    skippedAlreadyFixed: 1,
    tirionRuns: 1,
    tirionSessions: ['ses_1']
  }
};

test('aggregateFindings merges passes without losing a fixed item', () => {
  const pass1 = samplePass();
  const pass2 = samplePass({
    passNumber: 2,
    passId: 'pass-002',
    scan: {
      count: 2,
      stats: { byAction: { apply: 0, tirion: 0, needs_human: 2 } },
      findings: [
        { id: 'f2', kind: 'doc-flag-drift', severity: 'medium', title: 'Flag missing', file: 'README.md', line: 18, suggestion: 'Implement --port' },
        { id: 'f3', kind: 'todo', severity: 'low', title: 'TODO item', file: 'src/a.js', line: 5, suggestion: 'Make an issue' }
      ]
    },
    apply: {
      ...pass1.apply,
      processed: [{ id: 'f2', action: 'apply', status: 'applied', title: 'Flag missing', file: 'README.md', line: 18 }],
      knownSkipped: [{ id: 'f3', decision: 'skip', reason: 'Known unresolved item (needs_human); not retried.' }],
      deferred: [{ id: 'f9', decision: 'apply', title: 'was deferred' }],
      needsHuman: [
        { id: 'f3', title: 'TODO item', file: 'src/a.js', line: 5, severity: 'low', reason: 'Not safe to automate; a human should decide.' },
        { id: 'f4', title: 'Still deferred', file: 'README.md', line: 30, severity: 'medium', reason: 'later' }
      ],
      processed2: undefined
    }
  });
  const aggregate = aggregateFindings([pass1, pass2]);
  assert.equal(aggregate.find((item) => item.id === 'f1').status, 'fixed');
  assert.equal(aggregate.find((item) => item.id === 'f1').fixedBy, 'recipe');
  assert.equal(aggregate.find((item) => item.id === 'f2').status, 'fixed');
  assert.equal(aggregate.find((item) => item.id === 'f2').fixedInPass, 2);
  assert.equal(aggregate.find((item) => item.id === 'f3').status, 'needs_human');
  assert.equal(aggregate.find((item) => item.id === 'f4').status, 'needs_human');
  const fixedPass2 = aggregateFindings([pass1, pass2, samplePass({ passNumber: 3, passId: 'pass-003', recovery: null, scan: { count: 1, stats: { byAction: {} }, findings: [{ id: 'f4', kind: 'todo', severity: 'medium', title: 'Still deferred', file: 'README.md', line: 30 }] }, apply: { ...pass1.apply, processed: [{ id: 'f4', action: 'apply', status: 'applied', title: 'Still deferred', file: 'README.md', line: 30 }], deferred: [], needsHuman: [], knownSkipped: [] } })]);
  assert.equal(fixedPass2.find((item) => item.id === 'f4').status, 'fixed');
});

test('report data and markdown include recovery proof, honest notes and guardrails', () => {
  const pass = samplePass({ recovery: RECOVERY });
  const data = buildReportData({
    id: 'shift-1',
    title: 'Night shift · 1m window',
    mode: 'shift',
    repo: 'examples/rotting-service',
    model: { spec: 'ollama:qwen2.5:3b', live: true },
    startedAt: 1000,
    finishedAt: 70000,
    plannedMs: 60000,
    passes: [pass],
    interruptions: [{ at: 500, signal: 'SIGTERM' }]
  });
  assert.equal(data.counts.fixed, 1);
  assert.equal(data.counts.needsYou, 2);
  assert.equal(data.counts.interruptedPasses, 1);
  assert.match(data.tldr, /One pass was killed mid-step and resumed/);
  assert.equal(data.honestNotes.some((note) => note.includes('SonarQube quality gate was not checked')), true);
  assert.equal(data.honestNotes.some((note) => note.includes('Tirion was not available') || note.includes('No code-change item')), false);
  assert.equal(data.honestNotes.some((note) => note.includes('interruption(s)')), true);
  const md = renderMorningReportMarkdown(data);
  assert.match(md, /## Recovery/);
  assert.match(md, /reused: \[input, scan, sonar, triage\]/);
  assert.match(md, /duplicate edits 0, already-fixed skips 1/);
  assert.match(md, /## Rules of the night/);
  assert.match(md, /Works on a copy/);
  assert.match(md, /Tirion headless sessions: pass 1 · failed/);
  assert.match(md, /\*\*Do this first:\*\*/);

  const html = renderDashboardHtml({ ...data, logFile: 'runs/shift-1.log' }, { log: '[00:00:00 UTC] shift started\n[00:01:00 UTC] done' });
  assert.match(html, /THE 3 A\.M\. TEST|The 3 a\.m\. test/);
  assert.match(html, /kill -9|Killed at/);
  assert.match(html, /class="step resumed"/);
  assert.match(html, /0 lost · 0 duplicate edits/);
  assert.match(html, /Rules of the night/);
  assert.match(html, /Do this first/);
  assert.match(html, /Not &lt;script&gt; safe/);
  assert.doesNotMatch(html, /Not <script> safe/);
  assert.match(html, /Tirion headless/);
});

test('dashboard render covers empty, sonar-ok, live and log states', () => {
  const base = buildReportData({ id: 'empty', title: 'Single pass', startedAt: 0, finishedAt: 1000, passes: [], model: { spec: 'scripted', live: false } });
  const emptyHtml = renderDashboardHtml(base, { log: '' });
  assert.match(emptyHtml, /No passes recorded/);
  assert.match(emptyHtml, /No fixes this run/);
  assert.match(emptyHtml, /Nothing needs you/);
  assert.match(emptyHtml, /No log lines/);
  assert.match(emptyHtml, /offline scripted/);
  assert.match(emptyHtml, /Uninterrupted/);

  const sonarPass = samplePass({
    apply: {
      ...samplePass().apply,
      processed: [{ id: 'f1', action: 'tirion', status: 'applied', title: 'Flag fixed', file: 'README.md', line: 18, sessionId: 'ses_ok' }],
      needsHuman: [],
      tirion: { attempted: true, status: 'completed', itemId: 'f2', sessionId: 'ses_ok', outcome: 'completed', durationMs: 900 }
    },
    verify: {
      ...samplePass().verify,
      tests: { ran: false, ok: true, passed: null, failed: null },
      sonar: { checked: true, gate: { status: 'OK', conditions: [{ status: 'OK', metric: 'new_coverage', actual: '92', threshold: '80' }, { status: 'ERROR', metric: 'new_duplications', actual: '1.1', threshold: '3' }] }, issues: { total: 3 }, reason: null },
      gate: { status: 'passed', reason: 'tests and SonarQube quality gate passed', promoted: true, level: 'tests+sonarqube' }
    }
  });
  const okData = buildReportData({ id: 'ok', startedAt: 0, finishedAt: 1000, passes: [sonarPass], model: { spec: 'ollama:qwen2.5:3b', live: true } });
  const okHtml = renderDashboardHtml(okData, { log: 'line' });
  assert.match(okHtml, /Tests only|Passed/);
  assert.match(okHtml, /new_coverage/);
  assert.match(okHtml, /✓/);
  assert.match(okHtml, /✗/);
  assert.match(okHtml, /Session complete/);
  assert.match(okHtml, /ses_ok/);
  assert.match(okHtml, /no test script|Not run/);
  assert.match(okHtml, /nightcrew\/pass-001/);
  assert.match(okHtml, /pass 1: completed · session ses_ok/);

  const failedData = buildReportData({ id: 'bad', startedAt: 0, finishedAt: 1000, passes: [samplePass()], model: { spec: 'scripted', live: false } });
  const failedHtml = renderDashboardHtml(failedData, { log: 'x' });
  assert.match(failedHtml, /Not verified/);
  assert.match(failedHtml, /Tirion failed|Tirion headless/);
  assert.match(failedHtml, /tests fail|tests pass/);
});

test('writeReportFiles, writeDashboard and loadPassResults', () => {
  const dir = tempDir('report-');
  try {
    const pass = samplePass({ recovery: null });
    const shiftDir = join(dir, 'runs', 'shift-x');
    writeTree(shiftDir, { 'passes/pass-001/pass.json': JSON.stringify(pass) });
    writeTree(shiftDir, { 'passes/pass-002/pass.json': JSON.stringify({ ...pass, passNumber: 2, passId: 'pass-002' }) });
    writeTree(shiftDir, { 'passes/pass-003/other.txt': 'no pass.json here' });
    const passes = loadPassResults(shiftDir);
    assert.equal(passes.length, 2);
    assert.deepEqual(passes.map((item) => item.passNumber), [1, 2]);
    assert.deepEqual(loadPassResults(join(dir, 'missing')), []);

    const data = buildReportData({ id: 'shift-x', startedAt: 1000, finishedAt: 9000, passes });
    const written = writeReportFiles({ reportDir: shiftDir, data });
    assert.match(readFileSync(written.reportMd, 'utf8'), /# Nightcrew morning report — shift-x/);
    assert.equal(JSON.parse(readFileSync(written.reportJson, 'utf8')).id, 'shift-x');
    const dashboard = writeDashboard({ reportDir: shiftDir, data: { ...data, logFile: 'runs/shift-x.log' }, log: 'log line' });
    assert.match(readFileSync(dashboard, 'utf8'), /dashboard|Nightcrew|nightcrew/);
    assert.equal(JSON.parse(readFileSync(written.reportJson, 'utf8')).result, undefined);
  } finally {
    cleanup(dir);
  }
});
