import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildRecovery, runPass } from '../src/pass.js';
import { finalizeSinglePass } from '../src/finalize.js';
import { buildReportData, renderMorningReportMarkdown } from '../src/report.js';
import { CHRONICLER_RULES, chroniclerPromptTemplate, chroniclerSpec, createModelProvider, triageAgentSpec } from '../src/crew.js';
import { cleanup, makeFakeBin, quietEnv, SAMPLE_REPO, tempDir, writeTree } from './helpers.js';


function passOptions(dir, overrides = {}) {
  return {
    cwd: process.cwd(),
    env: quietEnv(),
    mode: 'single',
    passId: overrides.passId ?? 'pass-test',
    repoPath: SAMPLE_REPO,
    repoDisplay: 'examples/rotting-service',
    runsDir: join(dir, 'runs'),
    workRoot: join(dir, 'work'),
    model: 'scripted',
    maxFixes: 2,
    tirionBin: null,
    tirionTimeoutMs: 5000,
    testTimeoutMs: 30000,
    requireSonar: false,
    sonarBranch: 'main',
    allowScripted: true,
    ...overrides
  };
}

test('a full scripted pass applies safe fixes, gates them and commits a local branch', async () => {
  const dir = tempDir('pass-full-');
  try {
    const result = await runPass(passOptions(dir, { passId: 'pass-full' }));
    assert.equal(result.status, 'succeeded');
    assert.equal(result.resumed, false);
    const pass = result.passResult;
    assert.equal(pass.passId, 'pass-full');
    assert.equal(pass.model.spec, 'scripted');
    assert.equal(pass.scan.count, 8);
    assert.equal(pass.apply.appliedCount, 2);
    assert.equal(pass.apply.appliedTotal, 2);
    assert.equal(pass.apply.deferred.length, 2);
    assert.equal(pass.apply.needsHuman.length, 4);
    assert.equal(pass.apply.knownSkipped.length, 0);
    assert.equal(pass.apply.tirion.attempted, false);
    assert.equal(pass.verify.tests.ran, true);
    assert.equal(pass.verify.tests.ok, true);
    assert.equal(pass.verify.gate.status, 'passed_tests_only');
    assert.equal(pass.verify.gate.promoted, true);
    assert.equal(pass.verify.changeSet.changed, true);
    assert.match(pass.verify.changeSet.branch, /^nightcrew\/pass-full$/);
    assert.deepEqual(pass.apply.appliedByItem, {
      'script-drift:README.md:demo': 1,
      'broken-anchor:README.md:CHANGELOG.md#v120': 1
    });
    assert.equal(pass.ledger.scans, 1);
    assert.equal(pass.ledger.modelCallsByAgent.triage, 1);
    assert.equal(pass.ledger.modelCallsByAgent.chronicler, 1);
    assert.match(pass.report.text, /Reviewed 8 findings/);
    assert.ok(existsSync(join(result.paths.passDir, 'pass.json')));
    assert.ok(existsSync(join(result.paths.passDir, 'note.md')));
    assert.ok(existsSync(join(result.paths.passDir, 'changes.patch')));
    assert.ok(existsSync(join(result.paths.passDir, 'checkpoint.json')));
    assert.ok(existsSync(join(result.paths.passDir, 'journal.json')));
    const note = readFileSync(join(result.paths.passDir, 'note.md'), 'utf8');
    assert.match(note, /# Pass 1 — pass-full/);
    assert.match(note, /model: `scripted \(offline scripted provider\)`/);
    assert.match(note, /sonar: not verified/);
    assert.match(note, /gate: passed_tests_only/);
    const log = readFileSync(join(result.paths.passDir, 'pass.log'), 'utf8');
    assert.match(log, /pass pass-full started/);
    assert.match(log, /checkpoint · after_superstep @ superstep 3/);
    assert.match(log, /pass pass-full succeeded/);
    const workReadme = readFileSync(join(dir, 'work', 'passes', 'pass-full', 'repo', 'README.md'), 'utf8');
    assert.match(workReadme, /npm run demo:local/);
    assert.match(workReadme, /CHANGELOG\.md#120/);
    const sourceReadme = readFileSync(join(SAMPLE_REPO, 'README.md'), 'utf8');
    assert.match(sourceReadme, /npm run demo\n/);

    const finished = await runPass(passOptions(dir, { passId: 'pass-full' }));
    assert.equal(finished.status, 'already-finished');
    assert.equal(finished.passResult.passId, 'pass-full');

    const finalised = finalizeSinglePass({ cwd: process.cwd(), passDir: result.paths.passDir });
    assert.ok(existsSync(finalised.dashboard));
    assert.ok(existsSync(finalised.reportMd));
    const html = readFileSync(finalised.dashboard, 'utf8');
    assert.match(html, /While you were asleep/);
    assert.match(html, /Rules of the night/);
    assert.match(html, /Do this first/);
    const markdown = readFileSync(finalised.reportMd, 'utf8');
    assert.match(markdown, /\*\*TL;DR\*\*/);
    assert.match(markdown, /## Rules of the night/);
  } finally {
    cleanup(dir);
  }
});

test('a pass with failing target tests holds the change set back', async () => {
  const dir = tempDir('pass-fail-');
  try {
    const target = join(dir, 'target');
    writeTree(target, {
      'package.json': JSON.stringify({ scripts: { 'demo:local': 'x', test: 'node -e "process.exit(1)"' } }),
      'README.md': '```bash\nnpm run demo\nnpm run serve\n```\n'
    });
    const result = await runPass(passOptions(dir, { passId: 'pass-fail', repoPath: target, repoDisplay: 'target' }));
    assert.equal(result.status, 'succeeded');
    const pass = result.passResult;
    assert.equal(pass.apply.appliedTotal, 1);
    assert.equal(pass.verify.tests.ok, false);
    assert.equal(pass.verify.gate.status, 'failed');
    assert.equal(pass.verify.gate.promoted, false);
    assert.equal(pass.verify.changeSet.changed, false);
    assert.ok(existsSync(join(result.paths.passDir, 'changes.patch')) === false);
    const ledger = readFileSync(join(result.paths.passDir, 'effects.jsonl'), 'utf8');
    assert.match(ledger, /changeset.held/);
    const data = buildReportData({ id: 'pass-fail', title: 'Single pass', mode: 'single', startedAt: 1, finishedAt: 2, passes: [pass], model: { spec: 'scripted', live: false } });
    assert.equal(data.gates.gateStatus, 'failed');
    assert.match(renderMorningReportMarkdown(data), /Gate result \| failed/);
  } finally {
    cleanup(dir);
  }
});

test('a failed checkpoint stops instead of re-running', async () => {
  const dir = tempDir('pass-failedcp-');
  try {
    const opts = passOptions(dir, { passId: 'pass-dead' });
    const first = await runPass(opts);
    assert.equal(first.status, 'succeeded');
    const checkpointFile = join(first.paths.passDir, 'checkpoint.json');
    const saved = JSON.parse(readFileSync(checkpointFile, 'utf8'));
    saved.checkpoint.phase = 'failed';
    writeFileSync(checkpointFile, JSON.stringify(saved));
    const second = await runPass(opts);
    assert.equal(second.status, 'failed');
    assert.match(second.error, /failed checkpoint/);
  } finally {
    cleanup(dir);
  }
});

test('memory makes later passes skip known needs-human findings', async () => {
  const dir = tempDir('pass-shift-');
  try {
    const shared = {
      mode: 'shift',
      shiftId: 's-memory',
      runsDir: join(dir, 'runs'),
      workRoot: join(dir, 'work'),
      model: 'scripted',
      maxFixes: 2,
      tirionBin: null,
      env: quietEnv()
    };
    const pass1 = await runPass({ cwd: process.cwd(), ...shared, passId: 'pass-001', passNumber: 1, repoPath: SAMPLE_REPO, repoDisplay: 'examples/rotting-service' });
    assert.equal(pass1.status, 'succeeded');
    assert.equal(pass1.passResult.apply.appliedTotal, 2);
    assert.equal(pass1.passResult.apply.needsHuman.length, 4);

    const pass2 = await runPass({ cwd: process.cwd(), ...shared, passId: 'pass-002', passNumber: 2, repoPath: SAMPLE_REPO, repoDisplay: 'examples/rotting-service', freshWorkCopy: false });
    assert.equal(pass2.status, 'succeeded');
    const p2 = pass2.passResult;
    assert.equal(p2.scan.count, 6);
    assert.equal(p2.apply.knownSkipped.length, 4);
    assert.equal(p2.apply.needsHuman.length, 1);
    assert.equal(p2.apply.needsHuman[0].id, 'doc-flag-drift:src/server.js:--port');
    assert.match(p2.apply.needsHuman[0].reason, /Tirion binary not available/);
    assert.equal(p2.apply.processed.length, 2);
    assert.deepEqual(p2.apply.processed.map((item) => item.status), ['applied', 'unavailable']);
    assert.equal(p2.apply.appliedTotal, 1);
    assert.equal(p2.verify.gate.promoted, true);

    const pass3 = await runPass({ cwd: process.cwd(), ...shared, passId: 'pass-003', passNumber: 3, repoPath: SAMPLE_REPO, repoDisplay: 'examples/rotting-service', freshWorkCopy: false });
    const p3 = pass3.passResult;
    assert.equal(p3.scan.count, 5);
    assert.equal(p3.apply.knownSkipped.length, 5);
    assert.equal(p3.apply.processed.length, 0);
    assert.equal(p3.apply.appliedTotal, 0);
    assert.equal(p3.verify.gate.promoted, false);
  } finally {
    cleanup(dir);
  }
});

test('Tirion path: a fake Tirion fix is verified, a no-change and a failure are recorded honestly', async () => {
  const dir = tempDir('pass-tirion-');
  try {
    const target = join(dir, 'target');
    writeTree(target, {
      'package.json': JSON.stringify({ scripts: { test: 'node --test "test/**/*.test.js"' } }),
      'README.md': '# Tiny\n\n```bash\nnode src/app.js --port 8080\n```\n',
      'src/app.js': 'export const answer = 42;\n',
      'test/app.test.js': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { answer } from '../src/app.js';\ntest('answer', () => assert.equal(answer, 42));\n"
    });
    const okBin = makeFakeBin(
      dir,
      'tirion-ok',
      `import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--version')) { process.stdout.write('tirion 0.2.0-fake\\n'); process.exit(0); }
const repo = args[args.indexOf('--cd') + 1];
appendFileSync(repo + '/src/app.js', '\\nexport function parsePort(argv) { const at = argv.indexOf("--port"); return at === -1 ? 0 : Number(argv[at + 1]); }\\n');
process.stdout.write(JSON.stringify({ outcome: 'completed', final_text: 'Added --port handling.', session_id: 'ses_ok_1', usage: { cost: 0.01 } }));`
    );
    const okResult = await runPass(passOptions(dir, { passId: 'pass-tirion-ok', repoPath: target, repoDisplay: 'target', maxFixes: 2, tirionBin: okBin }));
    assert.equal(okResult.status, 'succeeded');
    const okPass = okResult.passResult;
    assert.equal(okPass.scan.count, 1);
    assert.equal(okPass.apply.tirion.attempted, true);
    assert.equal(okPass.apply.tirion.status, 'completed');
    assert.equal(okPass.apply.tirion.sessionId, 'ses_ok_1');
    assert.equal(okPass.apply.processed[0].action, 'tirion');
    assert.equal(okPass.apply.processed[0].status, 'applied');
    assert.equal(okPass.apply.appliedTotal, 1);
    assert.equal(okPass.verify.gate.promoted, true);
    const okData = buildReportData({ id: 'x', startedAt: 1, finishedAt: 2, passes: [okPass], model: { spec: 'scripted', live: false } });
    assert.equal(okData.fixed[0].fixedBy, 'tirion');
    assert.equal(okData.tirion.sessions[0].sessionId, 'ses_ok_1');
    assert.match(renderMorningReportMarkdown(okData), /Tirion session `ses_ok_1`/);

    const noopBin = makeFakeBin(dir, 'tirion-noop', `if (process.argv.includes('--version')) { console.log('tirion 0.2.0-fake'); process.exit(0); } process.stdout.write(JSON.stringify({ outcome: 'completed', session_id: 'ses_noop' }));`);
    const noopResult = await runPass(passOptions(dir, { passId: 'pass-tirion-noop', repoPath: target, repoDisplay: 'target', maxFixes: 2, tirionBin: noopBin }));
    const noopPass = noopResult.passResult;
    assert.equal(noopPass.apply.processed[0].status, 'no-change');
    assert.equal(noopPass.apply.needsHuman.length, 1);
    assert.match(noopPass.apply.needsHuman[0].reason, /Tirion finished but the finding remains/);
    assert.equal(noopPass.apply.appliedTotal, 0);
    assert.equal(noopPass.verify.gate.promoted, false);

    const failBin = makeFakeBin(dir, 'tirion-bad', `if (process.argv.includes('--version')) { console.log('tirion 0.2.0-fake'); process.exit(0); } process.stderr.write('boom'); process.exit(1);`);
    const failResult = await runPass(passOptions(dir, { passId: 'pass-tirion-bad', repoPath: target, repoDisplay: 'target', maxFixes: 2, tirionBin: failBin }));
    const failPass = failResult.passResult;
    assert.equal(failPass.apply.tirion.status, 'failed');
    assert.equal(failPass.apply.processed[0].status, 'failed');
    assert.equal(failPass.apply.needsHuman.length, 1);
    const failLedger = readFileSync(join(failResult.paths.passDir, 'effects.jsonl'), 'utf8');
    assert.match(failLedger, /tirion\.failed/);
  } finally {
    cleanup(dir);
  }
});

test('report data tolerates empty passes and live model providers, and recovery builder summarises a restart', () => {
  const empty = buildReportData({ id: 'empty', startedAt: 0, finishedAt: 1000, passes: [], model: { spec: 'ollama:qwen2.5:3b', live: true } });
  assert.equal(empty.counts.findings, 0);
  assert.equal(empty.passes.length, 0);
  assert.match(empty.tldr, /Nothing to fix/);
  assert.match(renderMorningReportMarkdown(empty), /No interruption was recorded/);
  assert.equal(empty.model.live, true);

  const dir = tempDir('recovery-');
  try {
    const historyFile = join(dir, 'history.jsonl');
    const eventsFile = join(dir, 'events.jsonl');
    const effectsFile = join(dir, 'effects.jsonl');
    const history = [
      { ts: 100, workflowRunId: 'run-1', phase: 'after_superstep', superstep: 3, completed: ['input', 'scan', 'sonar', 'triage'], next: ['apply'] },
      { ts: 200, workflowRunId: 'run-2', phase: 'after_superstep', superstep: 4, completed: ['input', 'scan', 'sonar', 'triage', 'apply'], next: ['verify'] }
    ];
    const events = [
      { kind: 'workflow.started', runId: 'run-1' },
      { kind: 'workflow.step.started', nodeId: 'scan' },
      { kind: 'workflow.started', runId: 'run-2' },
      { kind: 'workflow.step.started', nodeId: 'apply' },
      { kind: 'workflow.step.started', nodeId: 'verify' },
      { kind: 'workflow.step.started', nodeId: 'apply' }
    ];
    const effects = [
      { type: 'tool.scan', itemId: undefined },
      { type: 'fix.applied', itemId: 'a' },
      { type: 'fix.applied', itemId: 'b' }
    ];
    writeTree(dir, {
      'history.jsonl': history.map((line) => JSON.stringify(line)).join('\n'),
      'events.jsonl': events.map((line) => JSON.stringify(line)).join('\n'),
      'effects.jsonl': effects.map((line) => JSON.stringify(line)).join('\n')
    });
    const recovery = buildRecovery({
      checkpoint: { phase: 'after_superstep', superstep: 3, completedNodeIds: ['input', 'scan', 'sonar', 'triage'], nextNodeIds: ['apply'] },
      resumedAt: 500,
      historyFile,
      eventsFile,
      effectsFile,
      resumedRunId: 'run-2'
    });
    assert.equal(recovery.resumed, true);
    assert.deepEqual(recovery.reusedSteps, ['input', 'scan', 'sonar', 'triage']);
    assert.deepEqual(recovery.ranAfterResume, ['apply', 'verify']);
    assert.equal(recovery.lastCheckpointAt, 100);
    assert.equal(recovery.resumedRuns, 2);
    assert.equal(recovery.proof.scans, 1);
    assert.equal(recovery.proof.appliedFixes, 2);
  } finally {
    cleanup(dir);
  }
});

test('model provider factory and agent specs', () => {
  const scripted = createModelProvider({ modelSpec: 'scripted' });
  assert.equal(scripted.spec, 'scripted');
  assert.equal(scripted.live, false);
  assert.equal(scripted.provider.id, 'scripted');

  const live = createModelProvider({ modelSpec: 'ollama:qwen2.5:3b' });
  assert.equal(live.live, true);
  assert.equal(live.spec, 'ollama:qwen2.5:3b');
  assert.equal(live.provider.id, 'ollama:qwen2.5:3b');

  const triage = triageAgentSpec(live.provider);
  assert.equal(triage.id, 'triage');
  assert.deepEqual(triage.tools, []);
  const chronicler = chroniclerSpec(live.provider);
  assert.equal(chronicler.id, 'chronicler');
  assert.match(chroniclerPromptTemplate(), /\[\[CHRONICLER\]\]/);
  assert.match(chroniclerPromptTemplate(), /\{\{nodes\.verify\.content\.reportFactsJson\}\}/);
  assert.ok(chronicler.instructions.includes(CHRONICLER_RULES[0]));
});
