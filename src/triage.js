import { extractJsonObject, truncate } from './util.js';

const SEVERITY_PRIORITY = { high: 1, medium: 2, low: 3 };
const DECISIONS = new Set(['apply', 'tirion', 'needs_human', 'skip']);

function defaultReason(finding, decision) {
  if (decision === 'apply') return 'Safe text fix with a deterministic recipe.';
  if (decision === 'tirion') return 'Code change; hand this to Tirion and re-run the gates.';
  if (decision === 'skip') return 'Known unresolved item from an earlier pass.';
  return 'Not safe to automate; a human should decide.';
}

/** The policy used when no model is available or the model reply is unusable. */
export function deterministicPlan(findings, known = []) {
  const knownById = new Map(known.map((entry) => [entry.itemId, entry.state]));
  const items = findings
    .map((finding) => {
      const knownState = knownById.get(finding.id);
      let decision = finding.suggestedAction;
      if (knownState === 'needs_human' || knownState === 'tirion_failed') decision = 'skip';
      if (decision === 'apply' && !finding.fix) decision = 'needs_human';
      if (decision === 'tirion' && !finding.tirionPrompt) decision = 'needs_human';
      return {
        id: finding.id,
        decision,
        reason: knownState && decision === 'skip' ? `Known unresolved item (${knownState}); not retried.` : defaultReason(finding, decision),
        priority: SEVERITY_PRIORITY[finding.severity] ?? 3
      };
    })
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  const counts = items.reduce((acc, item) => {
    acc[item.decision] = (acc[item.decision] ?? 0) + 1;
    return acc;
  }, {});
  const parts = Object.entries(counts).map(([decision, count]) => `${count} ${decision}`);
  return {
    summary: items.length === 0 ? 'No findings to triage.' : `Deterministic plan: ${parts.join(', ')}.`,
    items,
    fallbackUsed: true
  };
}

/** The shared instruction block for the Triage agent. */
export const TRIAGE_RULES = [
  'You are the Triage agent in Nightcrew, an overnight repository-care crew.',
  'Read the deterministic findings and the SonarQube snapshot. Decide what to do with each finding.',
  'Reply with ONE JSON object and nothing else, in exactly this shape:',
  '{"summary":"one sentence","items":[{"id":"<finding id>","decision":"apply|tirion|needs_human|skip","reason":"short reason","priority":1}]}',
  'Rules:',
  '- Use only ids that appear in FINDINGS_JSON; return one item per finding.',
  '- "apply" only when the finding has a "fix" object.',
  '- "tirion" only when the finding has a "tirionPrompt".',
  '- "needs_human" for everything else.',
  '- "skip" for a KNOWN_JSON item whose state is needs_human or tirion_failed.',
  '- priority 1 is highest; high severity is 1, medium 2, low 3.'
];

/** Prompt template for the workflow: the runner fills the three {{...}} placeholders. */
export function triagePromptTemplate() {
  return [
    '[[TRIAGE]]',
    ...TRIAGE_RULES,
    'FINDINGS_JSON: {{nodes.scan.content.findingsJson}}',
    'SONAR_JSON: {{nodes.sonar.content.summaryJson}}',
    'KNOWN_JSON: {{nodes.scan.content.knownJson}}'
  ].join('\n');
}

/** Same prompt with real data, used by tests and dry runs. */
export function buildTriagePrompt({ findings, sonar, known }) {
  return [
    '[[TRIAGE]]',
    ...TRIAGE_RULES,
    `FINDINGS_JSON: ${JSON.stringify(findings)}`,
    `SONAR_JSON: ${JSON.stringify(sonar)}`,
    `KNOWN_JSON: ${JSON.stringify(known)}`
  ].join('\n');
}

function readMarkerJson(text, marker) {
  const prefix = `${marker}: `;
  const line = text.split('\n').find((candidate) => candidate.startsWith(prefix));
  if (!line) return undefined;
  try {
    return JSON.parse(line.slice(prefix.length));
  } catch {
    return undefined;
  }
}

/** Turns a model reply into a validated plan. Anything odd falls back to policy. */
export function parseTriageResponse(text, findings, known = []) {
  const fallback = deterministicPlan(findings, known);
  const parsed = extractJsonObject(text);
  if (!parsed || !Array.isArray(parsed.items)) {
    return { ...fallback, fallbackUsed: true, parseError: 'Model reply did not contain a JSON plan.' };
  }
  const byId = new Map();
  for (const raw of parsed.items) {
    if (raw && typeof raw === 'object' && typeof raw.id === 'string') byId.set(raw.id, raw);
  }
  const findingIds = new Set(findings.map((finding) => finding.id));
  let invalidItems = 0;
  const items = findings.map((finding) => {
    const base = fallback.items.find((item) => item.id === finding.id);
    const raw = byId.get(finding.id);
    if (!raw) {
      invalidItems += 1;
      return base;
    }
    let decision = DECISIONS.has(raw.decision) ? raw.decision : base.decision;
    if (decision === 'apply' && !finding.fix) decision = 'needs_human';
    if (decision === 'tirion' && !finding.tirionPrompt) decision = 'needs_human';
    const priority = Number.isInteger(raw.priority) && raw.priority >= 1 && raw.priority <= 9 ? raw.priority : base.priority;
    const reason = typeof raw.reason === 'string' && raw.reason.trim() !== '' ? truncate(raw.reason.trim(), 240) : base.reason;
    return { id: finding.id, decision, reason, priority };
  });
  for (const rawId of byId.keys()) {
    if (!findingIds.has(rawId)) invalidItems += 1;
  }
  items.sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  const summary = typeof parsed.summary === 'string' && parsed.summary.trim() !== '' ? truncate(parsed.summary.trim(), 300) : fallback.summary;
  return { summary, items, fallbackUsed: false, invalidItems };
}

/** Deterministic replies for the offline `scripted` model (tests, dry runs, demos). */
export function scriptedTriageReply(promptText) {
  const findings = readMarkerJson(promptText, 'FINDINGS_JSON') ?? [];
  const known = readMarkerJson(promptText, 'KNOWN_JSON') ?? [];
  const plan = deterministicPlan(findings, known);
  return JSON.stringify({ summary: plan.summary, items: plan.items });
}

export function scriptedReportReply(promptText) {
  const facts = readMarkerJson(promptText, 'FACTS_JSON');
  if (!facts) return 'Crew note unavailable: no facts were passed to the Chronicler.';
  const lines = [];
  const applied = facts.apply?.appliedCount ?? 0;
  const needs = facts.apply?.needsHuman?.length ?? 0;
  const tirion = facts.apply?.tirion?.attempted ? facts.apply.tirion.status : 'not attempted';
  if (facts.scan?.count === 0) {
    lines.push(`Quiet pass for ${facts.repo ?? 'the repository'}: nothing new to fix.`);
  } else {
    lines.push(`Reviewed ${facts.scan?.count ?? 0} findings; fixed ${applied} with safe recipes (Tirion: ${tirion}).`);
  }
  if (needs > 0) lines.push(`${needs} item(s) need a human.`);
  if (facts.verify?.tests?.ran) {
    lines.push(`Tests ${facts.verify.tests.ok ? 'pass' : 'FAIL'} (${facts.verify.tests.passed ?? 0} passed, ${facts.verify.tests.failed ?? 0} failed).`);
  } else {
    lines.push('No test script was found in the target repository.');
  }
  const sonar = facts.verify?.sonar;
  if (sonar?.checked) lines.push(`SonarQube quality gate: ${sonar.gate?.status ?? 'unknown'}.`);
  else lines.push(`SonarQube quality gate: not checked (${sonar?.reason ?? 'not configured'}).`);
  if (facts.verify?.gate?.promoted === false && applied > 0) lines.push('Changes are held back until the gates pass.');
  return lines.join(' ');
}
