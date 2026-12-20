import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFakeClock } from '../src/clock.js';
import { runCli } from '../src/cli.js';
import { cleanup, captureIo, quietEnv, ROOT, tempDir } from './helpers.js';

test('help, version and unknown commands', async () => {
  const io = captureIo();
  assert.equal(await runCli(['help'], { stdout: io.stdout, stderr: io.stderr, env: quietEnv(), cwd: ROOT }), 0);
  assert.match(io.text(), /an overnight crew that fixes repo rot/);
  assert.match(io.text(), /demo crash/);
  assert.equal(await runCli([], { stdout: io.stdout, stderr: io.stderr, env: quietEnv(), cwd: ROOT }), 0);
  assert.match(io.text(), /Common options/);

  const versionIo = captureIo();
  assert.equal(await runCli(['--version'], { stdout: versionIo.stdout, stderr: versionIo.stderr, env: quietEnv(), cwd: ROOT }), 0);
  assert.equal(versionIo.text().trim(), '0.1.0');

  const badIo = captureIo();
  assert.equal(await runCli(['frobnicate'], { stdout: badIo.stdout, stderr: badIo.stderr, env: quietEnv(), cwd: ROOT }), 2);
  assert.match(badIo.errorText(), /Unknown command: frobnicate/);
});

test('scan prints the table or JSON and rejects missing repos', async () => {
  const io = captureIo();
  assert.equal(await runCli(['scan', '--repo', 'examples/rotting-service'], { stdout: io.stdout, stderr: io.stderr, env: quietEnv(), cwd: ROOT }), 0);
  assert.match(io.text(), /SCAN examples\/rotting-service · 8 finding\(s\)/);
  assert.match(io.text(), /script-drift:README\.md:demo/);

  const jsonIo = captureIo();
  assert.equal(await runCli(['scan', '--repo', 'examples/rotting-service', '--json'], { stdout: jsonIo.stdout, stderr: jsonIo.stderr, env: quietEnv(), cwd: ROOT }), 0);
  const parsed = JSON.parse(jsonIo.text());
  assert.equal(parsed.repo, 'examples/rotting-service');
  assert.equal(parsed.findings.length, 8);

  const cleanDir = tempDir('cli-clean-');
  try {
    const cleanIo = captureIo();
    assert.equal(await runCli(['scan', '--repo', cleanDir], { stdout: cleanIo.stdout, stderr: cleanIo.stderr, env: quietEnv(), cwd: ROOT }), 0);
    assert.match(cleanIo.text(), /Nothing to report/);
  } finally {
    cleanup(cleanDir);
  }

  const missingIo = captureIo();
  assert.equal(await runCli(['scan', '--repo', 'nope/missing'], { stdout: missingIo.stdout, stderr: missingIo.stderr, env: quietEnv(), cwd: ROOT }), 2);
  assert.match(missingIo.errorText(), /Repository not found/);
});

test('pass, report, dashboard and resume through the CLI', async () => {
  const dir = tempDir('cli-pass-');
  try {
    const runsDir = join(dir, 'runs');
    const workRoot = join(dir, 'work');
    const io = captureIo();
    const code = await runCli(
      ['pass', '--repo', 'examples/rotting-service', '--id', 'cli-pass', '--runs-dir', runsDir, '--work-root', workRoot, '--model', 'scripted', '--tirion', 'none', '--max-fixes', '2'],
      { stdout: io.stdout, stderr: io.stderr, env: quietEnv(), cwd: ROOT }
    );
    assert.equal(code, 0, io.errorText());
    assert.match(io.text(), /NIGHTCREW pass cli-pass/);
    assert.match(io.text(), /PASS SUMMARY/);
    assert.match(io.text(), /2 fix\(es\)/);
    assert.match(io.text(), /tests\s+PASS \(3 passed\)/);
    assert.match(io.text(), /gate\s+passed_tests_only/);
    assert.match(io.text(), /change set\s+nightcrew\/cli-pass @/);
    assert.equal(existsSync(join(runsDir, 'cli-pass', 'dashboard.html')), true);

    const reportIo = captureIo();
    assert.equal(await runCli(['report', '--id', 'cli-pass', '--runs-dir', runsDir], { stdout: reportIo.stdout, stderr: reportIo.stderr, env: quietEnv(), cwd: ROOT }), 0);
    assert.match(reportIo.text(), /# Nightcrew morning report — cli-pass/);

    const jsonIo = captureIo();
    assert.equal(await runCli(['report', '--dir', join(runsDir, 'cli-pass'), '--json'], { stdout: jsonIo.stdout, stderr: jsonIo.stderr, env: quietEnv(), cwd: ROOT }), 0);
    assert.equal(JSON.parse(jsonIo.text()).id, 'cli-pass');

    const dashIo = captureIo();
    assert.equal(await runCli(['dashboard', '--dir', join(runsDir, 'cli-pass')], { stdout: dashIo.stdout, stderr: dashIo.stderr, env: quietEnv(), cwd: ROOT }), 0);
    assert.match(dashIo.text().trim(), /dashboard\.html$/);

    const resumeIo = captureIo();
    assert.equal(await runCli(['resume', '--id', 'cli-pass', '--runs-dir', runsDir, '--work-root', workRoot], { stdout: resumeIo.stdout, stderr: resumeIo.stderr, env: quietEnv(), cwd: ROOT }), 0);
    assert.match(resumeIo.text(), /was already finished; report refreshed/);

    const noIdIo = captureIo();
    assert.equal(await runCli(['resume'], { stdout: noIdIo.stdout, stderr: noIdIo.stderr, env: quietEnv(), cwd: ROOT }), 2);
    assert.match(noIdIo.errorText(), /needs --id/);

    const missingReportIo = captureIo();
    assert.equal(await runCli(['report', '--dir', join(runsDir, 'nothing')], { stdout: missingReportIo.stdout, stderr: missingReportIo.stderr, env: quietEnv(), cwd: ROOT }), 1);
    assert.match(missingReportIo.errorText(), /No morning-report\.md/);

    const missingJsonIo = captureIo();
    assert.equal(await runCli(['report', '--dir', join(runsDir, 'nothing'), '--json'], { stdout: missingJsonIo.stdout, stderr: missingJsonIo.stderr, env: quietEnv(), cwd: ROOT }), 1);
    assert.match(missingJsonIo.errorText(), /No morning-report\.json/);

    const missingDashIo = captureIo();
    assert.equal(await runCli(['dashboard', '--dir', join(runsDir, 'nothing')], { stdout: missingDashIo.stdout, stderr: missingDashIo.stderr, env: quietEnv(), cwd: ROOT }), 1);
    assert.match(missingDashIo.errorText(), /No dashboard\.html/);

    const noReportArgIo = captureIo();
    assert.equal(await runCli(['report'], { stdout: noReportArgIo.stdout, stderr: noReportArgIo.stderr, env: quietEnv(), cwd: ROOT }), 2);
    assert.match(noReportArgIo.errorText(), /report needs/);

    const noDashArgIo = captureIo();
    assert.equal(await runCli(['dashboard'], { stdout: noDashArgIo.stdout, stderr: noDashArgIo.stderr, env: quietEnv(), cwd: ROOT }), 2);
    assert.match(noDashArgIo.errorText(), /dashboard needs/);
  } finally {
    cleanup(dir);
  }
});

test('doctor reports the environment and rejects a missing repo row', async () => {
  const io = captureIo();
  const code = await runCli(['doctor'], { stdout: io.stdout, stderr: io.stderr, env: quietEnv(), cwd: ROOT });
  assert.equal(code, 0);
  assert.match(io.text(), /NIGHTCREW doctor/);
  assert.match(io.text(), /Node\.js/);
  assert.match(io.text(), /@future-agi\/omega-core/);
  assert.match(io.text(), /Tirion/);
  assert.match(io.text(), /SonarQube Cloud/);
  assert.match(io.text(), /Model/);
  assert.match(io.text(), /Target repo/);

  const missingIo = captureIo();
  const withTirion = await runCli(['doctor', '--repo', 'nope/missing'], { stdout: missingIo.stdout, stderr: missingIo.stderr, env: quietEnv({ SONAR_TOKEN: 't', SONAR_PROJECT_KEY: 'p' }), cwd: ROOT });
  assert.equal(withTirion, 0);
  assert.match(missingIo.text(), /not found/);
  assert.match(missingIo.text(), /project p/);
});

test('shift refuses a scripted model unless offline-ok, then runs and reports', async () => {
  const dir = tempDir('cli-shift-');
  try {
    const runsDir = join(dir, 'runs');
    const workRoot = join(dir, 'work');
    const clock = createFakeClock(Date.parse('2026-12-21T00:00:00Z'));
    const refusedIo = captureIo();
    const refused = await runCli(
      ['shift', '--repo', 'examples/rotting-service', '--id', 'cli-shift', '--minutes', '0.03', '--every-min', '0.01', '--heartbeat-sec', '0.5', '--runs-dir', runsDir, '--work-root', workRoot],
      { stdout: refusedIo.stdout, stderr: refusedIo.stderr, env: quietEnv(), cwd: ROOT, clock }
    );
    assert.equal(refused, 2);
    assert.match(refusedIo.errorText(), /needs a real model/);

    const missingRepoIo = captureIo();
    const missingRepo = await runCli(
      ['shift', '--repo', 'nope/missing', '--minutes', '0.01', '--model', 'ollama:qwen2.5:3b', '--runs-dir', runsDir, '--work-root', workRoot],
      { stdout: missingRepoIo.stdout, stderr: missingRepoIo.stderr, env: quietEnv({ NIGHTCREW_NO_SIGNAL_HANDLERS: '1' }), cwd: ROOT, clock }
    );
    assert.equal(missingRepo, 2);
    assert.match(missingRepoIo.errorText(), /Repository not found/);

    const io = captureIo();
    const code = await runCli(
      ['shift', '--repo', 'examples/rotting-service', '--id', 'cli-shift', '--minutes', '0.03', '--every-min', '0.01', '--heartbeat-sec', '0.5', '--max-fixes', '2', '--model', 'scripted', '--offline-ok', '--tirion', 'none', '--runs-dir', runsDir, '--work-root', workRoot],
      { stdout: io.stdout, stderr: io.stderr, env: quietEnv({ NIGHTCREW_NO_SIGNAL_HANDLERS: '1' }), cwd: ROOT, clock }
    );
    assert.equal(code, 0, io.errorText());
    assert.match(io.text(), /NIGHTCREW shift cli-shift/);
    assert.match(io.text(), /SHIFT SUMMARY/);
    assert.ok(io.text().includes('pass(es)'));
    assert.ok(io.text().includes('dashboard.html'));
    assert.ok(io.text().includes('morning-report.md'));
    const log = readFileSync(join(runsDir, 'cli-shift.log'), 'utf8');
    assert.match(log, /shift cli-shift started/);
    assert.match(log, /shift cli-shift COMPLETED/);
    assert.equal(JSON.parse(readFileSync(join(runsDir, 'cli-shift', 'morning-report.json'), 'utf8')).id, 'cli-shift');

    const againIo = captureIo();
    const again = await runCli(
      ['shift', '--repo', 'examples/rotting-service', '--id', 'cli-shift', '--minutes', '0.03', '--every-min', '0.01', '--heartbeat-sec', '0.5', '--model', 'scripted', '--offline-ok', '--runs-dir', runsDir, '--work-root', workRoot],
      { stdout: againIo.stdout, stderr: againIo.stderr, env: quietEnv({ NIGHTCREW_NO_SIGNAL_HANDLERS: '1' }), cwd: ROOT, clock }
    );
    assert.equal(again, 0);
    assert.match(againIo.text(), /is already completed/);
  } finally {
    cleanup(dir);
  }
});

test('cli errors are reported without a stack trace', async () => {
  const dir = tempDir('cli-err-');
  try {
    const io = captureIo();
    const code = await runCli(
      ['pass', '--id', 'x', '--repo', 'nope/missing', '--runs-dir', join(dir, 'runs'), '--work-root', join(dir, 'work')],
      { stdout: io.stdout, stderr: io.stderr, env: quietEnv(), cwd: ROOT }
    );
    assert.equal(code, 1);
    assert.match(io.errorText(), /nightcrew pass failed/);
  } finally {
    cleanup(dir);
  }
});
