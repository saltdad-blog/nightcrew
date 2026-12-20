import { appendJsonLine, isoAt, readJsonLines } from './util.js';

/**
 * Append-only effects ledger. Every outside effect (scan, model call, fix, Tirion
 * session, test run, commit) writes one line with an idempotency-friendly shape, so a
 * crash drill can count exactly what happened before and after a restart.
 */
export function createLedger({ filePath, passId, shiftId, clock }) {
  function record(type, data = {}) {
    const entry = {
      ts: isoAt(clock.now()),
      epochMs: clock.now(),
      passId,
      shiftId,
      type,
      ...data
    };
    if (filePath) appendJsonLine(filePath, entry);
    return entry;
  }

  function readAll() {
    return filePath ? readJsonLines(filePath) : [];
  }

  function count(predicate) {
    return readAll().filter(predicate).length;
  }

  return { record, readAll, count, filePath };
}

export function summariseLedger(filePath) {
  const entries = readJsonLines(filePath);
  const scans = entries.filter((entry) => entry.type === 'tool.scan').length;
  const verifyRuns = entries.filter((entry) => entry.type === 'tool.verify.start').length;
  const modelCalls = entries.filter((entry) => entry.type === 'model.call');
  const appliedFixes = entries.filter((entry) => entry.type === 'fix.applied');
  const skipped = entries.filter((entry) => entry.type === 'fix.skipped');
  const tirionRuns = entries.filter((entry) => entry.type === 'tirion.result');
  return {
    entries: entries.length,
    scans,
    verifyRuns,
    modelCalls: modelCalls.length,
    modelCallsByAgent: modelCalls.reduce((acc, entry) => {
      acc[entry.agent] = (acc[entry.agent] ?? 0) + 1;
      return acc;
    }, {}),
    appliedFixes: appliedFixes.length,
    appliedByItem: appliedFixes.reduce((acc, entry) => {
      acc[entry.itemId] = (acc[entry.itemId] ?? 0) + 1;
      return acc;
    }, {}),
    skippedAlreadyFixed: skipped.filter((entry) => entry.reason === 'already-fixed').length,
    tirionRuns: tirionRuns.length,
    tirionSessions: tirionRuns.map((entry) => entry.sessionId).filter(Boolean)
  };
}
