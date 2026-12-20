import { existsSync } from 'node:fs';
import { appendJsonLine, atomicWriteFileSync, readJsonFile } from './util.js';

/**
 * Persists Omega workflow checkpoints. Each checkpoint is written to a temp file and
 * renamed into place before the runner starts the next superstep, so a kill mid-write
 * leaves the previous checkpoint intact.
 */
export function createCheckpointStore({ checkpointFile, historyFile, clock }) {
  function save(event) {
    if (event.kind !== 'workflow.checkpointed' || !event.checkpoint) return;
    const checkpoint = event.checkpoint;
    atomicWriteFileSync(
      checkpointFile,
      `${JSON.stringify({ workflowRunId: event.workflowRunId, savedAt: clock.now(), checkpoint })}\n`
    );
    if (historyFile) {
      appendJsonLine(historyFile, {
        ts: clock.now(),
        workflowRunId: event.workflowRunId,
        phase: checkpoint.phase,
        superstep: checkpoint.superstep,
        completed: checkpoint.completedNodeIds,
        next: checkpoint.nextNodeIds
      });
    }
  }

  function load() {
    if (!existsSync(checkpointFile)) return null;
    const saved = readJsonFile(checkpointFile, null);
    if (!saved || !saved.checkpoint) return null;
    return saved;
  }

  return { save, load, checkpointFile };
}

export function isTerminalCheckpoint(checkpoint) {
  return Boolean(checkpoint) && (checkpoint.phase === 'finished' || checkpoint.phase === 'failed');
}

export function isResumableCheckpoint(checkpoint) {
  return Boolean(checkpoint) && !isTerminalCheckpoint(checkpoint);
}

/** Human summary of a checkpoint for logs and the dashboard. */
export function describeCheckpoint(checkpoint) {
  if (!checkpoint) return 'no checkpoint';
  return (
    `${checkpoint.phase} @ superstep ${checkpoint.superstep} · ` +
    `done [${(checkpoint.completedNodeIds ?? []).join(', ')}] · ` +
    `next [${(checkpoint.nextNodeIds ?? []).join(', ')}]`
  );
}
