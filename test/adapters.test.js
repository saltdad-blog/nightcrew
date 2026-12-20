import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createTirion } from '../src/tirion.js';
import { createSonarClient } from '../src/sonar.js';
import { parseTestCounts, runTestGate } from '../src/test-gate.js';
import { currentBranch, ensureWorkCopy, initBaseline, runGit, saveChangeSet } from '../src/git.js';
import { cleanup, makeFakeBin, quietEnv, SAMPLE_REPO, tempDir, writeTree } from './helpers.js';

function startServer(handler) {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

test('tirion adapter: missing binary is reported as unavailable', async () => {
  const none = createTirion({ bin: 'none' });
  assert.equal(none.usable, false);
  assert.equal(await none.version(), null);
  const result = await none.runFix({ workRepo: '/tmp', prompt: 'x' });
  assert.equal(result.ok, false);
  assert.equal(result.unavailable, true);

  const missing = createTirion({ bin: '/definitely/not/tirion', env: quietEnv() });
  assert.equal(await missing.version(), null);
  const missingResult = await missing.runFix({ workRepo: '/tmp', prompt: 'x' });
  assert.equal(missingResult.ok, false);
  assert.equal(missingResult.unavailable, true);
});

test('tirion adapter: fake binary handles version, success, failure, timeout and non-JSON', async () => {
  const dir = tempDir('tirion-');
  try {
    const fakeOk = makeFakeBin(
      dir,
      'tirion-ok',
      `const args = process.argv.slice(2);
if (args.includes('--version')) { process.stdout.write('tirion 0.2.0-fake\\n'); process.exit(0); }
process.stdout.write(JSON.stringify({ outcome: 'completed', final_text: 'Fixed the flag.', session_id: 'ses_test_1', usage: { total_cost_usd: 0.01 } }));`
    );
    const tirion = createTirion({ bin: fakeOk, timeoutMs: 1000, env: quietEnv() });
    assert.equal(await tirion.version(), 'tirion 0.2.0-fake');
    const ok = await tirion.runFix({ workRepo: dir, prompt: 'fix it' });
    assert.equal(ok.ok, true);
    assert.equal(ok.outcome, 'completed');
    assert.equal(ok.sessionId, 'ses_test_1');
    assert.equal(ok.finalText, 'Fixed the flag.');
    assert.deepEqual(ok.usage, { total_cost_usd: 0.01 });
    assert.equal(ok.exitCode, 0);

    const fakeFail = makeFakeBin(dir, 'tirion-fail', `process.stderr.write('permission_fail: needs network\\n'); process.stdout.write('{"outcome":"failed"}'); process.exit(1);`);
    const failing = createTirion({ bin: fakeFail, timeoutMs: 1000, env: quietEnv() });
    const failed = await failing.runFix({ workRepo: dir, prompt: 'fix it' });
    assert.equal(failed.ok, false);
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.outcome, 'failed');
    assert.match(failed.stderrTail, /permission_fail/);

    const fakeText = makeFakeBin(dir, 'tirion-text', `process.stdout.write('not json at all'); process.exit(0);`);
    const textOnly = createTirion({ bin: fakeText, timeoutMs: 1000, env: quietEnv() });
    const textResult = await textOnly.runFix({ workRepo: dir, prompt: 'x' });
    assert.equal(textResult.ok, true);
    assert.equal(textResult.outcome, 'unknown');
    assert.equal(textResult.sessionId, null);

    const fakeHang = makeFakeBin(dir, 'tirion-hang', `setTimeout(() => {}, 60000);`);
    const hanging = createTirion({ bin: fakeHang, timeoutMs: 1000, env: quietEnv() });
    const timedOut = await hanging.runFix({ workRepo: dir, prompt: 'x' });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.timedOut, true);
    assert.equal(timedOut.outcome, 'timeout');

    const fakeVersionFail = makeFakeBin(dir, 'tirion-vfail', `process.exit(2);`);
    assert.equal(await createTirion({ bin: fakeVersionFail, env: quietEnv() }).version(), null);
  } finally {
    cleanup(dir);
  }
});

test('sonar client reads the quality gate and issues, and handles config and errors', async () => {
  const seen = [];
  const { server, url } = await startServer((request, response) => {
    seen.push({ url: request.url, auth: request.headers.authorization });
    if (request.url.startsWith('/api/qualitygates/project_status')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        projectStatus: {
          status: 'OK',
          conditions: [{ metricKey: 'new_coverage', status: 'OK', actualValue: '91.2', errorThreshold: '80', comparator: 'LT' }]
        }
      }));
      return;
    }
    if (request.url.startsWith('/api/issues/search')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        total: 2,
        issues: [
          { key: 'i1', type: 'CODE_SMELL', rule: 'js:S1', severity: 'MAJOR', component: 'proj:src/a.js', line: 3, message: 'x'.repeat(300) },
          { key: 'i2', type: 'BUG', rule: 'js:S2', severity: 'LOW', component: 'proj:src/b.js', message: 'bug' }
        ]
      }));
      return;
    }
    if (request.url.startsWith('/api/fail')) {
      response.writeHead(503);
      response.end('nope');
      return;
    }
    response.writeHead(404);
    response.end('missing');
  });
  try {
    const config = { token: 'secret-token', projectKey: 'saltdad_proj', organization: 'org', branch: 'main', apiUrl: `${url}/` };
    const client = createSonarClient({ config });
    assert.equal(client.configured, true);
    assert.deepEqual(client.validate(), []);
    const status = await client.fetchStatus();
    assert.equal(status.checked, true);
    assert.equal(status.gate.status, 'OK');
    assert.equal(status.gate.conditions[0].metric, 'new_coverage');
    assert.equal(status.gate.conditions[0].actual, '91.2');
    assert.equal(status.issues.total, 2);
    assert.equal(status.issues.bySeverity.MAJOR, 1);
    assert.equal(status.issues.bySeverity.LOW, 1);
    assert.equal(status.issues.bySeverity.INFO, 0);
    assert.equal(status.issues.top[0].file, 'src/a.js');
    assert.ok(status.issues.top[0].message.length <= 200);
    assert.equal(status.issues.top[1].line, null);
    assert.match(seen[0].auth, /^Basic /);
    assert.equal(Buffer.from(seen[0].auth.slice(6), 'base64').toString('utf8'), 'secret-token:');
    assert.match(seen[0].url, /branch=main/);
    assert.match(seen[1].url, /componentKeys=saltdad_proj/);

    const unconfigured = createSonarClient({ config: { token: '', projectKey: '', branch: 'main', apiUrl: url } });
    assert.equal(unconfigured.configured, false);
    const skipped = await unconfigured.fetchStatus();
    assert.equal(skipped.checked, false);
    assert.match(skipped.reason, /not set/);

    const badConfig = createSonarClient({ config: { token: 't', projectKey: 'bad key!', organization: 'bad org', branch: 'bad branch?', apiUrl: 'file://x' } });
    assert.equal(badConfig.validate().length, 4);
    const invalid = await badConfig.fetchStatus();
    assert.equal(invalid.checked, false);
    assert.match(invalid.reason, /unsupported characters/);

    const gateFailServer = await startServer((request, response) => {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end('{}');
    });
    try {
      const broken = createSonarClient({ config: { ...config, apiUrl: gateFailServer.url } });
      const brokenStatus = await broken.fetchStatus();
      assert.equal(brokenStatus.checked, false);
      assert.match(brokenStatus.reason, /Quality gate request failed: SonarQube API returned HTTP 500/);
    } finally {
      gateFailServer.server.close();
    }

    const issuesFailServer = await startServer((request, response) => {
      if (request.url.startsWith('/api/qualitygates')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ projectStatus: { status: 'ERROR', conditions: [] } }));
        return;
      }
      response.writeHead(403);
      response.end('{}');
    });
    try {
      const partial = createSonarClient({ config: { ...config, apiUrl: issuesFailServer.url } });
      const partialStatus = await partial.fetchStatus();
      assert.equal(partialStatus.checked, true);
      assert.equal(partialStatus.gate.status, 'ERROR');
      assert.equal(partialStatus.issues, null);
      assert.match(partialStatus.issuesError, /Issue search failed/);
    } finally {
      issuesFailServer.server.close();
    }

    const throwing = createSonarClient({ config, fetchImpl: async () => { throw new Error('network down'); } });
    const thrown = await throwing.fetchStatus();
    assert.equal(thrown.checked, false);
    assert.match(thrown.reason, /network down/);
  } finally {
    server.close();
  }
});

test('test gate parses counts and runs the target repo tests', async () => {
  assert.deepEqual(parseTestCounts('# pass 3\n# fail 1\n'), { passed: 3, failed: 1 });
  assert.deepEqual(parseTestCounts('ℹ pass 4\nℹ fail 0\n'), { passed: 4, failed: 0 });
  assert.deepEqual(parseTestCounts('nothing'), { passed: null, failed: null });

  const ok = await runTestGate({ workRepo: SAMPLE_REPO, env: quietEnv(), timeoutMs: 30000 });
  assert.equal(ok.ran, true);
  assert.equal(ok.ok, true);
  assert.equal(ok.passed, 3);
  assert.equal(ok.failed, 0);

  const dir = tempDir('testgate-');
  try {
    assert.deepEqual(await runTestGate({ workRepo: dir, env: quietEnv() }), { ran: false, ok: true, reason: 'no test script in package.json', durationMs: 0 });
    writeTree(dir, { 'package.json': 'not json' });
    assert.equal((await runTestGate({ workRepo: dir, env: quietEnv() })).ran, false);
    writeTree(dir, { 'package.json': JSON.stringify({ scripts: { test: 'node -e "process.exit(1)"' } }) });
    const failing = await runTestGate({ workRepo: dir, env: quietEnv(), timeoutMs: 10000 });
    assert.equal(failing.ran, true);
    assert.equal(failing.ok, false);
    assert.equal(failing.exitCode, 1);

    writeTree(dir, { 'package.json': JSON.stringify({ scripts: { test: 'node -e "setTimeout(() => {}, 5000)"' } }) });
    const slow = await runTestGate({ workRepo: dir, env: quietEnv(), timeoutMs: 1000 });
    assert.equal(slow.ran, true);
    assert.equal(slow.ok, false);
    assert.equal(slow.timedOut, true);

    const spawnError = await runTestGate({
      workRepo: dir,
      env: quietEnv(),
      spawnImpl: () => {
        throw new Error('spawn exploded');
      }
    });
    assert.equal(spawnError.ok, false);
    assert.match(spawnError.error, /spawn exploded/);
    const childError = await runTestGate({
      workRepo: dir,
      env: quietEnv(),
      spawnImpl: () => {
        const handlers = {};
        return {
          stdout: { on: () => {} },
          stderr: { on: () => {} },
          kill: () => {},
          on: (name, handler) => {
            handlers[name] = handler;
            if (name === 'error') setImmediate(() => handler(new Error('ENOENT')));
          }
        };
      }
    });
    assert.equal(childError.ok, false);
    assert.match(childError.error, /ENOENT/);
  } finally {
    cleanup(dir);
  }
});

test('git helpers: work copy, baseline, change set and patch', () => {
  const dir = tempDir('git-');
  try {
    const source = join(dir, 'source');
    writeTree(source, { 'README.md': 'hello\n', 'node_modules/skip.js': 'x', '.git/HEAD': 'x' });
    const workRepo = join(dir, 'work', 'repo');
    const fresh = ensureWorkCopy({ sourceRepo: source, workRepo, fresh: true });
    assert.equal(fresh.reused, false);
    assert.equal(existsSync(join(workRepo, 'node_modules')), false);
    assert.equal(existsSync(join(workRepo, '.git')), true);
    writeFileSync(join(workRepo, 'extra.txt'), 'x');
    const reused = ensureWorkCopy({ sourceRepo: source, workRepo, fresh: false });
    assert.equal(reused.reused, true);
    assert.equal(existsSync(join(workRepo, 'extra.txt')), true);
    const again = ensureWorkCopy({ sourceRepo: source, workRepo, fresh: true });
    assert.equal(again.reused, false);
    assert.equal(existsSync(join(workRepo, 'extra.txt')), false);
    assert.throws(() => ensureWorkCopy({ sourceRepo: join(dir, 'missing'), workRepo, fresh: true }), /does not exist/);

    assert.equal(currentBranch(workRepo), 'main');
    initBaseline(workRepo);
    const cleanSet = saveChangeSet({ workRepo, passId: 'p1', patchFile: join(dir, 'p1.patch') });
    assert.equal(cleanSet.changed, false);

    writeFileSync(join(workRepo, 'README.md'), 'hello changed\n');
    const patchFile = join(dir, 'changes.patch');
    const changeSet = saveChangeSet({ workRepo, passId: 'p1', patchFile });
    assert.equal(changeSet.changed, true);
    assert.equal(changeSet.branch, 'nightcrew/p1');
    assert.deepEqual(changeSet.files, ['README.md']);
    assert.match(readFileSync(patchFile, 'utf8'), /hello changed/);
    assert.equal(currentBranch(workRepo), 'nightcrew/p1');
    assert.match(runGit(['--version'], workRepo).stdout, /git version/);

    const broken = saveChangeSet({ workRepo: join(dir, 'missing-repo'), passId: 'p', patchFile: null });
    assert.equal(broken.changed, false);
  } finally {
    cleanup(dir);
  }
});
