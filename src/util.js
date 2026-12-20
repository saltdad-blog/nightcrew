import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Normalise a path to forward slashes for reports and finding ids. */
export function toPosix(value) {
  return value.split(sep).join('/');
}

/** Path of `target` relative to `root`, with forward slashes. */
export function relativeTo(root, target) {
  return toPosix(relative(root, target));
}

/** Short, stable content hash used in finding ids. */
export function shortHash(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Write via a temp file + rename so a kill mid-write never leaves a torn file. */
export function atomicWriteFileSync(file, content) {
  ensureDir(dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, file);
}

export function writeJsonFile(file, value) {
  atomicWriteFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function readJsonFile(file, fallback = undefined) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (fallback !== undefined) return fallback;
    throw new Error(`Cannot parse JSON in ${file}: ${error.message}`);
  }
}

export function appendJsonLine(file, value) {
  ensureDir(dirname(file));
  appendFileSync(file, `${JSON.stringify(value)}\n`, 'utf8');
}

export function appendTextLine(file, line) {
  ensureDir(dirname(file));
  appendFileSync(file, `${line}\n`, 'utf8');
}

export function readJsonLines(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return { unparsed: line };
      }
    });
}

/**
 * Resolve `relativePath` inside `root` and refuse anything that escapes it.
 * Returns the absolute path.
 */
export function resolveInside(root, relativePath) {
  const base = resolve(root);
  const target = resolve(base, relativePath);
  if (target !== base && !target.startsWith(base + sep)) {
    throw new Error(`Path escapes workspace: ${relativePath}`);
  }
  return target;
}

export function isInside(root, target) {
  const base = resolve(root);
  const abs = resolve(target);
  return abs === base || abs.startsWith(base + sep);
}

/** Parse the first JSON object found in a model reply. Returns undefined when there is none. */
export function extractJsonObject(text) {
  if (typeof text !== 'string') return undefined;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return undefined;
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function safeParseJson(text, fallback = undefined) {
  if (typeof text !== 'string') return fallback;
  try {
    const value = JSON.parse(text);
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

export function truncate(text, maxLength) {
  const value = String(text ?? '');
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

export function tailLines(text, lineCount) {
  const lines = String(text ?? '').split('\n');
  return lines.slice(-lineCount).join('\n');
}

export function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0 || hours > 0) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(' ');
}

/** `2026-12-21 00:00:00 UTC`, timezone-independent so logs read the same anywhere. */
export function utcStamp(epochMs) {
  const iso = new Date(epochMs).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

export function isoAt(epochMs) {
  return new Date(epochMs).toISOString();
}

export function asCount(value) {
  return Number.isFinite(value) ? value : 0;
}

export function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

export function pad(value, width) {
  return String(value).padEnd(width, ' ');
}

export function padStart(value, width) {
  return String(value).padStart(width, ' ');
}

/** Parse a CLI value as a positive number; throws a readable error otherwise. */
export function positiveNumber(flag, raw, { allowZero = false } = {}) {
  const value = Number(raw);
  const valid = Number.isFinite(value) && (allowZero ? value >= 0 : value > 0);
  if (!valid) throw new Error(`Invalid value for ${flag}: ${raw}`);
  return value;
}

export function toAbsolute(cwd, value) {
  return isAbsolute(value) ? value : join(cwd, value);
}
