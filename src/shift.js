import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSystemClock } from './clock.js';
import { createShiftLog } from './log.js';
import { runPass } from './pass.js';
import { buildReportData, loadPassResults, writeReportFiles } from './report.js';
import { writeDashboard } from './dashboard.js';
import {
  ensureDir,
  formatDuration,
  isoAt,
  readJsonFile,
  tailLines,
  toAbsolute,
  toPosix,
  truncate,
  writeJsonFile
} from './util.js';

export function defaultShiftId(nowMs) {
  return `night-shift-${new Date(nowMs).toISOString().slice(0, 10).replaceAll('-', '')}`;
}

function testsWord(tests) {
  if (!tests.ran) return 'not run';
  return tests.ok ? 'PASS' : 'FAIL';
}

function nextPassTime(state) {
  return state.startedAt + state.passes.length * state.everyMs;
}

function saveState(state, stateFile, snapshotFile) {
  writeJsonFile(stateFile, state);
  if (snapshotFile) writeJsonFile(snapshotFile, state);
}

function newState(options, clock) {
  const startedAt = clock.now();
  return {
    shiftId: options.shiftId,
    repoPath: options.repoDisplay,
    repoAbs: options.repoAbs,
    startedAt,
    plannedEndAt: startedAt + options.durationMs,
    durationMs: options.durationMs,
    everyMs: options.everyMs,
    heartbeatMs: options.heartbeatMs,
    maxFixes: options.maxFixes,
    model: options.model,
    tirionBin: options.tirionBin ?? null,
    requireSonar: Boolean(options.requireSonar),
    status: 'running',
    passes: [],
    activePass: null,
    failures: [],
    interruptions: [],
    completedAt: null
  };
}

/**
 * Run a shift of `durationMs` with one pass every `everyMs`. The same function resumes
 * a shift: an unfinished `activePass` is continued from its checkpoint before the
 * schedule moves on, and completed passes are never run again.
 */
export async function runShift(input) {
  const cwd = input.cwd;
  const env = input.env ?? process.env;
  const clock = input.clock ?? createSystemClock();
  const runsDir = toAbsolute(cwd, input.runsDir ?? 'runs');
  const workRoot = toAbsolute(cwd, input.workRoot ?? '.nightcrew');
  const shiftId = input.shiftId;
  const shiftDir = join(runsDir, shiftId);
  const shiftWorkDir = join(workRoot, 'shifts', shiftId);
  const stateFile = join(shiftWorkDir, 'state.json');
  const snapshotFile = join(shiftDir, 'shift-state.json');
  ensureDir(shiftDir);
  ensureDir(shiftWorkDir);

  const previous = readJsonFile(stateFile, null);
  let state = previous ?? newState(input, clock);
  if (previous && state.status === 'completed') {
    return {
      status: 'already-completed',
      state,
      reportMd: join(shiftDir, 'morning-report.md'),
      dashboard: join(shiftDir, 'dashboard.html'),
      data: readJsonFile(join(shiftDir, 'morning-report.json'), null)
    };
  }

  const log = createShiftLog({
    jsonlPath: join(runsDir, `${shiftId}.jsonl`),
    textPath: join(runsDir, `${shiftId}.log`),
    shiftId,
    clock,
    mirror: input.mirror ?? null
  });

  if (input.onLogReady) input.onLogReady(log, state);

  let lastBeat = previous ? Math.floor((clock.now() - state.startedAt) / state.heartbeatMs) : -1;

  if (previous) {
    log.event(
      'shift.resumed',
      { shiftId, passesDone: state.passes.length, activePass: state.activePass?.passId ?? null, elapsedMs: clock.now() - state.startedAt },
      `shift ${shiftId} RESUMED · status=${state.status} · passes done ${state.passes.length} · active pass ${state.activePass?.passId ?? 'none'} · elapsed ${formatDuration(clock.now() - state.startedAt)} · window ends ${isoAt(state.plannedEndAt)}`
    );
  } else {
    log.event(
      'shift.started',
      {
        shiftId,
        repo: state.repoPath,
        model: state.model,
        durationMs: state.durationMs,
        everyMs: state.everyMs,
        heartbeatMs: state.heartbeatMs,
        maxFixes: state.maxFixes,
        plannedEndAt: state.plannedEndAt
      },
      `shift ${shiftId} started · window ${formatDuration(state.durationMs)} · pass every ${Math.round(state.everyMs / 60000)}m · model ${state.model}${state.model === 'scripted' ? ' (offline scripted)' : ''} · max fixes ${state.maxFixes} · repo ${state.repoPath} · planned end ${isoAt(state.plannedEndAt)}`
    );
  }
  saveState(state, stateFile, snapshotFile);

  const passOptions = (passNumber) => ({
    cwd,
    env,
    clock,
    mode: 'shift',
    passId: `pass-${String(passNumber).padStart(3, '0')}`,
    shiftId,
    passNumber,
    repoPath: state.repoAbs,
    repoDisplay: state.repoPath,
    runsDir,
    workRoot,
    model: state.model,
    maxFixes: state.maxFixes,
    tirionBin: state.tirionBin,
    tirionTimeoutMs: input.tirionTimeoutMs ?? 240000,
    testTimeoutMs: input.testTimeoutMs ?? 180000,
    requireSonar: state.requireSonar,
    sonarBranch: input.sonar?.branch ?? 'main',
    drillHoldMs: 0,
    freshWorkCopy: passNumber === 1 && state.passes.length === 0,
    log,
    allowScripted: input.offlineOk === true
  });

  function maybeHeartbeat() {
    const elapsed = clock.now() - state.startedAt;
    const beat = Math.floor(elapsed / state.heartbeatMs);
    if (beat <= lastBeat) return;
    lastBeat = beat;
    const due = nextPassTime(state);
    const dueLabel = due < state.plannedEndAt ? isoAt(due) : 'window end';
    log.heartbeat(
      { elapsedMs: elapsed, passesDone: state.passes.length, nextPassAt: due < state.plannedEndAt ? due : null, phase: 'idle' },
      beat,
      5,
      `heartbeat · shift alive · elapsed ${formatDuration(elapsed)} · passes done ${state.passes.length} · next pass at ${dueLabel}`
    );
  }

  function recordPass(result, passNumber, passId) {
    const normalised = result.status === 'already-finished' ? 'succeeded' : result.status;
    const entry = {
      passNumber,
      passId,
      status: normalised,
      finishedAt: clock.now(),
      applied: result.passResult?.apply?.appliedTotal ?? 0,
      gate: result.passResult?.verify?.gate?.status ?? null,
      error: normalised === 'failed' ? truncate(result.error ?? 'failed', 200) : null
    };
    state.passes.push(entry);
    state.activePass = null;
    if (normalised === 'failed') state.failures.push({ passNumber, error: entry.error });
    saveState(state, stateFile, snapshotFile);
    if (normalised === 'failed') {
      log.event('shift.pass.failed', entry, `pass ${passNumber} failed: ${entry.error}`);
    } else {
      const pass = result.passResult;
      log.event(
        'shift.pass.completed',
        entry,
        `pass ${passNumber} done · ${pass.apply.summaryText} · tests ${testsWord(pass.verify.tests)} · gate ${pass.verify.gate.status} · ${formatDuration(pass.durationMs)}`
      );
    }
  }

  async function executePass(passNumber, passId) {
    try {
      const result = await runPass(passOptions(passNumber));
      recordPass(result, passNumber, passId);
      return result;
    } catch (error) {
      const result = { status: 'failed', error: error.message };
      recordPass(result, passNumber, passId);
      return result;
    }
  }

  while (state.status !== 'completed') {
    if (input.isInterrupted?.()) break;
    const now = clock.now();

    if (state.activePass) {
      const { passNumber, passId } = state.activePass;
      log.event('shift.resume.pass', { passNumber, passId }, `shift resuming active pass ${passNumber} (${passId}) from its saved checkpoint`);
      state.activePass.state = 'resuming';
      saveState(state, stateFile, snapshotFile);
      await executePass(passNumber, passId);
      continue;
    }

    const due = nextPassTime(state);
    if (now >= state.plannedEndAt) break;
    if (now >= due) {
      const passNumber = state.passes.length + 1;
      const passId = `pass-${String(passNumber).padStart(3, '0')}`;
      state.activePass = { passNumber, passId, startedAt: now };
      saveState(state, stateFile, snapshotFile);
      await executePass(passNumber, passId);
      continue;
    }
    const waitMs = Math.max(1, Math.min(state.heartbeatMs, due - now, state.plannedEndAt - now));
    await clock.sleep(waitMs);
    maybeHeartbeat();
  }

  const passes = loadPassResults(shiftDir);
  const finishedAt = clock.now();
  const modelLive = state.model !== 'scripted';
  const data = buildReportData({
    id: shiftId,
    title: `Night shift · ${formatDuration(state.durationMs)} window`,
    mode: 'shift',
    repo: state.repoPath,
    model: { spec: state.model, live: modelLive },
    startedAt: state.startedAt,
    finishedAt,
    plannedMs: state.durationMs,
    passes,
    interruptions: state.interruptions
  });
  writeReportFiles({ reportDir: shiftDir, data });
  const logPath = join(runsDir, `${shiftId}.log`);
  const logText = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
  const logTail = tailLines(logText, 220);
  data.logFile = toPosix(join('runs', `${shiftId}.log`));
  writeJsonFile(join(shiftDir, 'morning-report.json'), data);
  const dashboardFile = writeDashboard({ reportDir: shiftDir, data, log: logTail });
  state.status = 'completed';
  state.completedAt = finishedAt;
  state.activePass = null;
  saveState(state, stateFile, snapshotFile);
  log.event(
    'shift.completed',
    {
      elapsedMs: finishedAt - state.startedAt,
      passes: passes.length,
      fixed: data.counts.fixed,
      needsYou: data.counts.needsYou,
      resumedPasses: data.counts.interruptedPasses
    },
    `shift ${shiftId} COMPLETED · elapsed ${formatDuration(finishedAt - state.startedAt)} · passes ${passes.length} · fixed ${data.counts.fixed} · needs you ${data.counts.needsYou} · recovered passes ${data.counts.interruptedPasses}`
  );
  log.event(
    'shift.report',
    { report: toPosix(join('runs', shiftId, 'morning-report.md')), dashboard: toPosix(join('runs', shiftId, 'dashboard.html')) },
    `morning report: runs/${shiftId}/morning-report.md · dashboard: runs/${shiftId}/dashboard.html`
  );
  return {
    status: 'completed',
    state,
    data,
    reportMd: join(shiftDir, 'morning-report.md'),
    reportJson: join(shiftDir, 'morning-report.json'),
    dashboard: dashboardFile,
    logFile: logPath
  };
}
