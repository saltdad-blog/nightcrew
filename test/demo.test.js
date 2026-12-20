import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runCrashDrill } from '../src/demo.js';
import { cleanup, captureIo, quietEnv, ROOT, tempDir } from './helpers.js';
import { runCli } from '../src/cli.js';

test('the pull-the-plug drill kills a real child, resumes and proves zero loss', async () => {
  const dir = tempDir('demo-');
  try {
    const result = await runCrashDrill({
      cwd: ROOT,
      env: quietEnv({ NIGHTCREW_NO_SIGNAL_HANDLERS: '1' }),
      holdMs: 30000,
      timeoutMs: 60000,
      runsDir: join(dir, 'runs'),
      workRoot: join(dir, 'work'),
      repo: 'examples/rotting-service',
      binPath: join(ROOT, 'src', 'bin.js')
    });
    assert.equal(result.ok, true, JSON.stringify(result.assertions?.filter((item) => !item.ok)));
    assert.equal(result.assertions.every((item) => item.ok), true);
    assert.equal(result.killed.signal, 'SIGKILL');
    assert.equal(result.killed.checkpoint.phase, 'after_superstep');
    assert.deepEqual(result.killed.checkpoint.nextNodeIds, ['apply']);
    assert.equal(result.resumed.checkpoint.phase, 'after_superstep');
    assert.equal(result.resumed.checkpoint.superstep, 3);
    assert.deepEqual(result.resumed.reusedSteps, ['input', 'scan', 'sonar', 'triage']);
    assert.deepEqual(result.resumed.ranAfterResume, ['apply', 'verify', 'chronicler', 'publish', 'final']);
    assert.equal(result.resumed.killedSignal, 'SIGKILL');
    assert.equal(result.resumed.proof.scans, 1);
    assert.equal(result.resumed.proof.appliedFixes, 2);
    assert.equal(result.resumed.proof.skippedAlreadyFixed, 1);
    assert.deepEqual(result.resumed.proof.modelCallsByAgent, { triage: 1, chronicler: 1 });
    assert.equal(result.data.counts.fixed, 2);
    assert.equal(result.data.counts.interruptedPasses, 1);
    assert.ok(existsSync(result.dashboard));
    assert.ok(existsSync(result.reportMd));

    const html = readFileSync(result.dashboard, 'utf8');
    assert.match(html, /The 3 a\.m\. test/);
    assert.match(html, /class="step resumed"/);
    assert.match(html, /0 lost · 0 duplicate edits/);
    assert.match(html, /class="step done"[^>]*><span class="dot"><\/span>scan/);

    const report = readFileSync(result.reportMd, 'utf8');
    assert.match(report, /One pass was killed mid-step and resumed/);
    assert.match(report, /ran after resume: \[apply, verify, chronicler, publish, final\]/);

    const log = readFileSync(join(result.passDir, 'pass.log'), 'utf8');
    assert.match(log, /DRIVER: pid \d+ killed with SIGKILL during step 'apply'/);
    assert.match(log, /RESUMED from checkpoint: after_superstep @ superstep 3/);
    assert.match(log, /recovered · reused \[input, scan, sonar, triage\]/);
    const indexKill = log.indexOf('killed with SIGKILL');
    const indexResume = log.indexOf('RESUMED from checkpoint');
    assert.ok(indexKill !== -1 && indexResume > indexKill);
  } finally {
    cleanup(dir);
  }
});

test('the drill command renders the autopsy block and supports --json', async () => {
  const dir = tempDir('demo-cli-');
  try {
    const io = captureIo();
    const code = await runCli(
      ['demo', 'crash', '--runs-dir', join(dir, 'runs'), '--work-root', join(dir, 'work')],
      { stdout: io.stdout, stderr: io.stderr, env: quietEnv({ NIGHTCREW_NO_SIGNAL_HANDLERS: '1' }), cwd: ROOT }
    );
    assert.equal(code, 0, io.errorText());
    assert.match(io.text(), /THE 3 A\.M\. TEST/);
    assert.match(io.text(), /time of death/);
    assert.match(io.text(), /survived intact/);
    assert.match(io.text(), /work lost/);
    assert.match(io.text(), /checks\s+13\/13 passed/);
    assert.match(io.text(), /RESULT: killed mid-step, restarted, 0 work lost, 0 duplicate edits\./);

    const jsonIo = captureIo();
    const jsonCode = await runCli(
      ['demo', 'crash', '--json', '--runs-dir', join(dir, 'runs'), '--work-root', join(dir, 'work')],
      { stdout: jsonIo.stdout, stderr: jsonIo.stderr, env: quietEnv({ NIGHTCREW_NO_SIGNAL_HANDLERS: '1' }), cwd: ROOT }
    );
    assert.equal(jsonCode, 0);
    const parsed = JSON.parse(jsonIo.text());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.assertions.length, 13);
  } finally {
    cleanup(dir);
  }
});
