import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  buildTriagePrompt,
  deterministicPlan,
  parseTriageResponse,
  scriptedReportReply,
  scriptedTriageReply,
  triagePromptTemplate,
  TRIAGE_RULES
} from '../src/triage.js';
import { applyTextFix } from '../src/fix.js';
import { evaluateGate } from '../src/gate.js';
import { cleanup, tempDir, writeTree } from './helpers.js';

const FINDINGS = [
  {
    id: 'script-drift:README.md:demo',
    kind: 'script-drift',
    severity: 'high',
    title: 'demo script missing',
    file: 'README.md',
    line: 10,
    suggestion: 'Use demo:local',
    suggestedAction: 'apply',
    fix: { type: 'replace-text', file: 'README.md', line: 10, column: 1, from: 'npm run demo', to: 'npm run demo:local' }
  },
  {
    id: 'doc-flag-drift:src/server.js:--port',
    kind: 'doc-flag-drift',
    severity: 'medium',
    title: 'port flag missing',
    file: 'README.md',
    line: 18,
    suggestion: 'Implement --port',
    suggestedAction: 'tirion',
    fix: null,
    tirionPrompt: 'implement --port'
  },
  {
    id: 'todo:src/server.js:5',
    kind: 'todo',
    severity: 'low',
    title: 'TODO',
    file: 'src/server.js',
    line: 5,
    suggestion: 'Make an issue',
    suggestedAction: 'needs_human',
    fix: null
  }
];

test('deterministic plan ranks by severity and honours known memory states', () => {
  const plan = deterministicPlan(FINDINGS, [{ itemId: 'todo:src/server.js:5', state: 'needs_human' }, { itemId: 'x', state: 'resolved' }]);
  assert.equal(plan.fallbackUsed, true);
  assert.deepEqual(plan.items.map((item) => item.id), ['script-drift:README.md:demo', 'doc-flag-drift:src/server.js:--port', 'todo:src/server.js:5']);
  assert.equal(plan.items[0].decision, 'apply');
  assert.equal(plan.items[1].decision, 'tirion');
  assert.equal(plan.items[2].decision, 'skip');
  assert.match(plan.items[2].reason, /Known unresolved/);
  assert.match(plan.summary, /Deterministic plan/);
  assert.equal(deterministicPlan([], []).summary, 'No findings to triage.');
  assert.equal(deterministicPlan([{ ...FINDINGS[0], fix: null }], []).items[0].decision, 'needs_human');
  assert.equal(deterministicPlan([{ ...FINDINGS[1], tirionPrompt: null }], []).items[0].decision, 'needs_human');
  assert.match(deterministicPlan(FINDINGS, []).items[2].reason, /Not safe to automate/);
});

test('triage prompt templates carry the marker and JSON blocks', () => {
  const prompt = buildTriagePrompt({ findings: FINDINGS.slice(0, 1), sonar: { checked: false }, known: [] });
  assert.match(prompt, /^\[\[TRIAGE\]\]/);
  assert.match(prompt, /FINDINGS_JSON: \[/);
  assert.match(prompt, /SONAR_JSON: \{/);
  assert.match(prompt, /KNOWN_JSON: \[\]/);
  assert.ok(prompt.includes(TRIAGE_RULES[0]));
  const template = triagePromptTemplate();
  assert.match(template, /\{\{nodes\.scan\.content\.findingsJson\}\}/);
  assert.match(template, /\{\{nodes\.sonar\.content\.summaryJson\}\}/);
  assert.match(template, /\{\{nodes\.scan\.content\.knownJson\}\}/);
});

test('parseTriageResponse accepts valid plans and repairs or falls back on bad ones', () => {
  const text = JSON.stringify({
    summary: 'Model summary',
    items: [
      { id: 'script-drift:README.md:demo', decision: 'apply', reason: 'safe', priority: 1 },
      { id: 'doc-flag-drift:src/server.js:--port', decision: 'tirion', reason: 'code', priority: 2 },
      { id: 'todo:src/server.js:5', decision: 'skip', reason: 'later', priority: 3 },
      { id: 'unknown:id', decision: 'apply', reason: 'nope', priority: 1 }
    ]
  });
  const parsed = parseTriageResponse(text, FINDINGS, []);
  assert.equal(parsed.fallbackUsed, false);
  assert.equal(parsed.summary, 'Model summary');
  assert.equal(parsed.invalidItems, 1);
  assert.equal(parsed.items.find((item) => item.id === 'todo:src/server.js:5').decision, 'skip');

  const coercing = parseTriageResponse(
    JSON.stringify({
      summary: '',
      items: [
        { id: 'doc-flag-drift:src/server.js:--port', decision: 'apply', reason: '', priority: 99 },
        { id: 'todo:src/server.js:5', decision: 'bogus', reason: 'x', priority: 'high' }
      ]
    }),
    FINDINGS,
    []
  );
  assert.equal(coercing.fallbackUsed, false);
  assert.equal(coercing.items.find((item) => item.id === 'doc-flag-drift:src/server.js:--port').decision, 'needs_human');
  assert.equal(coercing.invalidItems, 1);
  assert.equal(coercing.items.find((item) => item.id === 'todo:src/server.js:5').decision, 'needs_human');

  const noItems = parseTriageResponse('{"summary":"x"}', FINDINGS, []);
  assert.equal(noItems.fallbackUsed, true);
  assert.equal(noItems.items.length, 3);

  const notJson = parseTriageResponse('I think we should fix it.', FINDINGS, []);
  assert.equal(notJson.fallbackUsed, true);
  assert.match(notJson.parseError, /JSON plan/);
});

test('scripted triage and report replies are deterministic', () => {
  const prompt = buildTriagePrompt({ findings: FINDINGS, sonar: { checked: false }, known: [{ itemId: 'todo:src/server.js:5', state: 'needs_human' }] });
  const reply = JSON.parse(scriptedTriageReply(prompt));
  assert.equal(reply.items.length, 3);
  assert.equal(reply.items.find((item) => item.id === 'todo:src/server.js:5').decision, 'skip');

  assert.match(scriptedReportReply('no facts here'), /Crew note unavailable/);
  const quiet = scriptedReportReply('FACTS_JSON: {"repo":"r","scan":{"count":0},"apply":{"appliedCount":0,"needsHuman":[]},"verify":{"tests":{"ran":false},"sonar":{"checked":false,"reason":"no token"},"gate":{"promoted":false}}}');
  assert.match(quiet, /Quiet pass/);
  assert.match(quiet, /No test script/);
  assert.match(quiet, /not checked/);

  const busy = scriptedReportReply('FACTS_JSON: {"repo":"r","scan":{"count":3},"apply":{"appliedCount":2,"needsHuman":[1],"tirion":{"attempted":true,"status":"completed"}},"verify":{"tests":{"ran":true,"ok":false,"passed":1,"failed":2},"sonar":{"checked":true,"gate":{"status":"ERROR"}},"gate":{"promoted":false}}}');
  assert.match(busy, /fixed 2/);
  assert.match(busy, /Tirion: completed/);
  assert.match(busy, /need a human|need.*human/i);
  assert.match(busy, /Tests FAIL/);
  assert.match(busy, /quality gate: ERROR/);
  assert.match(busy, /held back/);
});

test('applyTextFix applies once and is idempotent', () => {
  const dir = tempDir('fix-');
  try {
    writeTree(dir, { 'README.md': '# Demo\n\n```bash\nnpm run demo\n```\n' });
    const fix = { type: 'replace-text', file: 'README.md', line: 4, column: 1, from: 'npm run demo', to: 'npm run demo:local' };
    const first = applyTextFix(dir, fix);
    assert.equal(first.status, 'applied');
    assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /npm run demo:local/);
    const second = applyTextFix(dir, fix);
    assert.equal(second.status, 'already-fixed');
    assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /npm run demo:local/);

    writeTree(dir, { 'README.md': 'old text here\n' });
    const fallback = applyTextFix(dir, { type: 'replace-text', file: 'README.md', line: 1, column: 99, from: 'old text', to: 'new text' });
    assert.equal(fallback.status, 'applied');
    assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /^new text here/);

    assert.equal(applyTextFix(dir, null).status, 'error');
    assert.equal(applyTextFix(dir, { type: 'regex', file: 'README.md' }).status, 'error');
    assert.equal(applyTextFix(dir, { type: 'replace-text', file: '../escape.md', line: 1, column: 1, from: 'a', to: 'b' }).status, 'error');
    assert.equal(applyTextFix(dir, { type: 'replace-text', file: 'missing.md', line: 1, column: 1, from: 'a', to: 'b' }).status, 'error');
    assert.equal(applyTextFix(dir, { type: 'replace-text', file: 'README.md', line: 99, column: 1, from: 'a', to: 'b' }).status, 'error');
    assert.equal(applyTextFix(dir, { type: 'replace-text', file: 'README.md', line: 1, column: 1, from: 'zzz', to: 'b' }).status, 'error');
  } finally {
    cleanup(dir);
  }
});

test('gate evaluation covers tests, SonarQube and requireSonar', () => {
  const passTests = { ran: true, ok: true, passed: 3, failed: 0 };
  const failTests = { ran: true, ok: false, passed: 0, failed: 1 };
  const noTests = { ran: false, ok: true };
  const sonarOk = { checked: true, gate: { status: 'OK' } };
  const sonarError = { checked: true, gate: { status: 'ERROR' } };
  const sonarOff = { checked: false, reason: 'no token' };

  const a = evaluateGate({ tests: passTests, sonar: sonarOk, appliedCount: 2 });
  assert.equal(a.status, 'passed');
  assert.equal(a.level, 'tests+sonarqube');
  assert.equal(a.promoted, true);
  assert.equal(evaluateGate({ tests: passTests, sonar: sonarOk, appliedCount: 0 }).promoted, false);
  assert.equal(evaluateGate({ tests: passTests, sonar: sonarError, appliedCount: 2 }).status, 'blocked');
  assert.equal(evaluateGate({ tests: passTests, sonar: sonarError, appliedCount: 2 }).level, 'blocked_by_sonarqube');
  assert.equal(evaluateGate({ tests: passTests, sonar: sonarOff, appliedCount: 2 }).status, 'passed_tests_only');
  assert.equal(evaluateGate({ tests: passTests, sonar: sonarOff, appliedCount: 2, requireSonar: true }).status, 'blocked');
  assert.equal(evaluateGate({ tests: failTests, sonar: sonarOk, appliedCount: 2 }).status, 'failed');
  assert.equal(evaluateGate({ tests: noTests, sonar: sonarOk, appliedCount: 1 }).status, 'passed');
  assert.equal(evaluateGate({ tests: failTests, sonar: sonarOff, appliedCount: 1 }).reason, 'target repository tests failed');
  assert.match(evaluateGate({ tests: passTests, sonar: sonarOk, appliedCount: 1 }).reason, /tests and SonarQube/);
});
