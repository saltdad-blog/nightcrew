import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  appendJsonLine,
  appendTextLine,
  asCount,
  atomicWriteFileSync,
  ensureDir,
  extractJsonObject,
  formatDuration,
  isInside,
  isNonEmptyString,
  isoAt,
  pad,
  padStart,
  positiveNumber,
  readJsonFile,
  readJsonLines,
  relativeTo,
  resolveInside,
  safeParseJson,
  shortHash,
  tailLines,
  toAbsolute,
  toPosix,
  truncate,
  utcStamp,
  writeJsonFile
} from '../src/util.js';
import { cleanup, tempDir } from './helpers.js';

test('paths and strings helpers', () => {
  assert.equal(toPosix('a/b'), 'a/b');
  assert.equal(relativeTo('/root', '/root/docs/a.md'), 'docs/a.md');
  assert.equal(shortHash('abc').length, 12);
  assert.equal(shortHash('abc'), shortHash('abc'));
  assert.notEqual(shortHash('abc'), shortHash('abd'));
  assert.equal(truncate('abcdef', 4), 'abc…');
  assert.equal(truncate('abc', 5), 'abc');
  assert.equal(tailLines('a\nb\nc\nd', 2), 'c\nd');
  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(65000), '1m 5s');
  assert.equal(formatDuration(3726000), '1h 2m 6s');
  assert.equal(utcStamp(Date.parse('2026-12-21T00:00:01Z')), '2026-12-21 00:00:01 UTC');
  assert.equal(isoAt(0), '1970-01-01T00:00:00.000Z');
  assert.equal(asCount(3), 3);
  assert.equal(asCount('x'), 0);
  assert.equal(isNonEmptyString(' a '), true);
  assert.equal(isNonEmptyString('  '), false);
  assert.equal(isNonEmptyString(3), false);
  assert.equal(pad('a', 3), 'a  ');
  assert.equal(padStart('a', 3), '  a');
  assert.equal(positiveNumber('--x', '2'), 2);
  assert.equal(positiveNumber('--x', '0', { allowZero: true }), 0);
  assert.throws(() => positiveNumber('--x', '0'), /Invalid value/);
  assert.equal(toAbsolute('/base', 'x'), join('/base', 'x'));
  assert.equal(toAbsolute('/base', '/abs'), '/abs');
});

test('JSON and JSONL helpers round-trip', () => {
  const dir = tempDir('util-');
  try {
    const jsonFile = join(dir, 'nested', 'data.json');
    writeJsonFile(jsonFile, { a: 1 });
    assert.deepEqual(readJsonFile(jsonFile), { a: 1 });
    assert.equal(readJsonFile(join(dir, 'missing.json'), 'fallback'), 'fallback');
    assert.equal(readJsonFile(join(dir, 'missing.json')), undefined);
    atomicWriteFileSync(join(dir, 'bad.json'), 'not json');
    assert.throws(() => readJsonFile(join(dir, 'bad.json')), /Cannot parse JSON/);
    atomicWriteFileSync(join(dir, 'x.txt'), 'hello');
    assert.equal(readFileSync(join(dir, 'x.txt'), 'utf8'), 'hello');
    ensureDir(join(dir, 'made'));
    assert.equal(existsSync(join(dir, 'made')), true);
    const linesFile = join(dir, 'lines.jsonl');
    appendJsonLine(linesFile, { n: 1 });
    appendJsonLine(linesFile, { n: 2 });
    appendTextLine(join(dir, 'lines.txt'), 'one');
    assert.deepEqual(readJsonLines(linesFile), [{ n: 1 }, { n: 2 }]);
    assert.deepEqual(readJsonLines(join(dir, 'none.jsonl')), []);
    const corrupt = join(dir, 'corrupt.jsonl');
    atomicWriteFileSync(corrupt, '{"ok":true}\nnot json\n');
    assert.deepEqual(readJsonLines(corrupt)[1], { unparsed: 'not json' });
  } finally {
    cleanup(dir);
  }
});

test('path containment helpers', () => {
  assert.equal(resolveInside('/root/a', 'b/c.txt'), '/root/a/b/c.txt');
  assert.throws(() => resolveInside('/root/a', '../escape.txt'), /escapes workspace/);
  assert.equal(isInside('/root/a', '/root/a/b'), true);
  assert.equal(isInside('/root/a', '/root/ab'), false);
  assert.equal(isInside('/root/a', '/root/a'), true);
});

test('JSON extraction and safe parsing', () => {
  assert.deepEqual(extractJsonObject('prefix {"a":1,"b":[2]} suffix'), { a: 1, b: [2] });
  assert.equal(extractJsonObject('no json here'), undefined);
  assert.equal(extractJsonObject(42), undefined);
  assert.equal(extractJsonObject('[1,2,3]'), undefined);
  assert.equal(extractJsonObject('{broken'), undefined);
  assert.deepEqual(safeParseJson('{"a":2}', null), { a: 2 });
  assert.equal(safeParseJson('nope', 'fallback'), 'fallback');
  assert.equal(safeParseJson(undefined, 'fallback'), 'fallback');
  assert.equal(safeParseJson('null', 'fallback'), null);
});
