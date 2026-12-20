import { scanFlagDrift } from './flag-drift.js';
import { scanLinks } from './links.js';
import { scanLockDrift } from './lock-drift.js';
import { scanScriptDrift } from './script-drift.js';
import { scanTodos } from './todos.js';

const SEVERITY_RANK = { high: 0, medium: 1, low: 2 };

export const SCANNERS = [
  { name: 'script-drift', run: scanScriptDrift },
  { name: 'links', run: scanLinks },
  { name: 'lock-drift', run: scanLockDrift },
  { name: 'flag-drift', run: scanFlagDrift },
  { name: 'todos', run: scanTodos }
];

function summarise(findings) {
  const byKind = {};
  const bySeverity = { high: 0, medium: 0, low: 0 };
  const byAction = { apply: 0, tirion: 0, needs_human: 0 };
  for (const finding of findings) {
    byKind[finding.kind] = (byKind[finding.kind] ?? 0) + 1;
    bySeverity[finding.severity] = (bySeverity[finding.severity] ?? 0) + 1;
    byAction[finding.suggestedAction] = (byAction[finding.suggestedAction] ?? 0) + 1;
  }
  return { byKind, bySeverity, byAction };
}

/**
 * Run every deterministic scanner over the repository and return findings in a stable
 * order. Nothing here mutates the repo or calls a model.
 */
export function scanRepo(repoDir) {
  const findings = [];
  const scannerErrors = [];
  for (const scanner of SCANNERS) {
    try {
      findings.push(...scanner.run(repoDir));
    } catch (error) {
      scannerErrors.push({ scanner: scanner.name, error: error.message });
    }
  }
  findings.sort(
    (a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) || a.id.localeCompare(b.id)
  );
  return { findings, stats: summarise(findings), scannerErrors };
}

/** True while the repository still produces this exact finding. */
export function findingStillPresent(repoDir, findingId) {
  return scanRepo(repoDir).findings.some((finding) => finding.id === findingId);
}
