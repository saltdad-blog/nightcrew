import { appendJsonLine, appendTextLine, isoAt, utcStamp } from './util.js';

/**
 * The readable run log: one JSONL line per event, plus a plain-text line for the
 * events a human wakes up to read. Both share timestamps from the injected clock.
 */
export function createShiftLog({ jsonlPath, textPath, shiftId, clock, mirror = null }) {
  let lastHeartbeatMinute = -1;

  function write(type, data, text) {
    const epochMs = clock.now();
    const record = { ts: isoAt(epochMs), epochMs, shiftId, type, ...data };
    if (jsonlPath) appendJsonLine(jsonlPath, record);
    if (textPath && text) appendTextLine(textPath, `[${utcStamp(epochMs)}] ${text}`);
    if (mirror) mirror(type, data, text);
    return record;
  }

  return {
    event(type, data = {}, text = null) {
      return write(type, data, text);
    },
    /** Heartbeats go to JSONL every beat and to the text log every `textEveryBeats`. */
    heartbeat(data, beatIndex, textEvery = 5, text = null) {
      const writeText = beatIndex === 0 || beatIndex % textEvery === 0;
      return write('heartbeat', { ...data, beat: beatIndex }, writeText ? text : null);
    },
    /** Reset the heartbeat dedupe window when a pass starts or ends. */
    resetHeartbeat() {
      lastHeartbeatMinute = -1;
    },
    getLastHeartbeatMinute: () => lastHeartbeatMinute,
    setLastHeartbeatMinute: (value) => {
      lastHeartbeatMinute = value;
    }
  };
}

/** A no-op log used by unit tests that only exercise a single helper. */
export function createNullLog() {
  return {
    event: () => null,
    heartbeat: () => null,
    resetHeartbeat: () => {},
    getLastHeartbeatMinute: () => -1,
    setLastHeartbeatMinute: () => {}
  };
}
