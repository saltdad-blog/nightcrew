import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { findingStillPresent, scanRepo } from '../src/scanners/index.js';
import { scanScriptDrift } from '../src/scanners/script-drift.js';
import { anchorsOf, findLinks, markdownFiles, scanLinks, slugHeading } from '../src/scanners/links.js';
import { scanLockDrift } from '../src/scanners/lock-drift.js';
import { scanFlagDrift } from '../src/scanners/flag-drift.js';
import { scanTodos } from '../src/scanners/todos.js';
import { cleanup, SAMPLE_REPO, tempDir, writeTree } from './helpers.js';

test('sample repo produces the expected eight findings', () => {
  const result = scanRepo(SAMPLE_REPO);
  const ids = result.findings.map((finding) => finding.id);
  assert.deepEqual(ids, [
    'script-drift:README.md:demo',
    'broken-anchor:README.md:CHANGELOG.md#v120',
    'broken-anchor:README.md:docs/ops.md#configuraton',
    'broken-link:README.md:docs/architecture.png',
    'broken-link:README.md:docs/deploy.md',
    'doc-flag-drift:src/server.js:--port',
    'lock-drift:tiny-log',
    'todo:src/server.js:5'
  ]);
  assert.equal(result.stats.byAction.apply, 3);
  assert.equal(result.stats.byAction.tirion, 1);
  assert.equal(result.stats.byAction.needs_human, 4);
  assert.deepEqual(result.scannerErrors, []);
  assert.equal(findingStillPresent(SAMPLE_REPO, 'script-drift:README.md:demo'), true);
  assert.equal(findingStillPresent(SAMPLE_REPO, 'no-such-finding'), false);
});

test('script drift: single candidate gets a fix, ambiguous or missing gets needs_human', () => {
  const dir = tempDir('script-');
  try {
    writeTree(dir, {
      'package.json': JSON.stringify({ scripts: { 'demo:local': 'node x', 'build:web': 'x', 'build:api': 'x', start: 'x' } }),
      'README.md': 'Run `npm run demo` then `npm run build` and `npm run nope`.\n'
    });
    const findings = scanScriptDrift(dir);
    const byId = new Map(findings.map((finding) => [finding.id, finding]));
    assert.equal(byId.get('script-drift:README.md:demo').suggestedAction, 'apply');
    assert.equal(byId.get('script-drift:README.md:demo').fix.to, 'npm run demo:local');
    assert.equal(byId.get('script-drift:README.md:build').suggestedAction, 'needs_human');
    assert.equal(byId.get('script-drift:README.md:nope').suggestedAction, 'needs_human');
    assert.match(byId.get('script-drift:README.md:build').suggestion, /Pick one of/);
  } finally {
    cleanup(dir);
  }
});

test('script drift: tolerates missing or invalid package.json and README', () => {
  const dir = tempDir('script2-');
  try {
    assert.deepEqual(scanScriptDrift(dir), []);
    writeTree(dir, { 'package.json': '{broken', 'README.md': '`npm run demo`\n' });
    assert.deepEqual(scanScriptDrift(dir), []);
    writeTree(dir, { 'package.json': '{"scripts":{}}' });
    const noCandidates = scanScriptDrift(dir);
    assert.equal(noCandidates.length, 1);
    assert.match(noCandidates[0].suggestion, /Add the script/);
  } finally {
    cleanup(dir);
  }
});

test('links: anchors, slugs, html anchors and fenced blocks', () => {
  assert.equal(slugHeading('Hello, World!'), 'hello-world');
  assert.equal(slugHeading('1.2.0'), '120');
  const anchors = anchorsOf(['# Title', '## Configuration', '### Trailing ###', '```', '# Not a heading', '```', '<a name="Custom"></a>'].join('\n'));
  assert.equal(anchors.has('title'), true);
  assert.equal(anchors.has('configuration'), true);
  assert.equal(anchors.has('trailing'), true);
  assert.equal(anchors.has('not-a-heading'), false);
  assert.equal(anchors.has('custom'), true);
});

test('links: findLinks parses text, images and skips malformed links', () => {
  const links = findLinks('See [docs](docs/a.md#x) and ![img](a.png) plus [no link] and [broken](');
  assert.equal(links.length, 2);
  assert.equal(links[0].text, 'docs');
  assert.equal(links[0].target, 'docs/a.md#x');
  assert.equal(links[0].isImage, false);
  assert.equal(links[1].isImage, true);
  assert.equal(links[1].target, 'a.png');
});

test('links: broken files, images, anchors, closest anchor, ignored targets', () => {
  const dir = tempDir('links-');
  try {
    writeTree(dir, {
      'README.md': [
        '# Readme',
        '[ok](docs/guide.md#setup)',
        '[bad anchor](docs/guide.md#setpu)',
        '[far anchor](docs/guide.md#zzzzzz)',
        '[ambiguous](docs/guide.md#a)',
        '[missing](docs/nope.md)',
        '![diagram](docs/missing.png)',
        '[external](https://example.com)',
        '[template](docs/{{name}}.md)',
        '[same page](#readme)',
        '[same page bad](#readme2)',
        '```',
        '[inside fence](docs/nope.md)',
        '```',
        'See [guide](docs/guide.md).'
      ].join('\n'),
      'docs/guide.md': ['# Guide', '## Setup', '## AA', '## AB', '<a id="Anchor"></a>', '[back](../README.md)'].join('\n'),
      'docs/empty.md': '# Empty\n'
    });
    const findings = scanLinks(dir);
    const byTarget = new Map(findings.map((finding) => [finding.id, finding]));
    assert.equal(byTarget.has('broken-anchor:README.md:docs/guide.md#setpu'), true);
    assert.equal(byTarget.get('broken-anchor:README.md:docs/guide.md#setpu').suggestedAction, 'apply');
    assert.equal(byTarget.get('broken-anchor:README.md:docs/guide.md#setpu').fix.to, '#setup');
    assert.equal(byTarget.get('broken-anchor:README.md:docs/guide.md#zzzzzz').suggestedAction, 'needs_human');
    assert.equal(byTarget.get('broken-anchor:README.md:docs/guide.md#a').suggestedAction, 'needs_human');
    assert.equal(byTarget.get('broken-link:README.md:docs/nope.md').suggestedAction, 'needs_human');
    assert.equal(byTarget.get('broken-link:README.md:docs/missing.png').kind, 'missing-image');
    assert.equal(byTarget.has('broken-anchor:README.md:#readme'), false);
    assert.equal(byTarget.has('broken-anchor:README.md:#readme2'), true);
    assert.equal(byTarget.has('broken-link:README.md:docs/nope.md') && findings.filter((f) => f.id === 'broken-link:README.md:docs/nope.md').length, 1);
    assert.equal(markdownFiles(dir).includes('docs/empty.md'), true);
    assert.equal(scanLinks(join(dir, 'does-not-exist')).length, 0);
  } finally {
    cleanup(dir);
  }
});

test('lock drift: missing lockfile, missing dependency and clean lockfile', () => {
  const dir = tempDir('lock-');
  try {
    assert.deepEqual(scanLockDrift(join(dir, 'none')), []);
    writeTree(dir, { 'package.json': '{"dependencies":{"a":"1.0.0"}}' });
    assert.equal(scanLockDrift(dir)[0].id, 'lock-drift:missing-lockfile');
    writeTree(dir, {
      'package-lock.json': JSON.stringify({ packages: { '': { dependencies: { b: '1.0.0' }, devDependencies: {} } } })
    });
    const findings = scanLockDrift(dir);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].id, 'lock-drift:a');
    writeTree(dir, {
      'package.json': '{"dependencies":{"a":"1.0.0"},"devDependencies":{"c":"2.0.0"}}',
      'package-lock.json': JSON.stringify({ packages: { '': { dependencies: { a: '1.0.0' }, devDependencies: { c: '2.0.0' } } } })
    });
    assert.deepEqual(scanLockDrift(dir), []);
    writeTree(dir, { 'package.json': 'not json', 'package-lock.json': '{}' });
    assert.deepEqual(scanLockDrift(dir), []);
    writeTree(dir, { 'package.json': '{"dependencies":{"a":"1.0.0"}}', 'package-lock.json': 'not json' });
    assert.deepEqual(scanLockDrift(dir), []);
  } finally {
    cleanup(dir);
  }
});

test('flag drift: documented flags missing from source become Tirion items', () => {
  const dir = tempDir('flag-');
  try {
    writeTree(dir, {
      'README.md': ['# App', '```bash', 'node src/server.js --port 8080 --verbose', 'node missing.js --x', '```', '`node src/server.js --outside`'].join('\n'),
      'src/server.js': '// reads only PORT\n'
    });
    const findings = scanFlagDrift(dir);
    assert.equal(findings.length, 2);
    assert.equal(findings[0].id, 'doc-flag-drift:src/server.js:--port');
    assert.equal(findings[0].suggestedAction, 'tirion');
    assert.match(findings[0].tirionPrompt, /--port/);
    assert.equal(findings[1].id, 'doc-flag-drift:src/server.js:--verbose');
    writeTree(dir, { 'src/server.js': "const flag = '--port'; const v = '--verbose';" });
    assert.deepEqual(scanFlagDrift(dir), []);
    assert.deepEqual(scanFlagDrift(join(dir, 'missing')), []);
  } finally {
    cleanup(dir);
  }
});

test('task comments scanner finds markers and handles missing src', () => {
  const dir = tempDir('todo-');
  try {
    assert.deepEqual(scanTodos(join(dir, 'missing')), []);
    writeTree(dir, {
      'src/app.js': ['// TODO: first thing', '// FIXME fix me */', '// nothing here', 'const a = 1;'].join('\n'),
      'src/readme.txt': 'TODO: not a source file\n',
      'node_modules/x.js': '// TODO ignored\n'
    });
    const findings = scanTodos(dir);
    assert.equal(findings.length, 2);
    assert.equal(findings[0].id, 'todo:src/app.js:1');
    assert.match(findings[0].title, /first thing/);
    assert.equal(findings[1].id, 'todo:src/app.js:2');
    assert.match(findings[1].title, /fix me/);
  } finally {
    cleanup(dir);
  }
});
