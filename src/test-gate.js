import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tailLines } from './util.js';

const MAX_CAPTURE = 512 * 1024;

export function parseTestCounts(output) {
  const text = String(output ?? '');
  const pass = /(?:^#\s*pass\s+(\d+)|ℹ\s+pass\s+(\d+))/m.exec(text);
  const fail = /(?:^#\s*fail\s+(\d+)|ℹ\s+fail\s+(\d+))/m.exec(text);
  return {
    passed: pass ? Number.parseInt(pass[1] ?? pass[2], 10) : null,
    failed: fail ? Number.parseInt(fail[1] ?? fail[2], 10) : null
  };
}

function readTestScript(workRepo) {
  const packageFile = join(workRepo, 'package.json');
  if (!existsSync(packageFile)) return null;
  try {
    const pkg = JSON.parse(readFileSync(packageFile, 'utf8'));
    return typeof pkg?.scripts?.test === 'string' ? pkg.scripts.test : null;
  } catch {
    return null;
  }
}

/**
 * Run the target repository's own test command in its working copy. A failure or a
 * timeout is a failed gate, not a crashed shift.
 */
export function runTestGate({
  workRepo,
  timeoutMs = 180000,
  spawnImpl = nodeSpawn,
  env = process.env,
  npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm'
}) {
  const script = readTestScript(workRepo);
  if (!script) {
    return Promise.resolve({ ran: false, ok: true, reason: 'no test script in package.json', durationMs: 0 });
  }
  return new Promise((resolve) => {
    const started = Date.now();
    let output = '';
    let timedOut = false;
    let settled = false;
    let child;
    try {
      child = spawnImpl(npmBin, ['test', '--silent'], {
        cwd: workRepo,
        env: { ...env, CI: '1' },
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (error) {
      resolve({ ran: true, ok: false, exitCode: null, passed: null, failed: null, durationMs: 0, outputTail: '', error: error.message });
      return;
    }
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const counts = parseTestCounts(output);
      resolve({
        ran: true,
        timedOut,
        passed: counts.passed,
        failed: counts.failed,
        outputTail: tailLines(output, 25).slice(-3000),
        durationMs: Date.now() - started,
        ...result
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, Math.max(1000, timeoutMs));
    const collect = (chunk) => {
      if (output.length < MAX_CAPTURE) output += chunk.toString('utf8');
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    child.on('error', (error) => finish({ ok: false, exitCode: null, error: error.message }));
    child.on('close', (code, signal) => finish({ ok: code === 0 && !timedOut, exitCode: code, signal }));
  });
}
