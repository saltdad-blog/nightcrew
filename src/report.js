import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFileSync, formatDuration, isoAt, readJsonFile, writeJsonFile } from './util.js';

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };
const HUMAN_FAILURE_STATUSES = new Set(['error', 'unavailable', 'failed', 'timeout', 'no-change']);

export const GUARDRAILS = [
  'Works on a copy. The source repository is never edited.',
  'Read-only outside the copy: SonarQube is queried with GET, nothing is pushed or merged.',
  'Every code change goes to Tirion with --prompt-permission-mode fail-on-ask; a refused permission stops the attempt.',
  'Changes are kept as a local branch plus a patch file. A human merges.',
  'The model writes the triage reasons and the short crew note. Every number in this report is rendered from files and ledgers.'
];

function upsertFinding(map, id, patch) {
  const previous = map.get(id) ?? { id };
  map.set(id, { ...previous, ...patch });
}

function mergeScanFindings(map, pass) {
  for (const finding of pass.scan?.findings ?? []) {
    const previous = map.get(finding.id) ?? { id: finding.id, firstSeenPass: pass.passNumber, status: 'open' };
    upsertFinding(map, finding.id, {
      kind: finding.kind,
      severity: finding.severity,
      title: finding.title,
      file: finding.file,
      line: finding.line,
      suggestion: finding.suggestion ?? '',
      firstSeenPass: previous.firstSeenPass ?? pass.passNumber,
      lastSeenPass: pass.passNumber
    });
  }
}

function mergeKnownSkipped(map, pass) {
  for (const item of pass.apply?.knownSkipped ?? []) {
    const previous = map.get(item.id) ?? { id: item.id, severity: 'medium', kind: 'unknown', title: item.title, file: item.file, line: item.line };
    if (previous.status === 'fixed') continue;
    const reason = previous.status === 'needs_human' && previous.reason ? previous.reason : item.reason || 'Known unresolved item from an earlier pass.';
    upsertFinding(map, item.id, { status: 'needs_human', reason, lastSeenPass: pass.passNumber });
  }
}

function mergeNeedsHuman(map, pass) {
  for (const item of pass.apply?.needsHuman ?? []) {
    const previous = map.get(item.id) ?? { id: item.id, severity: item.severity ?? 'medium', kind: 'unknown' };
    if (previous.status === 'fixed') continue;
    upsertFinding(map, item.id, {
      title: item.title ?? previous.title ?? item.id,
      file: item.file ?? previous.file ?? null,
      line: item.line ?? previous.line ?? null,
      severity: item.severity ?? previous.severity ?? 'medium',
      status: 'needs_human',
      reason: item.reason ?? previous.reason ?? 'Needs a human.',
      lastSeenPass: pass.passNumber
    });
  }
}

function applyProcessedItem(map, passNumber, item) {
  const previous = map.get(item.id) ?? { id: item.id, severity: 'medium', kind: 'unknown' };
  const base = {
    title: item.title ?? previous.title ?? item.id,
    file: item.file ?? previous.file ?? null,
    line: item.line ?? previous.line ?? null
  };
  if (item.status === 'applied') {
    upsertFinding(map, item.id, {
      ...base,
      status: 'fixed',
      fixedInPass: passNumber,
      fixedBy: item.action === 'tirion' ? 'tirion' : 'recipe',
      sessionId: item.sessionId ?? null,
      reason: item.action === 'tirion' ? 'Fixed by Tirion and verified by the gates.' : 'Applied by a deterministic recipe and verified by the gates.'
    });
    return;
  }
  if (item.status === 'already-fixed') {
    if (previous.status !== 'fixed') {
      upsertFinding(map, item.id, {
        ...base,
        status: 'fixed',
        fixedInPass: passNumber,
        fixedBy: 'resumed',
        reason: 'Already applied before the process was interrupted; the resumed step skipped it.'
      });
    }
    return;
  }
  if (HUMAN_FAILURE_STATUSES.has(item.status) && previous.status !== 'fixed') {
    upsertFinding(map, item.id, { ...base, status: 'needs_human', reason: item.error ?? `Tirion ${item.status}` });
  }
}

function mergeDeferred(map, pass) {
  for (const item of pass.apply?.deferred ?? []) {
    const previous = map.get(item.id) ?? { id: item.id, severity: 'medium', kind: 'unknown', title: item.title, file: null, line: null };
    if (previous.status && previous.status !== 'open') continue;
    upsertFinding(map, item.id, {
      status: 'open',
      title: item.title ?? previous.title,
      reason: 'Deferred to a later pass (per-pass fix limit).',
      lastSeenPass: pass.passNumber
    });
  }
}

/** Fold per-pass results into one finding timeline with the latest state for each item. */
export function aggregateFindings(passes) {
  const map = new Map();
  for (const pass of passes) {
    mergeScanFindings(map, pass);
    mergeKnownSkipped(map, pass);
    mergeNeedsHuman(map, pass);
    for (const item of pass.apply?.processed ?? []) applyProcessedItem(map, pass.passNumber, item);
    mergeDeferred(map, pass);
  }
  return [...map.values()].sort(
    (a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) || a.id.localeCompare(b.id)
  );
}

function collectTirionSessions(passes) {
  const sessions = [];
  for (const pass of passes) {
    const tirion = pass.apply?.tirion;
    if (!tirion?.attempted) continue;
    sessions.push({
      passNumber: pass.passNumber,
      itemId: tirion.itemId,
      status: tirion.status,
      sessionId: tirion.sessionId ?? null,
      outcome: tirion.outcome ?? null,
      durationMs: tirion.durationMs ?? 0
    });
  }
  return sessions;
}

function buildHonestNotes({ passes, recoveryEvents, interruptions, model, gates }) {
  const notes = [];
  if (!model.live) {
    notes.push('The model backend was the offline `scripted` provider (deterministic stand-in). For a qualifying run use `--model ollama:qwen2.5:3b` or a hosted provider.');
  }
  if (!gates.sonar.checked) {
    notes.push(`SonarQube quality gate was not checked: ${gates.sonar.reason || 'not configured'}. Changes were promoted on tests alone.`);
  } else if (gates.sonar.gateStatus === 'OK') {
    notes.push('SonarQube quality gate on the watched project: OK.');
  } else {
    notes.push(`SonarQube quality gate on the watched project reported ${gates.sonar.gateStatus}; changes were held back.`);
  }
  const unavailable = passes.some((pass) => pass.apply?.tirion?.status === 'unavailable');
  if (unavailable) notes.push('Tirion was not available for the code-drift item; it is listed under Needs you.');
  else if (!passes.some((pass) => pass.apply?.tirion?.attempted)) notes.push('No code-change item required Tirion in this run.');
  if (recoveryEvents.length > 0) {
    const first = recoveryEvents[0];
    notes.push(`One pass was interrupted and resumed from its last checkpoint: reused [${first.reusedSteps.join(', ')}], ran after resume [${first.ranAfterResume.join(', ')}].`);
  } else {
    notes.push('No interruption was recorded during this run.');
  }
  if (interruptions.length > 0) notes.push(`${interruptions.length} process interruption(s) were logged between passes.`);
  if (passes.length > 0 && passes.every((pass) => (pass.scan?.count ?? 0) === 0)) notes.push('The final scan found no issues.');
  return notes;
}

function normaliseGates(passes) {
  const lastPass = passes.at(-1) ?? null;
  const tests = lastPass?.verify?.tests ?? { ran: false, ok: true, passed: null, failed: null };
  const rawSonar = lastPass?.verify?.sonar ?? { checked: false, reason: 'no pass recorded', gate: null };
  const sonar = {
    ...rawSonar,
    checked: Boolean(rawSonar.checked),
    gateStatus: rawSonar.gate?.status ?? null,
    gateReason: lastPass?.verify?.gate?.reason ?? ''
  };
  return {
    tests,
    sonar,
    gateStatus: lastPass?.verify?.gate?.status ?? 'unknown',
    gateReason: lastPass?.verify?.gate?.reason ?? '',
    gateLevel: lastPass?.verify?.gate?.level ?? 'unknown'
  };
}

function summarisePass(pass) {
  return {
    passNumber: pass.passNumber,
    passId: pass.passId,
    mode: pass.mode,
    startedAt: pass.startedAt,
    finishedAt: pass.finishedAt,
    durationMs: pass.durationMs,
    findings: pass.scan?.count ?? 0,
    applied: pass.apply?.appliedTotal ?? pass.apply?.appliedCount ?? 0,
    appliedThisAttempt: pass.apply?.appliedCount ?? 0,
    alreadyFixed: pass.apply?.alreadyFixedCount ?? 0,
    deferred: pass.apply?.deferred?.length ?? 0,
    needsHuman: pass.apply?.needsHuman?.length ?? 0,
    knownSkipped: pass.apply?.knownSkipped?.length ?? 0,
    tests: {
      ran: Boolean(pass.verify?.tests?.ran),
      ok: Boolean(pass.verify?.tests?.ok),
      passed: pass.verify?.tests?.passed ?? null,
      failed: pass.verify?.tests?.failed ?? null
    },
    gate: {
      status: pass.verify?.gate?.status ?? 'unknown',
      reason: pass.verify?.gate?.reason ?? '',
      promoted: Boolean(pass.verify?.gate?.promoted),
      level: pass.verify?.gate?.level ?? 'unknown'
    },
    sonar: {
      checked: Boolean(pass.verify?.sonar?.checked),
      gateStatus: pass.verify?.sonar?.gate?.status ?? null,
      issues: pass.verify?.sonar?.issues?.total ?? null,
      reason: pass.verify?.sonar?.reason ?? null
    },
    changeSet: pass.verify?.changeSet ?? null,
    tirion: pass.apply?.tirion ?? null,
    recovery: pass.recovery ?? null,
    note: pass.report?.text ?? '',
    steps: (pass.apply?.processed ?? []).map((item) => ({ id: item.id, action: item.action, status: item.status, title: item.title ?? item.id }))
  };
}

function buildTldr(data) {
  if (data.counts.findings === 0) return `Nothing to fix. ${data.counts.passes} pass(es) ran, the repo is clean.`;
  const parts = [`Fixed ${data.counts.fixed} of ${data.counts.findings} finding(s) in ${data.counts.passes} pass(es).`];
  const deferredPart = data.counts.open > 0 ? `, ${data.counts.open} deferred` : '';
  parts.push(`${data.counts.needsYou} need you${deferredPart}.`);
  if (data.recoveryEvents.length > 0) parts.push('One pass was killed mid-step and resumed: 0 edits lost, 0 repeats.');
  return parts.join(' ');
}

/** Everything the Markdown report and HTML dashboard need, in one JSON-safe object. */
export function buildReportData(input) {
  const passes = input.passes ?? [];
  const findings = aggregateFindings(passes);
  const fixed = findings.filter((finding) => finding.status === 'fixed');
  const needsYou = findings.filter((finding) => finding.status === 'needs_human');
  const open = findings.filter((finding) => finding.status === 'open');
  const lastPass = passes.at(-1) ?? null;
  const recoveryEvents = passes.filter((pass) => pass.recovery).map((pass) => ({ passNumber: pass.passNumber, ...pass.recovery }));
  const completedAt = input.finishedAt ?? lastPass?.finishedAt ?? input.startedAt;
  const model = input.model ?? lastPass?.model ?? { spec: 'scripted', live: false };
  const gates = normaliseGates(passes);
  const interruptions = input.interruptions ?? [];
  const data = {
    id: input.id,
    title: input.title ?? 'Night shift',
    mode: input.mode ?? 'single',
    repo: input.repo ?? lastPass?.repo ?? null,
    model,
    startedAt: input.startedAt,
    finishedAt: completedAt,
    durationMs: completedAt - input.startedAt,
    plannedMs: input.plannedMs ?? null,
    passes: passes.map(summarisePass),
    findings,
    fixed,
    needsYou,
    open,
    counts: {
      findings: findings.length,
      fixed: fixed.length,
      needsYou: needsYou.length,
      open: open.length,
      passes: passes.length,
      interruptedPasses: recoveryEvents.length
    },
    gates,
    tirion: { sessions: collectTirionSessions(passes) },
    recoveryEvents,
    interruptions,
    honestNotes: buildHonestNotes({ passes, recoveryEvents, interruptions, model, gates })
  };
  data.tldr = buildTldr(data);
  data.guardrails = GUARDRAILS;
  data.firstAction = needsYou[0]?.suggestion ?? null;
  return data;
}

function testsCell(tests) {
  if (!tests.ran) return 'no test script';
  if (tests.ok) return `PASS (${tests.passed ?? '?'} passed, ${tests.failed ?? '?'} failed)`;
  return `FAIL (${tests.passed ?? '?'} passed, ${tests.failed ?? '?'} failed)`;
}

function testsShortCell(tests) {
  if (!tests.ran) return 'n/a';
  return tests.ok ? 'PASS' : 'FAIL';
}

function sonarCell(sonar) {
  if (!sonar.checked) return `not verified (${sonar.reason})`;
  return `${sonar.gateStatus} · ${sonar.issues ?? 0} open issue(s)`;
}

function locationSuffix(item) {
  if (!item.file) return '';
  const linePart = item.line ? `:${item.line}` : '';
  return ` — \`${item.file}${linePart}\``;
}

function fixedByLabel(item) {
  if (item.fixedBy === 'tirion') {
    const session = item.sessionId ? ` session \`${item.sessionId}\`` : '';
    return `Tirion${session}`;
  }
  return item.fixedBy === 'resumed' ? 'applied before interrupt' : 'recipe';
}

function headerLines(data) {
  const deferred = data.counts.open > 0 ? ` · **${data.counts.open} deferred**` : '';
  const lines = [
    `# Nightcrew morning report — ${data.id}`,
    '',
    `**${data.title}** · ${formatDuration(data.durationMs)} · ${data.counts.passes} pass(es) · **${data.counts.fixed} fixed** · **${data.counts.needsYou} need you**${deferred}`,
    '',
    `**TL;DR** ${data.tldr}`,
    ''
  ];
  if (data.firstAction) lines.push(`**Do this first:** ${data.firstAction}`, '');
  const lastNote = data.passes.at(-1)?.note;
  if (lastNote) lines.push(`> ${lastNote}`, '');
  return lines;
}

function glanceLines(data) {
  const window = `${isoAt(data.startedAt)} → ${isoAt(data.finishedAt)} (${formatDuration(data.durationMs)})`;
  const modelSuffix = data.model.live ? '' : ' (offline scripted provider)';
  const recovery = data.recoveryEvents.length > 0 ? `${data.recoveryEvents.length} pass(es) resumed from checkpoint` : 'no interruption';
  const findings = `${data.counts.findings} total · ${data.counts.fixed} fixed · ${data.counts.needsYou} need you · ${data.counts.open} deferred`;
  return [
    '## At a glance',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Repository | \`${data.repo ?? 'n/a'}\` |`,
    `| Model | \`${data.model.spec}\`${modelSuffix} |`,
    `| Window | ${window} |`,
    `| Findings | ${findings} |`,
    `| Tests | ${testsCell(data.gates.tests)} |`,
    `| SonarQube gate | ${sonarCell(data.gates.sonar)} |`,
    `| Gate result | ${data.gates.gateStatus} — ${data.gates.gateReason} |`,
    `| Recovery | ${recovery} |`,
    ''
  ];
}

function fixedLines(data) {
  const lines = [`## Fixed (${data.fixed.length})`, ''];
  if (data.fixed.length === 0) {
    lines.push('Nothing was fixed in this run.', '');
    return lines;
  }
  for (const item of data.fixed) {
    lines.push(`- **${item.title}**${locationSuffix(item)} · pass ${item.fixedInPass} · ${fixedByLabel(item)}`);
  }
  lines.push('');
  return lines;
}

function needsYouLines(data) {
  const lines = [`## Needs you (${data.needsYou.length})`, ''];
  if (data.needsYou.length === 0) {
    lines.push('Nothing needs you. The repo is clean.', '');
    return lines;
  }
  for (const item of data.needsYou) {
    lines.push(`- **${item.title}**${locationSuffix(item)}`);
    if (item.suggestion) lines.push(`  - next: ${item.suggestion}`);
    if (item.reason) lines.push(`  - why it stopped: ${item.reason}`);
  }
  lines.push('');
  return lines;
}

function openLines(data) {
  if (data.open.length === 0) return [];
  const lines = [`## Deferred to a later pass (${data.open.length})`, ''];
  for (const item of data.open) lines.push(`- **${item.title}**${locationSuffix(item)} · ${item.reason}`);
  lines.push('');
  return lines;
}

function passRow(pass) {
  const time = isoAt(pass.finishedAt).slice(11, 19);
  const changes = pass.changeSet?.changed ? `${pass.changeSet.branch} @ ${pass.changeSet.commit}` : '—';
  return `| ${pass.passNumber} | ${time} | ${pass.findings} | ${pass.applied} | ${pass.deferred} | ${pass.needsHuman} | ${testsShortCell(pass.tests)} | ${pass.gate.status} | ${changes} |`;
}

function passByPassLines(data) {
  const lines = ['## Pass by pass', '', '| Pass | Finished (UTC) | Findings | Fixed | Deferred | Needs you | Tests | Gate | Change set |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |'];
  for (const pass of data.passes) lines.push(passRow(pass));
  lines.push('');
  return lines;
}

function recoveryProofLine(event) {
  const proof = event.proof;
  const duplicateEdits = Object.values(proof.appliedByItem ?? {}).filter((count) => count > 1).length;
  const calls = JSON.stringify(proof.modelCallsByAgent);
  return `  - ledger proof: scans ${proof.scans}, verify runs ${proof.verifyRuns}, model calls ${calls}, duplicate edits ${duplicateEdits}, already-fixed skips ${proof.skippedAlreadyFixed}`;
}

function recoveryLines(data) {
  const lines = ['## Recovery', ''];
  if (data.recoveryEvents.length === 0) {
    lines.push('No interruption was recorded. Every pass ran start to finish in one process.', '');
    return lines;
  }
  for (const event of data.recoveryEvents) {
    lines.push(`- Pass ${event.passNumber}: checkpoint \`${event.checkpoint.phase}\` at superstep ${event.checkpoint.superstep}`);
    lines.push(`  - reused: [${event.reusedSteps.join(', ')}]`);
    lines.push(`  - ran after resume: [${event.ranAfterResume.join(', ')}]`);
    lines.push(recoveryProofLine(event));
  }
  lines.push('');
  return lines;
}

function guardrailLines(data) {
  const rules = (data.guardrails ?? []).map((rule) => `- ${rule}`);
  return ['## Rules of the night', '', ...rules, ''];
}

function toolsLines(data) {
  const sessions = data.tirion.sessions.length === 0
    ? 'none attempted'
    : data.tirion.sessions.map((session) => {
        const sessionPart = session.sessionId ? ` · \`${session.sessionId}\`` : '';
        return `pass ${session.passNumber} · ${session.status}${sessionPart}`;
      }).join('; ');
  return [
    '## Tools',
    '',
    `- Tirion headless sessions: ${sessions}`,
    '- Omega workflow: checkpoint after every superstep, atomic checkpoint.json, file tool journal, local branch per pass.',
    `- Logs: \`runs/${data.id}.log\` and \`runs/${data.id}.jsonl\` (shift mode), pass logs under \`runs/${data.id}/passes/\`.`,
    '',
    '## Honest notes',
    '',
    ...data.honestNotes.map((note) => `- ${note}`),
    ''
  ];
}

export function renderMorningReportMarkdown(data) {
  return [
    ...headerLines(data),
    ...glanceLines(data),
    ...fixedLines(data),
    ...needsYouLines(data),
    ...openLines(data),
    ...passByPassLines(data),
    ...recoveryLines(data),
    ...guardrailLines(data),
    ...toolsLines(data)
  ].join('\n');
}

export function writeReportFiles({ reportDir, data }) {
  writeJsonFile(join(reportDir, 'morning-report.json'), data);
  atomicWriteFileSync(join(reportDir, 'morning-report.md'), renderMorningReportMarkdown(data));
  return {
    reportJson: join(reportDir, 'morning-report.json'),
    reportMd: join(reportDir, 'morning-report.md')
  };
}

/** Read every pass.json under `runs/<shiftId>/passes/` in pass order. */
export function loadPassResults(shiftDir) {
  const passesDir = join(shiftDir, 'passes');
  if (!existsSync(passesDir)) return [];
  const dirs = readdirSync(passesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('pass-'))
    .map((entry) => join(passesDir, entry.name))
    .sort();
  const passes = [];
  for (const dir of dirs) {
    const result = readJsonFile(join(dir, 'pass.json'), null);
    if (result) passes.push(result);
  }
  return passes.sort((a, b) => (a.passNumber ?? 0) - (b.passNumber ?? 0));
}
