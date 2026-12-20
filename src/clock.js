/** Wall clock plus a cancellable sleep. Tests inject a fake clock to run a 6h shift in milliseconds. */
export function createSystemClock() {
  return {
    now: () => Date.now(),
    sleep: (ms, signal) =>
      new Promise((resolve) => {
        if (ms <= 0) {
          resolve();
          return;
        }
        const timer = setTimeout(() => {
          if (signal) signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        function onAbort() {
          clearTimeout(timer);
          resolve();
        }
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
      })
  };
}

/**
 * A virtual clock for tests and dry runs. `sleep` advances time instantly.
 * `advance(ms)` moves the clock without sleeping.
 */
export function createFakeClock(startMs = 0) {
  let current = startMs;
  return {
    now: () => current,
    sleep: async (ms) => {
      current += Math.max(0, ms);
    },
    advance: (ms) => {
      current += ms;
    }
  };
}
