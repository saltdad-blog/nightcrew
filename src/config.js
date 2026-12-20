import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { positiveNumber, toAbsolute } from './util.js';

export const DEFAULT_EVERY_MIN = 30;
export const DEFAULT_HEARTBEAT_SEC = 60;
export const DEFAULT_MAX_FIXES = 2;
export const DEFAULT_TIRION_TIMEOUT_SEC = 240;
export const DEFAULT_TEST_TIMEOUT_SEC = 180;
export const DEFAULT_SONAR_API_URL = 'https://sonarcloud.io';
export const DEFAULT_DURATION_HOURS = 6;

/**
 * Parse `--flag value`, `--flag=value` and bare `--flag` tokens.
 * Everything else lands in `_`.
 */
export function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const body = token.slice(2);
    const equals = body.indexOf('=');
    if (equals !== -1) {
      flags[body.slice(0, equals)] = body.slice(equals + 1);
      continue;
    }
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[body] = next;
      index += 1;
    } else {
      flags[body] = true;
    }
  }
  return { positionals, flags };
}

function numberFrom(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** Settings from the environment. Nothing here is a secret value except SONAR_TOKEN. */
export function envConfig(env = process.env) {
  return {
    model: env.NIGHTCREW_MODEL || 'scripted',
    everyMin: numberFrom(env.NIGHTCREW_EVERY_MIN, DEFAULT_EVERY_MIN),
    heartbeatSec: numberFrom(env.NIGHTCREW_HEARTBEAT_SEC, DEFAULT_HEARTBEAT_SEC),
    maxFixes: numberFrom(env.NIGHTCREW_MAX_FIXES, DEFAULT_MAX_FIXES),
    tirionBin: env.TIRION_BIN || 'tirion',
    tirionTimeoutSec: numberFrom(env.TIRION_TIMEOUT_SEC, DEFAULT_TIRION_TIMEOUT_SEC),
    testTimeoutSec: numberFrom(env.NIGHTCREW_TEST_TIMEOUT_SEC, DEFAULT_TEST_TIMEOUT_SEC),
    sonar: {
      token: env.SONAR_TOKEN || '',
      projectKey: env.SONAR_PROJECT_KEY || '',
      organization: env.SONAR_ORGANIZATION || '',
      branch: env.SONAR_BRANCH || 'main',
      apiUrl: env.SONAR_API_URL || DEFAULT_SONAR_API_URL
    }
  };
}

/** Resolve a user-supplied path (flag) or fall back to a default, against `cwd`. */
export function resolvePath(cwd, value, fallback) {
  const raw = value === undefined || value === true ? fallback : value;
  return toAbsolute(cwd, String(raw));
}

export function readPackageJson(dir) {
  try {
    const raw = readFileSync(join(dir, 'package.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed !== null && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function flagString(flags, name, fallback) {
  const value = flags[name];
  return value !== undefined && value !== true ? String(value) : fallback;
}

function resolveDurationMs(flags) {
  if (flags.hours !== undefined) return positiveNumber('--hours', flags.hours) * 3600 * 1000;
  if (flags.minutes !== undefined) return positiveNumber('--minutes', flags.minutes) * 60 * 1000;
  return DEFAULT_DURATION_HOURS * 3600 * 1000;
}

function resolveTirionBin(flags, fallback) {
  if (flags.tirion === undefined) return fallback;
  if (flags.tirion === 'none') return null;
  return String(flags.tirion);
}

export function resolveShiftOptions({ flags, env, cwd }) {
  const base = envConfig(env);
  const everyMin = flags['every-min'] !== undefined ? positiveNumber('--every-min', flags['every-min']) : base.everyMin;
  const heartbeatSec =
    flags['heartbeat-sec'] !== undefined ? positiveNumber('--heartbeat-sec', flags['heartbeat-sec']) : base.heartbeatSec;
  const maxFixes = flags['max-fixes'] !== undefined ? positiveNumber('--max-fixes', flags['max-fixes']) : base.maxFixes;
  return {
    cwd,
    repo: resolvePath(cwd, flags.repo, 'examples/rotting-service'),
    shiftId: flagString(flags, 'id', null),
    runsDir: resolvePath(cwd, flags['runs-dir'], 'runs'),
    workRoot: resolvePath(cwd, flags['work-root'], '.nightcrew'),
    durationMs: resolveDurationMs(flags),
    everyMs: everyMin * 60 * 1000,
    heartbeatMs: heartbeatSec * 1000,
    maxFixes: Math.trunc(maxFixes),
    model: flagString(flags, 'model', base.model),
    tirionBin: resolveTirionBin(flags, base.tirionBin),
    tirionTimeoutMs: base.tirionTimeoutSec * 1000,
    testTimeoutMs: base.testTimeoutSec * 1000,
    sonar: base.sonar,
    offlineOk: flags['offline-ok'] === true,
    requireSonar: flags['require-sonar'] === true
  };
}
