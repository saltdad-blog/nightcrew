import { join, relative } from 'node:path';
import { createCheckpointStore, describeCheckpoint } from './checkpoint.js';
import { createSystemClock } from './clock.js';
import { envConfig } from './config.js';
import { createCrew, createModelProvider } from './crew.js';
import { ensureWorkCopy } from './git.js';
import { createLedger, summariseLedger } from './ledger.js';
import { createShiftLog } from './log.js';
import { createNightMemory } from './memory.js';
import { createSonarClient } from './sonar.js';
import { createTirion } from './tirion.js';
import {
  appendJsonLine,
  ensureDir,
  readJsonFile,
  readJsonLines,
  toAbsolute,
  toPosix,
  truncate,
  writeJsonFile
} from './util.js';

/** Where every artifact of a pass lives. */
export function resolvePassPaths(options) {
  const {
    cwd,
    mode = 'single',
    passId,
    shiftId = null,
    passNumber = 1,
    runsDir = 'runs',
    workRoot = '.nightcrew'
  } = options;
  const runsAbs = toAbsolute(cwd, runsDir);
  const workAbs = toAbsolute(cwd, workRoot);
  const passDir = mode === 'shift' && shiftId ? join(runsAbs, shiftId, 'passes', `pass-${String(passNumber).padStart(3, '0')}`) : join(runsAbs, passId);
  const workRepoBase = mode === 'shift' && shiftId ? join(workAbs, 'shifts', shiftId) : join(workAbs, 'passes', passId);
  const workRepo = join(workRepoBase, 'repo');
  return {
    runsDir: runsAbs,
    workRoot: workAbs,
    passDir,
    workRepo,
    memoryFile: join(workRepoBase, 'memory.json'),
    metaFile: join(passDir, 'pass-meta.json'),
    checkpointFile: join(passDir, 'checkpoint.json'),
    historyFile: join(passDir, 'checkpoints.jsonl'),
    journalFile: join(passDir, 'journal.json'),
    effectsFile: join(passDir, 'effects.jsonl'),
    eventsFile: join(passDir, 'events.jsonl'),
    passFile: join(passDir, 'pass.json'),
    noteFile: join(passDir, 'note.md'),
    passLog: join(passDir, 'pass.log'),
    passJsonl: join(passDir, 'pass.jsonl')
  };
}

function relativeToCwd(cwd, target) {
  if (!target) return null;
  const rel = relative(cwd, target);
  return rel.startsWith('..') ? toPosix(target) : toPosix(rel);
}

function buildMeta(options, paths, startedAt) {
  return {
    passId: options.passId,
    shiftId: options.shiftId ?? null,
    passNumber: options.passNumber ?? 1,
    mode: options.mode ?? 'single',
    repoPath: options.repoDisplay ?? relativeToCwd(options.cwd, options.repoPath) ?? toPosix(String(options.repoPath)),
    repoSource: relativeToCwd(options.cwd, options.repoPath) ?? toPosix(String(options.repoPath)),
    workRepo: relativeToCwd(options.cwd, paths.workRepo),
    passDir: relativeToCwd(options.cwd, paths.passDir),
    memoryFile: relativeToCwd(options.cwd, paths.memoryFile),
    runsDir: relativeToCwd(options.cwd, paths.runsDir),
    workRoot: relativeToCwd(options.cwd, paths.workRoot),
    model: options.model ?? 'scripted',
    maxFixes: options.maxFixes ?? 2,
    tirionBin: options.tirionBin ?? null,
    tirionTimeoutMs: options.tirionTimeoutMs ?? 240000,
    testTimeoutMs: options.testTimeoutMs ?? 180000,
    requireSonar: Boolean(options.requireSonar),
    sonarBranch: options.sonarBranch ?? 'main',
    drillHoldMs: options.drillHoldMs ?? 0,
    startedAt
  };
}

function testsWord(tests) {
  if (!tests.ran) return 'not run';
  return tests.ok ? 'PASS' : 'FAIL';
}

export function buildRecovery({ checkpoint, resumedAt, historyFile, eventsFile, effectsFile, resumedRunId }) {
  const history = readJsonLines(historyFile);
  const preResume = history.filter((entry) => entry.workflowRunId !== resumedRunId);
  const runIds = new Set(history.map((entry) => entry.workflowRunId));
  const resumedEntries = history.filter((entry) => entry.workflowRunId === resumedRunId);
  const events = readJsonLines(eventsFile);
  const lastStart = events.map((event) => event.kind).lastIndexOf('workflow.started');
  const resumedEvents = lastStart === -1 ? events : events.slice(lastStart);
  const ranAfterResume = [];
  for (const event of resumedEvents) {
    if (event.kind === 'workflow.step.started' && event.nodeId && !ranAfterResume.includes(event.nodeId)) {
      ranAfterResume.push(event.nodeId);
    }
  }
  return {
    resumed: true,
    checkpoint: {
      phase: checkpoint.phase,
      superstep: checkpoint.superstep,
      completedNodeIds: checkpoint.completedNodeIds ?? [],
      nextNodeIds: checkpoint.nextNodeIds ?? []
    },
    completedBeforeResume: checkpoint.completedNodeIds ?? [],
    nextBeforeResume: checkpoint.nextNodeIds ?? [],
    lastCheckpointAt: preResume.at(-1)?.ts ?? null,
    resumedAt,
    resumedRunId: resumedRunId ?? null,
    resumedRuns: runIds.size,
    ranAfterResume,
    reusedSteps: checkpoint.completedNodeIds ?? [],
    resumedCheckpointCount: resumedEntries.length,
    proof: summariseLedger(effectsFile)
  };
}

function eventRecord(event, clock) {
  return {
    ts: clock.now(),
    runId: event.workflowRunId ?? null,
    kind: event.kind,
    nodeId: event.nodeId ?? null,
    nodeKind: event.nodeKind ?? null,
    superstep: event.superstep ?? null,
    status: event.step?.status ?? null,
    error: event.error ? truncate(event.error, 400) : null
  };
}

function logStepEvent(event, log) {
  if (event.kind === 'workflow.step.started') {
    log.event('step.started', { nodeId: event.nodeId, nodeKind: event.nodeKind }, `step ${event.nodeId} started`);
    return;
  }
  if (event.kind === 'workflow.step.finished') {
    log.event('step.finished', { nodeId: event.nodeId, status: event.step?.status ?? 'succeeded' }, `step ${event.nodeId} finished`);
    return;
  }
  const verb = event.kind === 'workflow.step.retrying' ? 'retrying' : 'failed';
  const errorTail = event.error ? `: ${truncate(event.error, 200)}` : '';
  log.event(event.kind, { nodeId: event.nodeId, error: event.error ? truncate(event.error, 300) : null }, `step ${event.nodeId} ${verb}${errorTail}`);
}

function workflowVerb(kind) {
  if (kind === 'workflow.started') return 'started';
  if (kind === 'workflow.finished') return 'finished';
  return 'failed';
}

function logWorkflowEvent(event, log) {
  if (!['workflow.started', 'workflow.finished', 'workflow.failed'].includes(event.kind)) return;
  const runTail = event.workflowRunId ? ` (${event.workflowRunId})` : '';
  log.event(event.kind, { runId: event.workflowRunId ?? null }, `omega run ${workflowVerb(event.kind)}${runTail}`);
}

function logCheckpointEvent(event, { checkpointStore, log }) {
  checkpointStore.save(event);
  const cp = event.checkpoint;
  const done = (cp.completedNodeIds ?? []).join(', ');
  const next = (cp.nextNodeIds ?? []).join(', ');
  log.event(
    'checkpoint',
    { phase: cp.phase, superstep: cp.superstep, completed: cp.completedNodeIds, next: cp.nextNodeIds },
    `checkpoint · ${cp.phase} @ superstep ${cp.superstep} · done [${done}] · next [${next}]`
  );
}

function makeEventHandler({ paths, clock, checkpointStore, log }) {
  return (event) => {
    if (event.kind === 'workflow.model.stream') return;
    appendJsonLine(paths.eventsFile, eventRecord(event, clock));
    if (event.kind === 'workflow.checkpointed' && event.checkpoint) {
      logCheckpointEvent(event, { checkpointStore, log });
      return;
    }
    if (event.kind.startsWith('workflow.step.')) {
      logStepEvent(event, log);
      return;
    }
    logWorkflowEvent(event, log);
  };
}

function resolveMetaState(input, paths, clock) {
  const meta = readJsonFile(paths.metaFile, null);
  if (!meta) {
    const fresh = buildMeta(input, paths, clock.now());
    writeJsonFile(paths.metaFile, fresh);
    return { meta: fresh, isResume: false, savedCheckpoint: null, early: null };
  }
  const saved = readJsonFile(paths.checkpointFile, null);
  const phase = saved?.checkpoint?.phase;
  if (phase === 'finished') {
    return { early: { status: 'already-finished', passResult: readJsonFile(paths.passFile, null), paths, resumed: false } };
  }
  if (phase === 'failed') {
    return { early: { status: 'failed', error: 'Previous attempt ended with a failed checkpoint. Start a new pass id.', paths, resumed: false } };
  }
  return { meta, isResume: Boolean(phase), savedCheckpoint: phase ? saved.checkpoint : null, early: null };
}

function createPassRuntime({ input, meta, paths, cwd, env, clock, isResume }) {
  const repoSourceAbs = toAbsolute(cwd, meta.repoSource ?? meta.repoPath);
  const workRepoAbs = toAbsolute(cwd, meta.workRepo);
  const memoryFileAbs = toAbsolute(cwd, meta.memoryFile);
  const baseSonar = envConfig(env).sonar;
  const sonarConfig = { ...baseSonar, branch: meta.sonarBranch || baseSonar.branch || 'main' };
  const copied = ensureWorkCopy({
    sourceRepo: repoSourceAbs,
    workRepo: workRepoAbs,
    fresh: isResume ? false : (input.freshWorkCopy ?? true)
  });
  if (!isResume) {
    meta.startedAt = clock.now();
    writeJsonFile(paths.metaFile, meta);
  }
  const log =
    input.log ??
    createShiftLog({
      jsonlPath: paths.passJsonl,
      textPath: paths.passLog,
      shiftId: meta.shiftId ?? meta.passId,
      clock,
      mirror: input.mirror ?? null
    });
  const checkpointStore = createCheckpointStore({ checkpointFile: paths.checkpointFile, historyFile: paths.historyFile, clock });
  const ledger = createLedger({ filePath: paths.effectsFile, passId: meta.passId, shiftId: meta.shiftId, clock });
  const memory = createNightMemory({ filePath: memoryFileAbs });
  const tirion = createTirion({ bin: meta.tirionBin, timeoutMs: meta.tirionTimeoutMs, env });
  const sonarClient = createSonarClient({ config: sonarConfig });
  const model = createModelProvider({ modelSpec: meta.model, ledger });
  const onEvent = makeEventHandler({ paths, clock, checkpointStore, log });
  const context = {
    passId: meta.passId,
    shiftId: meta.shiftId,
    passNumber: meta.passNumber,
    mode: meta.mode,
    repoDisplay: meta.repoPath,
    workRepo: copied.workRepo,
    passDir: paths.passDir,
    clock,
    log,
    ledger,
    memory,
    tirion,
    sonarClient,
    maxFixes: meta.maxFixes,
    drillHoldMs: isResume ? 0 : meta.drillHoldMs,
    requireSonar: meta.requireSonar,
    testTimeoutMs: meta.testTimeoutMs,
    sonarBranch: sonarConfig.branch,
    modelSpec: meta.model,
    modelLive: model.live,
    env,
    startedAt: meta.startedAt,
    sleep: clock.sleep,
    onEvent
  };
  const crew = createCrew({ context, model });
  return { meta, paths, log, ledger, crew, context, model };
}

async function runWorkflow({ runtime, meta, isResume, savedCheckpoint, clock }) {
  const { log, context, crew } = runtime;
  if (isResume) {
    context.resumeStartedAt = clock.now();
    log.event(
      'pass.resumed',
      { passId: meta.passId, checkpoint: describeCheckpoint(savedCheckpoint), runId: savedCheckpoint?.id ?? null },
      `pass ${meta.passId} RESUMED from checkpoint: ${describeCheckpoint(savedCheckpoint)}`
    );
    return crew.runner.resume(crew.workflow, { input: savedCheckpoint.state.input }, { checkpoint: savedCheckpoint });
  }
  const modelNote = runtime.model.live ? '' : ' (offline scripted)';
  log.event(
    'pass.started',
    { passId: meta.passId, mode: meta.mode, model: meta.model, live: runtime.model.live, maxFixes: meta.maxFixes, repo: meta.repoPath },
    `pass ${meta.passId} started · mode=${meta.mode} · model=${meta.model}${modelNote} · max fixes ${meta.maxFixes} · repo ${meta.repoPath}`
  );
  return crew.runner.run(crew.workflow, {
    input: { repo: meta.workRepo, passId: meta.passId, shiftId: meta.shiftId, passNumber: meta.passNumber }
  });
}

function lastRunId(eventsFile) {
  const starts = readJsonLines(eventsFile).filter((event) => event.kind === 'workflow.started' && event.runId);
  return starts.at(-1)?.runId ?? null;
}

function concludePass({ runtime, meta, run, isResume, savedCheckpoint }) {
  const { paths, log } = runtime;
  if (run.status !== 'succeeded') {
    const raw = run.output && typeof run.output === 'object' && run.output.error ? String(run.output.error) : 'workflow did not succeed';
    log.event('pass.failed', { passId: meta.passId, error: truncate(raw, 400) }, `pass ${meta.passId} FAILED: ${truncate(raw, 300)}`);
    return { status: 'failed', error: raw, paths, resumed: isResume };
  }
  const passResult = readJsonFile(paths.passFile, null);
  if (!passResult) return { status: 'failed', error: 'Workflow finished but pass.json is missing.', paths, resumed: isResume };
  const ledgerSummary = summariseLedger(paths.effectsFile);
  passResult.apply.appliedTotal = Object.keys(ledgerSummary.appliedByItem).length;
  passResult.apply.appliedByItem = ledgerSummary.appliedByItem;
  passResult.ledger = ledgerSummary;
  let recovery = null;
  if (isResume) {
    recovery = buildRecovery({
      checkpoint: savedCheckpoint,
      resumedAt: runtime.context.resumeStartedAt,
      historyFile: paths.historyFile,
      eventsFile: paths.eventsFile,
      effectsFile: paths.effectsFile,
      resumedRunId: lastRunId(paths.eventsFile)
    });
    passResult.recovery = recovery;
    log.event(
      'pass.recovered',
      { passId: meta.passId, reused: recovery.reusedSteps, ranAfterResume: recovery.ranAfterResume },
      `pass ${meta.passId} recovered · reused [${recovery.reusedSteps.join(', ')}] · ran after resume [${recovery.ranAfterResume.join(', ')}]`
    );
  }
  writeJsonFile(paths.passFile, passResult);
  log.event(
    'pass.completed',
    { passId: meta.passId, applied: passResult.apply.appliedTotal, gate: passResult.verify.gate.status, durationMs: passResult.durationMs },
    `pass ${meta.passId} succeeded · ${passResult.apply.summaryText} · tests ${testsWord(passResult.verify.tests)} · gate ${passResult.verify.gate.status}`
  );
  return { status: 'succeeded', passResult, paths, resumed: isResume, recovery, log };
}

/**
 * Run (or resume) one Omega pass. A pass whose checkpoint is `after_superstep`/`waiting`
 * is resumed automatically from that checkpoint; `finished` returns the existing result.
 */
export async function runPass(input) {
  const cwd = input.cwd;
  const env = input.env ?? process.env;
  const clock = input.clock ?? createSystemClock();
  const paths = resolvePassPaths(input);
  ensureDir(paths.passDir);
  const metaState = resolveMetaState(input, paths, clock);
  if (metaState.early) return metaState.early;
  const runtime = createPassRuntime({ input, meta: metaState.meta, paths, cwd, env, clock, isResume: metaState.isResume });
  const run = await runWorkflow({ runtime, meta: metaState.meta, isResume: metaState.isResume, savedCheckpoint: metaState.savedCheckpoint, clock });
  return concludePass({ runtime, meta: metaState.meta, run, isResume: metaState.isResume, savedCheckpoint: metaState.savedCheckpoint });
}
