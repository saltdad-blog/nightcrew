import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createSystemClock } from './clock.js';
import { describeCheckpoint } from './checkpoint.js';
import { finalizeSinglePass } from './finalize.js';
import { summariseLedger } from './ledger.js';
import { createShiftLog } from './log.js';
import { ensureDir, readJsonFile, truncate, writeJsonFile } from './util.js';

function drillIdFor(nowMs, runsAbs) {
  const iso = new Date(nowMs).toISOString();
  const base = `drill-${iso.slice(0, 10).replaceAll('-', '')}-${iso.slice(11, 19).replaceAll(':', '')}`;
  let id = base;
  let suffix = 1;
  while (existsSync(join(runsAbs, id))) {
    suffix += 1;
    id = `${base}-${suffix}`;
  }
  return id;
}

function spawnChild(args, { cwd, env }) {
  return spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
}

function waitForExit(child) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve({ ...result, stdout, stderr });
    };
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < 65536) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 65536) stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => done({ code: null, signal: null, error }));
    child.on('close', (code, signal) => done({ code, signal }));
  });
}

async function waitForMarker(markerFile, exitPromise, timeoutMs) {
  const started = Date.now();
  let exited = null;
  exitPromise.then((result) => {
    exited = result;
  });
  while (Date.now() - started < timeoutMs) {
    if (existsSync(markerFile)) return { ok: true };
    if (exited) {
      return {
        ok: false,
        reason: `child exited before the drill marker (code ${exited.code}, signal ${exited.signal}): ${truncate(exited.stderr, 400)}`
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return { ok: false, reason: 'timed out waiting for the drill hold marker' };
}

function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/**
 * The pull-the-plug drill: start a real pass in a child process, wait until it parks
 * inside the `apply` step (after the first edit, before the second), send SIGKILL,
 * then resume in a new process and verify nothing was repeated or lost.
 */
export async function runCrashDrill({
  cwd,
  env = process.env,
  holdMs = 30000,
  timeoutMs = 90000,
  runsDir = 'runs/drills',
  workRoot = '.nightcrew/drills',
  repo = 'examples/rotting-service',
  binPath = join(cwd, 'src', 'bin.js')
}) {
  const runsAbs = resolve(cwd, runsDir);
  ensureDir(runsAbs);
  const passId = drillIdFor(Date.now(), runsAbs);
  const passDir = join(runsAbs, passId);
  const childEnv = { ...env, NIGHTCREW_NO_SIGNAL_HANDLERS: '1' };
  const common = ['--repo', repo, '--id', passId, '--runs-dir', runsDir, '--work-root', workRoot, '--model', 'scripted', '--max-fixes', '2', '--tirion', 'none', '--offline-ok'];

  const child1 = spawnChild([binPath, 'pass', ...common, '--drill-hold-ms', String(holdMs)], { cwd, env: childEnv });
  const exit1 = waitForExit(child1);
  const markerFile = join(passDir, 'inflight.json');
  const markerWait = await waitForMarker(markerFile, exit1, timeoutMs);
  if (!markerWait.ok) {
    child1.kill('SIGKILL');
    return { ok: false, error: markerWait.reason, passId };
  }
  const killedAt = Date.now();
  child1.kill('SIGKILL');
  const exitInfo = await exit1;
  rmSync(markerFile, { force: true });

  const checkpointFile = join(passDir, 'checkpoint.json');
  const saved = readJsonFile(checkpointFile, null);
  const savedCheckpoint = saved?.checkpoint ?? null;
  const effectsFile = join(passDir, 'effects.jsonl');
  const effectsBeforeKill = summariseLedger(effectsFile);

  const log = createShiftLog({
    jsonlPath: join(passDir, 'pass.jsonl'),
    textPath: join(passDir, 'pass.log'),
    shiftId: passId,
    clock: createSystemClock(),
    mirror: null
  });
  log.event(
    'drill.killed',
    {
      pid: child1.pid,
      signal: exitInfo.signal,
      step: 'apply',
      checkpoint: savedCheckpoint ? describeCheckpoint(savedCheckpoint) : null,
      effectsBeforeKill
    },
    `DRIVER: pid ${child1.pid} killed with ${exitInfo.signal} during step 'apply' · last saved checkpoint: ${describeCheckpoint(savedCheckpoint)}`
  );

  const child2 = spawnChild([binPath, 'resume', '--id', passId, '--runs-dir', runsDir, '--work-root', workRoot], { cwd, env: childEnv });
  const exit2 = waitForExit(child2);
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      child2.kill('SIGKILL');
      resolve({ code: null, signal: 'SIGKILL', timedOut: true, stdout: '', stderr: '' });
    }, timeoutMs);
  });
  const resumeInfo = await Promise.race([exit2, timeout]);
  clearTimeout(timer);

  const passResult = readJsonFile(join(passDir, 'pass.json'), null);
  const recovery = passResult?.recovery ?? null;
  const workRepo = resolve(cwd, workRoot, 'passes', passId, 'repo');
  const readmeAfter = readText(join(workRepo, 'README.md'));

  const assertions = [];
  const check = (name, ok, detail) => assertions.push({ name, ok: Boolean(ok), detail: String(detail ?? '') });
  check('child was killed with SIGKILL mid-step', exitInfo.signal === 'SIGKILL', `signal=${exitInfo.signal} code=${exitInfo.code}`);
  check(
    'saved checkpoint is resumable and points at apply',
    savedCheckpoint?.phase === 'after_superstep' && (savedCheckpoint?.nextNodeIds ?? []).includes('apply'),
    savedCheckpoint ? describeCheckpoint(savedCheckpoint) : 'no checkpoint'
  );
  check('resume process exited cleanly', resumeInfo.code === 0 && !resumeInfo.timedOut, `code=${resumeInfo.code} stderr=${truncate(resumeInfo.stderr, 160)}`);
  check('pass finished with recovery record', Boolean(recovery) && passResult?.verify?.gate?.promoted === true, recovery ? `ran after resume [${recovery.ranAfterResume.join(', ')}]` : 'no recovery record');
  if (recovery) {
    const reused = recovery.reusedSteps ?? [];
    const ranAfter = recovery.ranAfterResume ?? [];
    check('scan, sonar and triage were reused (not re-run)', ['input', 'scan', 'sonar', 'triage'].every((step) => reused.includes(step)) && !['scan', 'sonar', 'triage'].includes(ranAfter[0]), `reused [${reused.join(', ')}] · first after resume ${ranAfter[0]}`);
    check('resumed run continued at apply', ranAfter[0] === 'apply' && ['apply', 'verify', 'chronicler', 'publish', 'final'].every((step) => ranAfter.includes(step)), ranAfter.join(' → '));
    check('scan ran exactly once', recovery.proof.scans === 1, `scans=${recovery.proof.scans}`);
    check('triage model call ran exactly once', recovery.proof.modelCallsByAgent?.triage === 1, JSON.stringify(recovery.proof.modelCallsByAgent));
    check('chronicler ran once after resume', recovery.proof.modelCallsByAgent?.chronicler === 1, JSON.stringify(recovery.proof.modelCallsByAgent));
    const duplicateEdits = Object.values(recovery.proof.appliedByItem ?? {}).filter((count) => count > 1).length;
    check('no duplicate edits', duplicateEdits === 0 && recovery.proof.appliedFixes === passResult?.apply?.appliedTotal, `appliedByItem=${JSON.stringify(recovery.proof.appliedByItem)} total=${passResult?.apply?.appliedTotal}`);
    check('resumed apply skipped the edit made before the crash', recovery.proof.skippedAlreadyFixed >= 1, `already-fixed skips=${recovery.proof.skippedAlreadyFixed}`);
  }
  check('both recipe fixes are present in the working copy', readmeAfter.includes('npm run demo:local') && readmeAfter.includes('CHANGELOG.md#120'), readmeAfter.includes('npm run demo:local') ? 'README updated' : 'README missing fix');
  check('tests passed after resume', passResult?.verify?.tests?.ok === true, `passed=${passResult?.verify?.tests?.passed} failed=${passResult?.verify?.tests?.failed}`);

  if (passResult && recovery) {
    Object.assign(recovery, {
      killedAt,
      killedSignal: exitInfo.signal,
      killedPid: child1.pid,
      killedStep: 'apply',
      effectsBeforeKill,
      resumedPid: child2.pid
    });
    passResult.recovery = recovery;
    writeJsonFile(join(passDir, 'pass.json'), passResult);
  }

  const finalised = passResult
    ? finalizeSinglePass({ cwd, passDir })
    : { dashboard: null, reportMd: null, data: null };

  const ok = assertions.every((assertion) => assertion.ok);
  return {
    ok,
    passId,
    passDir,
    runsDir,
    dashboard: finalised.dashboard,
    reportMd: finalised.reportMd,
    data: finalised.data,
    killed: { pid: child1.pid, signal: exitInfo.signal, at: killedAt, checkpoint: savedCheckpoint },
    resumed: recovery,
    assertions,
    error: ok ? null : 'one or more drill assertions failed'
  };
}
