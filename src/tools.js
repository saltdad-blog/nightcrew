import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { applyTextFix } from './fix.js';
import { evaluateGate } from './gate.js';
import { saveChangeSet } from './git.js';
import { findingStillPresent, scanRepo } from './scanners/index.js';
import { runTestGate } from './test-gate.js';
import { parseTriageResponse } from './triage.js';
import { atomicWriteFileSync, safeParseJson, truncate, writeJsonFile } from './util.js';
import { tool } from '@future-agi/omega-core';

const HUMAN_STATUSES = new Set(['error', 'unavailable', 'failed', 'timeout', 'no-change']);
const ALREADY_FIXED = 'already-fixed';

function compactSonar(status) {
  return {
    checked: Boolean(status.checked),
    gate: status.gate ? { status: status.gate.status, conditions: (status.gate.conditions ?? []).slice(0, 8) } : null,
    issues: status.issues
      ? { total: status.issues.total, bySeverity: status.issues.bySeverity, top: (status.issues.top ?? []).slice(0, 5) }
      : null,
    reason: status.reason ?? null,
    issuesError: status.issuesError ?? null
  };
}

function parseKnown(knownJson) {
  const parsed = safeParseJson(knownJson, []);
  return Array.isArray(parsed) ? parsed : [];
}

function decorateItem(item, finding) {
  return {
    id: item.id,
    decision: item.decision,
    reason: item.reason ?? '',
    priority: item.priority ?? 3,
    title: finding?.title ?? item.id,
    file: finding?.file ?? null,
    line: finding?.line ?? null,
    severity: finding?.severity ?? 'medium'
  };
}

function needsHumanEntry(item) {
  return { id: item.id, title: item.title, file: item.file ?? null, line: item.line ?? null, severity: item.severity ?? 'medium', reason: item.reason ?? 'Needs a human.' };
}

function buildPlanned(findings, triageText, known) {
  const plan = parseTriageResponse(triageText, findings, known);
  const findingById = new Map(findings.map((finding) => [finding.id, finding]));
  const planned = plan.items.map((item) => decorateItem(item, findingById.get(item.id)));
  return { plan, planned, findingById };
}

function uniqueAppliedCount(ledger) {
  const ids = ledger
    .readAll()
    .filter((entry) => entry.type === 'fix.applied')
    .map((entry) => entry.itemId);
  return new Set(ids).size;
}

function summaryLine(counts) {
  const head = counts.alreadyFixedCount > 0 ? `${counts.uniqueApplied} fixed (${counts.alreadyFixedCount} kept from before the crash)` : `${counts.uniqueApplied} fixed`;
  const parts = [head, `${counts.deferred.length} deferred`, `${counts.needsHuman.length} need a human`];
  if (counts.knownSkipped.length > 0) parts.push(`${counts.knownSkipped.length} known`);
  return parts.join(', ');
}

async function rememberOnce(state, memory, id, memoryState, note) {
  if (state.knownState.get(id) === memoryState) return;
  await memory.remember(id, memoryState, note);
  state.knownState.set(id, memoryState);
}

async function rememberNeedsHuman(state, memory) {
  for (const item of state.needsHuman) {
    if (!state.knownState.has(item.id)) await rememberOnce(state, memory, item.id, 'needs_human', item.reason);
  }
}

function applyOneFinding(finding, { workRepo, ledger, clock }) {
  const result = applyTextFix(workRepo, finding.fix);
  if (result.status === 'applied') {
    ledger.record('fix.applied', { itemId: finding.id, by: 'recipe', file: result.file, line: result.line, at: clock.now() });
    return { id: finding.id, action: 'apply', status: 'applied', title: finding.title, file: result.file, line: result.line };
  }
  if (result.status === ALREADY_FIXED) {
    ledger.record('fix.skipped', { itemId: finding.id, reason: ALREADY_FIXED });
    return { id: finding.id, action: 'apply', status: ALREADY_FIXED, title: finding.title, file: finding.file, line: finding.line };
  }
  ledger.record('fix.error', { itemId: finding.id, error: result.error });
  return { id: finding.id, action: 'apply', status: 'error', title: finding.title, file: finding.file, line: finding.line, error: result.error };
}

function tirionStatusOf(result) {
  if (result.ok) return 'completed';
  if (result.unavailable) return 'unavailable';
  if (result.timedOut) return 'timeout';
  return 'failed';
}

async function runTirionFinding(finding, { workRepo, ledger, tirion }) {
  const result = await tirion.runFix({ workRepo, prompt: finding.tirionPrompt });
  const tirionRecord = {
    attempted: true,
    status: tirionStatusOf(result),
    itemId: finding.id,
    sessionId: result.sessionId ?? null,
    outcome: result.outcome ?? null,
    exitCode: result.exitCode ?? null,
    durationMs: result.durationMs ?? 0,
    finalText: truncate(result.finalText ?? '', 400)
  };
  ledger.record('tirion.result', {
    itemId: finding.id,
    ok: Boolean(result.ok),
    unavailable: Boolean(result.unavailable),
    outcome: result.outcome ?? null,
    sessionId: result.sessionId ?? null,
    durationMs: result.durationMs ?? 0
  });
  const base = { id: finding.id, action: 'tirion', title: finding.title, file: finding.file, line: finding.line };
  if (!result.ok) {
    const reason = result.unavailable ? 'Tirion binary not available' : `Tirion ${tirionRecord.status}`;
    ledger.record('tirion.failed', { itemId: finding.id, reason });
    return {
      entry: { ...base, status: result.unavailable ? 'unavailable' : tirionRecord.status, error: reason },
      tirion: tirionRecord,
      memoryState: result.unavailable ? 'needs_human' : 'tirion_failed'
    };
  }
  if (findingStillPresent(workRepo, finding.id)) {
    ledger.record('tirion.nochange', { itemId: finding.id, sessionId: tirionRecord.sessionId });
    return {
      entry: { ...base, status: 'no-change', error: 'Tirion finished but the finding remains' },
      tirion: tirionRecord,
      memoryState: 'needs_human'
    };
  }
  ledger.record('fix.applied', { itemId: finding.id, by: 'tirion', sessionId: tirionRecord.sessionId });
  return {
    entry: { ...base, status: 'applied', sessionId: tirionRecord.sessionId },
    tirion: tirionRecord,
    memoryState: 'resolved'
  };
}

async function holdForDrill({ passDir, clock, ledger, sleep, drillHoldMs, itemId }) {
  const marker = join(passDir, 'inflight.json');
  writeJsonFile(marker, { heldAt: clock.now(), step: 'apply_fixes', itemId, note: 'drill hold: the step is open so the drill can send SIGKILL' });
  ledger.record('drill.hold', { itemId, ms: drillHoldMs });
  await sleep(drillHoldMs);
  try {
    rmSync(marker, { force: true });
  } catch {
    // The marker is only a drill signal; a leftover file does not affect a normal pass.
  }
}

async function processQueueItem(item, finding, state, context) {
  const { workRepo, ledger, memory, clock, drillHoldMs, passDir, sleep, tirion } = context;
  if (!findingStillPresent(workRepo, finding.id)) {
    state.alreadyFixedCount += 1;
    state.processed.push({ id: item.id, action: item.decision, status: ALREADY_FIXED, title: item.title, file: item.file, line: item.line });
    ledger.record('fix.skipped', { itemId: item.id, reason: ALREADY_FIXED });
    return;
  }
  if (item.decision === 'apply') {
    const outcome = applyOneFinding(finding, { workRepo, ledger, clock });
    state.processed.push(outcome);
    await recordOutcome(outcome, finding, state, memory, 'applied by safe recipe');
  } else {
    const outcome = await runTirionFinding(finding, { workRepo, ledger, tirion });
    state.tirion = outcome.tirion;
    state.processed.push(outcome.entry);
    await recordOutcome(outcome.entry, finding, state, memory, 'fixed by Tirion', outcome.memoryState);
  }
  const last = state.processed.at(-1);
  if (!state.holdUsed && drillHoldMs > 0 && last?.status === 'applied') {
    state.holdUsed = true;
    await holdForDrill({ passDir, clock, ledger, sleep, drillHoldMs, itemId: item.id });
  }
}

async function recordOutcome(entry, finding, state, memory, resolvedNote, failureMemoryState = 'needs_human') {
  if (entry.status === 'applied') {
    state.appliedCount += 1;
    await memory.remember(finding.id, 'resolved', resolvedNote);
    return;
  }
  if (entry.status === ALREADY_FIXED) {
    state.alreadyFixedCount += 1;
    return;
  }
  if (HUMAN_STATUSES.has(entry.status)) {
    const reason = entry.error ?? `Tirion ${entry.status}`;
    state.needsHuman.push(needsHumanEntry({ ...finding, reason }));
    await rememberOnce(state, memory, finding.id, failureMemoryState, reason);
  }
}

async function runApplyTool({ findings, triageText, knownJson }, context) {
  const { ledger, maxFixes, memory } = context;
  ledger.record('tool.apply.start', { findings: findings.length });
  const known = parseKnown(knownJson);
  const { plan, planned, findingById } = buildPlanned(findings, triageText, known);
  if (plan.fallbackUsed) ledger.record('triage.fallback', { parseError: plan.parseError ?? 'invalid-plan' });
  const state = {
    queue: planned.filter((item) => item.decision === 'apply' || item.decision === 'tirion').slice(0, maxFixes),
    processed: [],
    needsHuman: planned.filter((item) => item.decision === 'needs_human').map(needsHumanEntry),
    knownState: new Map(known.map((entry) => [entry.itemId, entry.state])),
    appliedCount: 0,
    alreadyFixedCount: 0,
    tirion: { attempted: false, status: 'not_attempted', itemId: null, sessionId: null, outcome: null, durationMs: 0 },
    holdUsed: false
  };
  for (const item of state.queue) {
    const finding = findingById.get(item.id);
    if (finding) await processQueueItem(item, finding, state, context);
  }
  await rememberNeedsHuman(state, memory);
  const queueIds = new Set(state.queue.map((item) => item.id));
  const deferred = planned
    .filter((item) => (item.decision === 'apply' || item.decision === 'tirion') && !queueIds.has(item.id))
    .map((item) => ({ id: item.id, decision: item.decision, title: item.title }));
  const knownSkipped = planned.filter((item) => item.decision === 'skip');
  const uniqueApplied = uniqueAppliedCount(ledger);
  const summaryText = summaryLine({
    uniqueApplied,
    alreadyFixedCount: state.alreadyFixedCount,
    deferred,
    needsHuman: state.needsHuman,
    knownSkipped
  });
  const reportFacts = {
    repo: context.repoDisplay,
    scan: { count: findings.length },
    apply: {
      appliedCount: uniqueApplied,
      alreadyFixedCount: state.alreadyFixedCount,
      needsHuman: state.needsHuman,
      deferred,
      tirion: state.tirion,
      summary: summaryText
    }
  };
  ledger.record('tool.apply.end', { applied: state.appliedCount, appliedTotal: uniqueApplied, alreadyFixed: state.alreadyFixedCount, deferred: deferred.length, needsHuman: state.needsHuman.length });
  return {
    repo: context.repoDisplay,
    scanCount: findings.length,
    plan: {
      summary: plan.summary,
      fallbackUsed: Boolean(plan.fallbackUsed),
      invalidItems: plan.invalidItems ?? 0,
      items: planned.map((item) => ({ id: item.id, decision: item.decision, priority: item.priority, reason: item.reason }))
    },
    processed: state.processed,
    appliedCount: state.appliedCount,
    appliedTotal: uniqueApplied,
    alreadyFixedCount: state.alreadyFixedCount,
    deferred,
    knownSkipped,
    needsHuman: state.needsHuman,
    tirion: state.tirion,
    summaryText,
    reportFactsJson: JSON.stringify(reportFacts)
  };
}

function testsWord(tests) {
  if (!tests.ran) return 'not run';
  return tests.ok ? 'PASS' : 'FAIL';
}

async function runVerifyTool(applyResult, context) {
  const { workRepo, passId, passDir, clock, ledger, sonarClient, sonarBranch, testTimeoutMs, requireSonar, env, repoDisplay } = context;
  const appliedTotal = applyResult?.appliedTotal ?? applyResult?.appliedCount ?? 0;
  ledger.record('tool.verify.start', { applied: appliedTotal });
  const tests = await runTestGate({ workRepo, timeoutMs: testTimeoutMs, env });
  ledger.record('tool.verify.tests', { ran: tests.ran, ok: tests.ok, passed: tests.passed ?? null, failed: tests.failed ?? null, timedOut: Boolean(tests.timedOut) });
  let sonar;
  try {
    sonar = await sonarClient.fetchStatus({ branch: sonarBranch });
  } catch (error) {
    sonar = { checked: false, reason: `SonarQube request failed: ${truncate(error.message, 160)}`, gate: null, issues: null };
  }
  const compact = compactSonar(sonar);
  const gate = evaluateGate({ tests, sonar, appliedCount: appliedTotal, requireSonar });
  ledger.record('tool.verify.gate', { status: gate.status, promoted: gate.promoted, level: gate.level });
  const changeSet = await promoteChanges({ gate, appliedTotal, workRepo, passId, passDir, ledger });
  const reportFacts = {
    repo: applyResult?.repo ?? repoDisplay,
    scan: { count: applyResult?.scanCount ?? null },
    apply: {
      appliedCount: appliedTotal,
      alreadyFixedCount: applyResult?.alreadyFixedCount ?? 0,
      needsHuman: applyResult?.needsHuman ?? [],
      deferred: applyResult?.deferred ?? [],
      tirion: applyResult?.tirion ?? { attempted: false, status: 'not_attempted' },
      summary: applyResult?.summaryText ?? ''
    },
    verify: {
      tests: { ran: tests.ran, ok: tests.ok, passed: tests.passed ?? null, failed: tests.failed ?? null },
      sonar: { checked: compact.checked, gate: compact.gate, reason: compact.reason },
      gate: { status: gate.status, promoted: gate.promoted, level: gate.level }
    }
  };
  ledger.record('tool.verify.end', { gate: gate.status, testsOk: gate.testsOk, changeSet: changeSet.changed });
  return { tests, sonar: compact, gate, changeSet, checkedAt: clock.now(), reportFacts, reportFactsJson: JSON.stringify(reportFacts) };
}

async function promoteChanges({ gate, appliedTotal, workRepo, passId, passDir, ledger }) {
  if (!gate.promoted) {
    if (appliedTotal > 0) ledger.record('changeset.held', { gate: gate.status, reason: gate.reason });
    return { changed: false, branch: null, commit: null, files: [], patchFile: null };
  }
  try {
    const changeSet = saveChangeSet({ workRepo, passId, patchFile: join(passDir, 'changes.patch') });
    ledger.record('changeset.saved', { changed: changeSet.changed, branch: changeSet.branch, commit: changeSet.commit, files: changeSet.files });
    return changeSet;
  } catch (error) {
    ledger.record('changeset.error', { error: truncate(error.message, 200) });
    return { changed: false, branch: null, commit: null, files: [], patchFile: null, error: truncate(error.message, 200) };
  }
}

function modelLine(model) {
  return model.live ? model.spec : `${model.spec} (offline scripted provider)`;
}

function sonarNoteLine(sonar) {
  if (!sonar.checked) return `not verified (${sonar.reason})`;
  return `${sonar.gate?.status ?? 'unknown'} · ${sonar.issues?.total ?? 0} open issue(s)`;
}

function tirionNoteLine(tirion) {
  if (!tirion.attempted) return 'not attempted';
  const session = tirion.sessionId ? ` · session ${tirion.sessionId}` : '';
  return `${tirion.status}${session}`;
}

function testNoteLine(tests) {
  if (!tests.ran) return 'no test script';
  return `${testsWord(tests)} (${tests.passed ?? '?'} passed, ${tests.failed ?? '?'} failed)`;
}

function changeNoteLine(changeSet) {
  if (!changeSet.changed) return 'none promoted';
  return `${changeSet.branch} @ ${changeSet.commit}`;
}

export function renderPassNote(result) {
  const appliedFiles = result.apply.processed
    .filter((item) => item.status === 'applied')
    .map((item) => item.file ?? item.id)
    .join(', ');
  const appliedSuffix = appliedFiles ? ` (${appliedFiles})` : '';
  const lines = [
    `# Pass ${result.passNumber} — ${result.passId}`,
    '',
    `- model: \`${modelLine(result.model)}\``,
    `- scanned: ${result.scan.count} finding(s) — ${JSON.stringify(result.scan.stats.byAction ?? {})}`,
    `- sonar: ${sonarNoteLine(result.sonar)}`,
    `- applied: ${result.apply.appliedTotal ?? result.apply.appliedCount}${appliedSuffix}`,
    `- deferred: ${result.apply.deferred.length} · known skipped: ${result.apply.knownSkipped.length} · needs human: ${result.apply.needsHuman.length}`,
    `- tirion: ${tirionNoteLine(result.apply.tirion)}`,
    `- tests: ${testNoteLine(result.verify.tests)}`,
    `- gate: ${result.verify.gate.status} · ${result.verify.gate.reason}`,
    `- changes: ${changeNoteLine(result.verify.changeSet)}`,
    '',
    `> ${result.report.text || 'No crew note.'}`,
    ''
  ];
  return lines.join('\n');
}

async function runPublishTool({ scan, sonar, applyResult, verify, reportText }, context) {
  const { clock, ledger, passId, shiftId, passNumber, mode, repoDisplay, modelSpec, modelLive, startedAt, passDir } = context;
  const finishedAt = clock.now();
  const passResult = {
    passId,
    shiftId,
    passNumber,
    mode,
    repo: repoDisplay,
    model: { spec: modelSpec, live: Boolean(modelLive) },
    startedAt,
    finishedAt,
    durationMs: finishedAt - startedAt,
    scan: { count: scan.count, stats: scan.stats, scannerErrors: scan.scannerErrors ?? [], findings: scan.findings },
    sonar: compactSonar(sonar),
    apply: {
      plan: applyResult.plan,
      processed: applyResult.processed,
      appliedCount: applyResult.appliedCount,
      appliedTotal: applyResult.appliedTotal ?? applyResult.appliedCount,
      alreadyFixedCount: applyResult.alreadyFixedCount,
      deferred: applyResult.deferred,
      knownSkipped: applyResult.knownSkipped,
      needsHuman: applyResult.needsHuman,
      tirion: applyResult.tirion,
      summaryText: applyResult.summaryText
    },
    verify: { tests: verify.tests, sonar: verify.sonar, gate: verify.gate, changeSet: verify.changeSet },
    report: { text: String(reportText ?? '').trim() },
    recovery: null
  };
  const passFile = join(passDir, 'pass.json');
  writeJsonFile(passFile, passResult);
  const noteFile = join(passDir, 'note.md');
  atomicWriteFileSync(noteFile, renderPassNote(passResult));
  ledger.record('report.published', { passFile: 'pass.json', noteFile: 'note.md', finishedAt });
  const summary = `${applyResult.summaryText} · tests ${testsWord(passResult.verify.tests)} · gate ${passResult.verify.gate.status}`;
  return { passFile: 'pass.json', noteFile: 'note.md', finishedAt, durationMs: passResult.durationMs, summary };
}

/**
 * Build the five workflow tools bound to one pass. Each tool records what it did in
 * the effects ledger; none of them keeps state only in memory.
 */
export function createCrewTools(context) {
  const scanTool = tool({
    name: 'scan_repo',
    description: 'Run the deterministic repository scanners on the working copy.',
    inputSchema: {},
    annotations: { readOnly: true, idempotent: true },
    execute: async () => {
      context.ledger.record('tool.scan', {});
      const scan = scanRepo(context.workRepo);
      const findings = scan.findings.slice(0, 50);
      const known = await context.memory.listKnown();
      return {
        findings,
        findingsJson: JSON.stringify(findings),
        count: scan.findings.length,
        stats: scan.stats,
        scannerErrors: scan.scannerErrors,
        knownJson: JSON.stringify(known),
        scannedAt: context.clock.now()
      };
    }
  });

  const sonarTool = tool({
    name: 'fetch_sonar',
    description: 'Read the SonarQube Cloud quality gate and open issues for the configured project.',
    inputSchema: {},
    annotations: { readOnly: true, idempotent: true, openWorld: true },
    execute: async () => {
      context.ledger.record('tool.sonar', {});
      let status;
      try {
        status = await context.sonarClient.fetchStatus({ branch: context.sonarBranch });
      } catch (error) {
        status = { checked: false, reason: `SonarQube request failed: ${truncate(error.message, 160)}`, gate: null, issues: null };
      }
      context.ledger.record('tool.sonar.result', {
        checked: Boolean(status.checked),
        gate: status.gate?.status ?? null,
        issues: status.issues?.total ?? null,
        reason: status.reason ?? null
      });
      const compact = compactSonar(status);
      return { ...compact, summaryJson: JSON.stringify(compact) };
    }
  });

  const applyTool = tool({
    name: 'apply_fixes',
    description: 'Apply the safe text fixes and hand code changes to Tirion, idempotently.',
    inputSchema: { findings: ['object'], triageText: 'string', knownJson: 'string' },
    annotations: { idempotent: true },
    execute: async (input) => runApplyTool(input, context)
  });

  const verifyTool = tool({
    name: 'verify_changes',
    description: 'Run the target tests and SonarQube gate; promote changes only when they clear.',
    inputSchema: { applyResult: 'object' },
    annotations: { idempotent: true },
    execute: async ({ applyResult }) => runVerifyTool(applyResult, context)
  });

  const publishTool = tool({
    name: 'publish_report',
    description: 'Write the structured pass result and its short note for the morning report.',
    inputSchema: { scan: 'object', sonar: 'object', applyResult: 'object', verify: 'object', reportText: 'string' },
    annotations: { idempotent: true },
    execute: async (input) => runPublishTool(input, context)
  });

  return [scanTool, sonarTool, applyTool, verifyTool, publishTool];
}
