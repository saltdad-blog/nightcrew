import { readFileSync } from 'node:fs';
import { atomicWriteFileSync, resolveInside } from './util.js';

/**
 * Apply one deterministic text fix. Running it twice is safe: if the target text is
 * already there, the function reports `already-fixed` and writes nothing.
 */
export function applyTextFix(repoDir, fix) {
  if (!fix || fix.type !== 'replace-text') {
    return { status: 'error', error: 'Unsupported fix type.' };
  }
  let fileAbs;
  try {
    fileAbs = resolveInside(repoDir, fix.file);
  } catch (error) {
    return { status: 'error', error: error.message };
  }
  let content;
  try {
    content = readFileSync(fileAbs, 'utf8');
  } catch (error) {
    return { status: 'error', error: `Cannot read ${fix.file}: ${error.message}` };
  }
  const lines = content.split('\n');
  const lineIndex = fix.line - 1;
  if (lineIndex < 0 || lineIndex >= lines.length) {
    return { status: 'error', error: `Line ${fix.line} is outside ${fix.file}.` };
  }
  const original = lines[lineIndex];
  const start = fix.column - 1;
  if (original.slice(start, start + fix.to.length) === fix.to) {
    return { status: 'already-fixed', file: fix.file, line: fix.line, to: fix.to };
  }
  const atColumn = original.slice(start, start + fix.from.length);
  if (atColumn === fix.from) {
    lines[lineIndex] = original.slice(0, start) + fix.to + original.slice(start + fix.from.length);
    atomicWriteFileSync(fileAbs, lines.join('\n'));
    return { status: 'applied', file: fix.file, line: fix.line, from: fix.from, to: fix.to };
  }
  if (original.includes(fix.to)) {
    return { status: 'already-fixed', file: fix.file, line: fix.line, to: fix.to };
  }
  const fallbackIndex = original.indexOf(fix.from);
  if (fallbackIndex !== -1) {
    lines[lineIndex] = original.slice(0, fallbackIndex) + fix.to + original.slice(fallbackIndex + fix.from.length);
    atomicWriteFileSync(fileAbs, lines.join('\n'));
    return { status: 'applied', file: fix.file, line: fix.line, from: fix.from, to: fix.to };
  }
  return { status: 'error', error: `Anchor text "${fix.from}" not found at ${fix.file}:${fix.line}.` };
}
