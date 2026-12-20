import { spawn as nodeSpawn } from 'node:child_process';
import { extractJsonObject, tailLines, truncate } from './util.js';

const MAX_CAPTURE = 1024 * 1024;

function runProcess(spawnImpl, bin, args, { cwd, timeoutMs, env, stdinText = null }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let child;
    try {
      child = spawnImpl(bin, args, { cwd, env, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ status: null, signal: null, stdout, stderr, error, timedOut, durationMs: 0 });
      return;
    }
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, stdout, stderr, timedOut, durationMs: Date.now() - started });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, Math.max(1000, timeoutMs));
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < MAX_CAPTURE) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < MAX_CAPTURE) stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => finish({ status: null, signal: null, error }));
    child.on('close', (code, signal) => finish({ status: code, signal, error: null }));
    if (stdinText !== null && child.stdin) {
      child.stdin.end(stdinText);
    } else {
      child.stdin?.end();
    }
  });
}

function outcomeOf(parsed, timedOut) {
  if (typeof parsed?.outcome === 'string') return parsed.outcome;
  return timedOut ? 'timeout' : 'unknown';
}

function failureKind(result) {
  if (result.unavailable) return 'unavailable';
  if (result.timedOut) return 'timeout';
  return 'failed';
}

/**
 * Adapter for Tirion, Sonar's coding agent, in headless mode:
 * `tirion --prompt <text> --cd <repo> --timeout <s> --prompt-permission-mode fail-on-ask --format result-json`.
 * Session JSON goes to `runs/tirion/` by the caller; the adapter only returns facts.
 */
export function createTirion({ bin, timeoutMs = 240000, spawnImpl = nodeSpawn, env = process.env }) {
  const usable = typeof bin === 'string' && bin !== '' && bin !== 'none';
  const runImpl = spawnImpl;

  async function version() {
    if (!usable) return null;
    const result = await runProcess(runImpl, bin, ['--version'], { cwd: undefined, timeoutMs: 8000, env });
    if (result.error || result.status !== 0) return null;
    return truncate(result.stdout.trim().split('\n')[0] ?? '', 120);
  }

  async function runFix({ workRepo, prompt }) {
    if (!usable) {
      return { ok: false, unavailable: true, error: 'Tirion binary is not configured.' };
    }
    const seconds = Math.max(30, Math.round(timeoutMs / 1000));
    const args = [
      '--prompt',
      prompt,
      '--cd',
      workRepo,
      '--timeout',
      String(seconds),
      '--prompt-permission-mode',
      'fail-on-ask',
      '--format',
      'result-json'
    ];
    const result = await runProcess(runImpl, bin, args, { cwd: workRepo, timeoutMs: timeoutMs + 5000, env });
    if (result.error) {
      const code = result.error.code;
      if (code === 'ENOENT' || code === 'EACCES') {
        return { ok: false, unavailable: true, error: `Tirion binary not runnable: ${bin}`, durationMs: result.durationMs };
      }
      return { ok: false, error: truncate(result.error.message, 300), durationMs: result.durationMs };
    }
    const parsed = extractJsonObject(result.stdout);
    const outcome = outcomeOf(parsed, result.timedOut);
    const failed = result.timedOut || result.status !== 0 || ['error', 'failed', 'cancelled', 'timeout'].includes(outcome);
    return {
      ok: !failed,
      unavailable: false,
      failureKind: failed ? failureKind({ unavailable: false, timedOut: result.timedOut }) : null,
      exitCode: result.status,
      signal: result.signal,
      timedOut: result.timedOut,
      outcome,
      finalText: truncate(parsed?.final_text ?? '', 1200),
      sessionId: typeof parsed?.session_id === 'string' ? parsed.session_id : null,
      usage: parsed?.usage && typeof parsed.usage === 'object' ? parsed.usage : null,
      stderrTail: tailLines(result.stderr, 12).slice(-1500),
      durationMs: result.durationMs
    };
  }

  return { bin: usable ? bin : null, usable, version, runFix };
}
