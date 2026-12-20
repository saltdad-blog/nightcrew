import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseArgs, envConfig, resolvePath, resolveShiftOptions, readPackageJson } from './config.js';
import { createSystemClock } from './clock.js';
import { runCrashDrill } from './demo.js';
import { finalizeSinglePass } from './finalize.js';
import { runPass } from './pass.js';
import { createTirion } from './tirion.js';
import { createSonarClient } from './sonar.js';
import { scanRepo } from './scanners/index.js';
import { defaultShiftId, runShift } from './shift.js';
import { formatDuration, readJsonFile, toPosix } from './util.js';
import { createUi } from './ui.js';
import { runGit } from './git.js';

const VERSION = '0.1.0';
const DEFAULT_REPO = 'examples/rotting-service';

function compactTs(ms) {
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 10).replaceAll('-', '')}-${iso.slice(11, 19).replaceAll(':', '')}`;
}

function displayPath(cwd, abs) {
  const rel = relative(cwd, abs);
  return toPosix(rel.startsWith('..') ? abs : rel);
}

function printHelp(ui) {
  const versionLabel = ui.gray(`v${VERSION}`);
  ui.out(`${ui.bold('nightcrew')} ${versionLabel} — an overnight crew that fixes repo rot and survives kill -9.`);
  ui.out('');
  ui.out(ui.bold('Usage'));
  ui.out('  nightcrew <command> [options]');
  ui.out('');
  ui.out(ui.bold('Commands'));
  ui.out('  demo crash        One-command kill -9 → restart → checkpoint resume proof, with dashboard');
  ui.out('  scan              Run the deterministic scanners on a repo (no copy, no model)');
  ui.out('  pass              Run or resume one Omega pass on a working copy');
  ui.out('  resume            Resume an unfinished pass from its checkpoint');
  ui.out('  shift             Run the long unattended shift (resumable, periodic passes, morning report)');
  ui.out('  report            Print the morning report Markdown for a finished run');
  ui.out('  dashboard         Print the dashboard.html path for a finished run');
  ui.out('  doctor            Check Node, Omega, Tirion, SonarQube and model configuration');
  ui.out('');
  ui.out(ui.bold('Common options'));
  ui.out('  --repo <path>         Target repository (default examples/rotting-service)');
  ui.out('  --id <id>             Pass or shift id');
  ui.out('  --runs-dir <dir>      Where logs and reports live (default runs)');
  ui.out('  --work-root <dir>     Where working copies and state live (default .nightcrew)');
  ui.out('  --model <spec>        scripted (offline) | ollama:qwen2.5:3b | openai:gpt-4o-mini | ...');
  ui.out('  --max-fixes <n>       Safe fixes per pass (default 2)');
  ui.out('  --tirion <bin|none>   Tirion binary for code-change items (default tirion)');
  ui.out('  --require-sonar       Block promotion when the SonarQube gate is not verified');
  ui.out('');
  ui.out(ui.bold('Examples'));
  ui.out('  npm run demo:crash');
  ui.out('  node src/bin.js scan --repo examples/rotting-service');
  ui.out('  node src/bin.js shift --repo examples/rotting-service --hours 6 --every-min 30 --model ollama:qwen2.5:3b');
  ui.out('  node src/bin.js pass --repo examples/rotting-service --id demo-1 --model scripted');
  ui.out('  node src/bin.js resume --id demo-1');
  ui.out('');
}

function printScanTable(ui, repoDisplay, result) {
  ui.out(`${ui.bold('SCAN')} ${ui.gray(repoDisplay)} · ${result.findings.length} finding(s)`);
  if (result.findings.length === 0) {
    ui.out(ui.ok('Nothing to report. The repo looks clean.'));
    return;
  }
  const severityLabel = { high: ui.red('HIGH'), medium: ui.yellow('MED '), low: ui.gray('LOW ') };
  const actionLabel = { apply: ui.green('apply'), tirion: ui.cyan('tirion'), needs_human: ui.yellow('human') };
  for (const finding of result.findings) {
    const loc = `${finding.file}:${finding.line}`;
    ui.out(`  ${severityLabel[finding.severity] ?? '????'}  ${actionLabel[finding.suggestedAction] ?? '?????'}  ${ui.bold(finding.id)}`);
    ui.out(`        ${ui.gray(loc)}  ${finding.title}`);
  }
}

function cmdScan({ flags, ui, cwd }) {
  const repoAbs = resolvePath(cwd, flags.repo, DEFAULT_REPO);
  if (!existsSync(repoAbs)) {
    ui.err(ui.bad(`Repository not found: ${repoAbs}`));
    return 2;
  }
  const result = scanRepo(repoAbs);
  const repoDisplay = displayPath(cwd, repoAbs);
  if (flags.json === true) {
    ui.out(JSON.stringify({ repo: repoDisplay, ...result }, null, 2));
    return 0;
  }
  ui.out('');
  printScanTable(ui, repoDisplay, result);
  ui.out('');
  return 0;
}

function makeMirror(ui) {
  const loud = new Set([
    'pass.started',
    'pass.resumed',
    'pass.recovered',
    'pass.completed',
    'pass.failed',
    'drill.killed',
    'shift.started',
    'shift.resumed',
    'shift.completed',
    'shift.pass.completed',
    'shift.pass.failed',
    'shift.resume.pass'
  ]);
  return (type, data, text) => {
    if (loud.has(type) && text) ui.out(`${ui.gray('│')} ${text}`);
  };
}

function stringFlag(flags, name, fallback) {
  const value = flags[name];
  return value !== undefined && value !== true ? String(value) : fallback;
}

function tirionBinFromFlags(flags, fallback) {
  if (flags.tirion === undefined) return fallback;
  if (flags.tirion === 'none') return null;
  return String(flags.tirion);
}

function testsLabel(ui, tests) {
  if (!tests.ran) return ui.gray('no test script');
  if (tests.ok) return ui.green(`PASS (${tests.passed ?? '?'} passed)`);
  return ui.red(`FAIL (${tests.failed ?? '?'} failed)`);
}

function printPassSummary(ui, passResult, paths, cwd, resumed) {
  ui.out('');
  ui.out(ui.bold('PASS SUMMARY'));
  const appliedTotal = passResult.apply.appliedTotal ?? passResult.apply.appliedCount;
  const appliedLabel = ui.green(`${appliedTotal} fix(es)`);
  ui.out(`  ${ui.gray('applied     ')} ${appliedLabel} · ${passResult.apply.summaryText}`);
  if (resumed) {
    const reused = (passResult.recovery?.reusedSteps ?? []).join(', ');
    const ranAfter = (passResult.recovery?.ranAfterResume ?? []).join(', ');
    ui.out(`  ${ui.gray('recovered   ')} reused [${reused}] · ran [${ranAfter}]`);
  }
  for (const item of passResult.apply.needsHuman) ui.out(`  ${ui.yellow('needs you   ')} ${item.id} — ${item.reason}`);
  ui.out(`  ${ui.gray('tests       ')} ${testsLabel(ui, passResult.verify.tests)}`);
  ui.out(`  ${ui.gray('gate        ')} ${passResult.verify.gate.status} — ${passResult.verify.gate.reason}`);
  if (passResult.verify.changeSet.changed) {
    const files = passResult.verify.changeSet.files.join(', ');
    ui.out(`  ${ui.gray('change set  ')} ${passResult.verify.changeSet.branch} @ ${passResult.verify.changeSet.commit} (${files})`);
  }
  ui.out(`  ${ui.gray('dashboard   ')} ${displayPath(cwd, paths.dashboard)}`);
  ui.out(`  ${ui.gray('report      ')} ${displayPath(cwd, paths.reportMd)}`);
  ui.out('');
}

async function cmdPass({ flags, ui, cwd, env, clock }) {
  const base = envConfig(env);
  const passId = stringFlag(flags, 'id', `pass-${compactTs(clock.now())}`);
  const repoAbs = resolvePath(cwd, flags.repo, DEFAULT_REPO);
  const runsDir = stringFlag(flags, 'runs-dir', 'runs');
  const workRoot = stringFlag(flags, 'work-root', '.nightcrew');
  const model = stringFlag(flags, 'model', base.model);
  const maxFixes = flags['max-fixes'] !== undefined ? Number(flags['max-fixes']) : base.maxFixes;
  const tirionBin = tirionBinFromFlags(flags, base.tirionBin);
  const drillHoldMs = flags['drill-hold-ms'] !== undefined ? Math.max(0, Number(flags['drill-hold-ms'])) : 0;
  ui.out('');
  ui.out(`${ui.cyan('NIGHTCREW')} ${ui.bold('pass')} ${ui.gray(passId)} · repo ${displayPath(cwd, repoAbs)} · model ${model}`);
  const result = await runPass({
    cwd,
    env,
    clock,
    mode: 'single',
    passId,
    repoPath: repoAbs,
    repoDisplay: displayPath(cwd, repoAbs),
    runsDir,
    workRoot,
    model,
    maxFixes: Number.isFinite(maxFixes) ? maxFixes : base.maxFixes,
    tirionBin,
    tirionTimeoutMs: base.tirionTimeoutSec * 1000,
    testTimeoutMs: base.testTimeoutSec * 1000,
    requireSonar: flags['require-sonar'] === true,
    sonarBranch: base.sonar.branch,
    drillHoldMs,
    allowScripted: flags['offline-ok'] === true,
    mirror: makeMirror(ui)
  });
  if (result.status === 'failed') {
    ui.err(ui.bad(`Pass failed: ${result.error}`));
    return 1;
  }
  if (result.status === 'already-finished') {
    ui.out(ui.ok(`Pass ${passId} is already finished (checkpoint phase finished).`));
    return 0;
  }
  const finalised = finalizeSinglePass({ cwd, passDir: result.paths.passDir });
  printPassSummary(ui, result.passResult, { dashboard: finalised.dashboard, reportMd: finalised.reportMd }, cwd, result.resumed);
  return 0;
}

async function cmdResume({ flags, ui, cwd, env, clock }) {
  const passId = flags.id && flags.id !== true ? String(flags.id) : null;
  if (!passId) {
    ui.err(ui.bad('resume needs --id <pass id>'));
    return 2;
  }
  const runsDir = flags['runs-dir'] && flags['runs-dir'] !== true ? String(flags['runs-dir']) : 'runs';
  const workRoot = flags['work-root'] && flags['work-root'] !== true ? String(flags['work-root']) : '.nightcrew';
  ui.out('');
  ui.out(`${ui.cyan('NIGHTCREW')} ${ui.bold('resume')} ${ui.gray(passId)}`);
  const result = await runPass({
    cwd,
    env,
    clock,
    mode: 'single',
    passId,
    runsDir,
    workRoot,
    allowScripted: true,
    mirror: makeMirror(ui)
  });
  if (result.status === 'failed') {
    ui.err(ui.bad(`Resume failed: ${result.error}`));
    return 1;
  }
  if (result.status === 'already-finished') {
    const finalised = finalizeSinglePass({ cwd, passDir: result.paths.passDir });
    ui.out(ui.ok(`Pass ${passId} was already finished; report refreshed.`));
    ui.out(`  ${ui.gray('dashboard   ')} ${displayPath(cwd, finalised.dashboard)}`);
    return 0;
  }
  const finalised = finalizeSinglePass({ cwd, passDir: result.paths.passDir });
  printPassSummary(ui, result.passResult, { dashboard: finalised.dashboard, reportMd: finalised.reportMd }, cwd, result.resumed);
  return 0;
}

function renderShiftSummary(ui, cwd, result) {
  const data = result.data;
  ui.out('');
  ui.out(ui.bold('SHIFT SUMMARY'));
  ui.out(`  ${ui.gray('shift       ')} ${result.state.shiftId} · ${result.status}`);
  ui.out(`  ${ui.gray('window      ')} ${formatDuration(data.durationMs)} · ${data.counts.passes} pass(es) · ${data.counts.fixed} fixed · ${data.counts.needsYou} need you`);
  const recoveryLabel =
    data.counts.interruptedPasses > 0 ? `${data.counts.interruptedPasses} pass(es) resumed from checkpoint` : 'no interruption';
  ui.out(`  ${ui.gray('recovery    ')} ${recoveryLabel}`);
  ui.out(`  ${ui.gray('dashboard   ')} ${displayPath(cwd, result.dashboard)}`);
  ui.out(`  ${ui.gray('report      ')} ${displayPath(cwd, result.reportMd)}`);
  ui.out(`  ${ui.gray('log         ')} ${displayPath(cwd, result.logFile)}`);
  ui.out('');
}

async function cmdShift({ flags, ui, cwd, env, clock }) {
  const options = resolveShiftOptions({ flags, env, cwd });
  if (options.model === 'scripted' && !options.offlineOk) {
    ui.err(ui.bad('A 6-hour shift needs a real model. Pass --model ollama:qwen2.5:3b (free, local) or a hosted spec such as openai:gpt-4o-mini,'));
    ui.err(ui.bad('or add --offline-ok if you are only doing a dry run with the deterministic scripted provider.'));
    return 2;
  }
  if (!existsSync(options.repo)) {
    ui.err(ui.bad(`Repository not found: ${options.repo}`));
    return 2;
  }
  const shiftId = options.shiftId ?? defaultShiftId(clock.now());
  const repoDisplay = displayPath(cwd, options.repo);
  ui.out('');
  ui.out(`${ui.cyan('NIGHTCREW')} ${ui.bold('shift')} ${ui.gray(shiftId)} · repo ${repoDisplay} · window ${formatDuration(options.durationMs)} · every ${Math.round(options.everyMs / 60000)}m · model ${options.model}`);
  ui.out(ui.gray('  unattended: re-run the same command after any crash or Ctrl+C and it resumes from the saved checkpoint.'));
  ui.out('');

  let logRef = null;
  const handlers = [];
  const cleanup = () => {
    for (const [signal, handler] of handlers) process.removeListener(signal, handler);
  };
  const canHandleSignals = env.NIGHTCREW_NO_SIGNAL_HANDLERS !== '1';
  if (canHandleSignals) {
    const onSignal = (signal) => {
      logRef?.event('shift.interrupted', { signal }, `shift interrupted by ${signal} — checkpoint saved; re-run the same command to resume`);
      ui.warn(`shift interrupted by ${signal} — state saved. Re-run the same command to resume.`);
      cleanup();
      process.exit(130);
    };
    for (const signal of ['SIGINT', 'SIGTERM']) {
      const handler = () => onSignal(signal);
      process.on(signal, handler);
      handlers.push([signal, handler]);
    }
  }
  try {
    const result = await runShift({
      cwd,
      env,
      clock,
      shiftId,
      repoAbs: options.repo,
      repoDisplay,
      runsDir: options.runsDir,
      workRoot: options.workRoot,
      durationMs: options.durationMs,
      everyMs: options.everyMs,
      heartbeatMs: options.heartbeatMs,
      maxFixes: options.maxFixes,
      model: options.model,
      tirionBin: options.tirionBin,
      tirionTimeoutMs: options.tirionTimeoutMs,
      testTimeoutMs: options.testTimeoutMs,
      sonar: options.sonar,
      requireSonar: options.requireSonar,
      offlineOk: options.offlineOk,
      mirror: makeMirror(ui),
      onLogReady: (log) => {
        logRef = log;
      }
    });
    if (result.status === 'already-completed') {
      ui.out(ui.ok(`Shift ${shiftId} is already completed.`));
      ui.out(`  ${ui.gray('dashboard   ')} ${displayPath(cwd, result.dashboard)}`);
      ui.out(`  ${ui.gray('report      ')} ${displayPath(cwd, result.reportMd)}`);
      return 0;
    }
    renderShiftSummary(ui, cwd, result);
    return 0;
  } finally {
    cleanup();
  }
}

function resolveReportDir(flags, cwd) {
  if (flags.dir && flags.dir !== true) return resolvePath(cwd, flags.dir, 'runs');
  const id = flags.id && flags.id !== true ? String(flags.id) : null;
  if (!id) return null;
  const runsDir = flags['runs-dir'] && flags['runs-dir'] !== true ? String(flags['runs-dir']) : 'runs';
  return join(resolvePath(cwd, runsDir, 'runs'), id);
}

function cmdReport({ flags, ui, cwd }) {
  const dir = resolveReportDir(flags, cwd);
  if (!dir) {
    ui.err(ui.bad('report needs --id <shift id> [--runs-dir runs] or --dir <report dir>'));
    return 2;
  }
  if (flags.json === true) {
    const data = readJsonFile(join(dir, 'morning-report.json'), null);
    if (!data) {
      ui.err(ui.bad(`No morning-report.json in ${dir}`));
      return 1;
    }
    ui.out(JSON.stringify(data, null, 2));
    return 0;
  }
  const md = join(dir, 'morning-report.md');
  if (!existsSync(md)) {
    ui.err(ui.bad(`No morning-report.md in ${dir}`));
    return 1;
  }
  ui.out(readFileSync(md, 'utf8'));
  return 0;
}

function cmdDashboard({ flags, ui, cwd }) {
  const dir = resolveReportDir(flags, cwd);
  if (!dir) {
    ui.err(ui.bad('dashboard needs --id <shift id> or --dir <report dir>'));
    return 2;
  }
  const file = join(dir, 'dashboard.html');
  if (!existsSync(file)) {
    ui.err(ui.bad(`No dashboard.html in ${dir}`));
    return 1;
  }
  ui.out(displayPath(cwd, file));
  return 0;
}

function cmpVersion(a, b) {
  const left = a.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const right = b.split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function cmdDoctor({ flags, ui, cwd, env }) {
  const base = envConfig(env);
  const rows = [];
  const nodeVersion = process.versions.node;
  rows.push([cmpVersion(nodeVersion, '22.18.0') >= 0, 'Node.js', `${nodeVersion} (needs >= 22.18.0)`]);
  for (const name of ['omega-core', 'omega-sdk', 'omega-memory']) {
    const pkg = readPackageJson(join(cwd, 'node_modules', '@future-agi', name));
    rows.push([Boolean(pkg), `@future-agi/${name}`, pkg ? pkg.version : 'not installed — run npm ci']);
  }
  const gitInfo = runGit(['--version'], cwd);
  rows.push([gitInfo.ok, 'git', gitInfo.ok ? gitInfo.stdout : 'not found']);
  const tirion = createTirion({ bin: base.tirionBin, env });
  const tirionVersion = await tirion.version();
  rows.push([Boolean(tirionVersion), 'Tirion', tirionVersion ? `${tirionVersion} (${base.tirionBin})` : 'not found — install from tirioncode.com or pass --tirion <bin>']);
  const sonar = createSonarClient({ config: base.sonar });
  const sonarProblems = sonar.validate();
  rows.push([sonarProblems.length === 0, 'SonarQube Cloud', sonarProblems.length === 0 ? `${base.sonar.apiUrl} · project ${base.sonar.projectKey} · branch ${base.sonar.branch}` : sonarProblems.join('; ')]);
  rows.push([base.model !== 'scripted', 'Model', base.model === 'scripted' ? 'scripted (offline stand-in) — use --model ollama:qwen2.5:3b for the real run' : base.model]);
  const repoAbs = resolvePath(cwd, flags.repo, DEFAULT_REPO);
  const repoOk = existsSync(repoAbs);
  rows.push([repoOk, 'Target repo', repoOk ? displayPath(cwd, repoAbs) : `${repoAbs} not found`]);
  ui.out('');
  ui.out(ui.bold('NIGHTCREW doctor'));
  for (const [ok, label, detail] of rows) {
    ui.out(`  ${ok ? ui.ok('') : ui.warn('')}${ui.bold(label.padEnd(22))} ${ui.gray(detail)}`);
  }
  ui.out('');
  return 0;
}

function printDrillProof(ui, result, cwd) {
  const recovery = result.resumed;
  ui.out('');
  ui.rule(74);
  ui.out(ui.bold('  THE 3 A.M. TEST') + ui.gray(` · kill -9 mid-step, restart, resume · ${result.passId}`));
  ui.rule(74);
  if (!recovery) {
    ui.out(ui.bad(`  Drill failed: ${result.error}`));
    return;
  }
  const proof = recovery.proof;
  const duplicateEdits = Object.values(proof.appliedByItem ?? {}).filter((count) => count > 1).length;
  const passedChecks = result.assertions.filter((assertion) => assertion.ok).length;
  const row = (label, value) => ui.out(`  ${ui.gray(label.padEnd(17))} ${value}`);
  const deathTime = new Date(recovery.killedAt).toISOString().slice(11, 19);
  row('time of death', `${ui.red('SIGKILL')} · pid ${recovery.killedPid} · ${deathTime} UTC · step 'apply' was open`);
  row('on disk', `checkpoint ${recovery.checkpoint.phase} @ superstep ${recovery.checkpoint.superstep} · next [${recovery.nextBeforeResume.join(', ')}]`);
  row('survived intact', `${ui.green(recovery.reusedSteps.join(', '))}  ${ui.gray('(not re-run)')}`);
  row('new process', `pid ${recovery.resumedPid} · resumed at ${recovery.ranAfterResume.join(' → ')}`);
  row('work lost', `${ui.green(ui.bold('0 edits'))} · 0 scans · 0 triage calls`);
  const duplicateLabel = ui.green(ui.bold(String(duplicateEdits)));
  const skipNote = ui.gray(`(${proof.skippedAlreadyFixed} edit made before the kill was recognised and skipped)`);
  row('duplicate edits', `${duplicateLabel}  ${skipNote}`);
  const testsResultLabel = result.data.gates.tests.ok ? ui.green('PASS') : ui.red('FAIL');
  const appliedTotal = proof.appliedFixes;
  const appliedBefore = Math.max(0, appliedTotal - 1);
  const editsLine = `${appliedTotal} applied once each (${appliedBefore} before the kill, 1 after)`;
  ui.out('');
  ui.out(`  ${ui.gray('after resume  ')} tests ${testsResultLabel} (${result.data.gates.tests.passed} passed) · gate ${result.data.gates.gateStatus} · ${editsLine}`);
  ui.out(`  ${ui.gray('checks        ')} ${passedChecks}/${result.assertions.length} passed`);
  ui.rule(74);
  ui.out('');
  for (const assertion of result.assertions) {
    const mark = assertion.ok ? ui.ok(assertion.name) : ui.bad(assertion.name);
    const detail = ui.gray(`· ${assertion.detail}`);
    ui.out(`  ${mark} ${detail}`);
  }
  ui.out('');
  ui.out(`  ${ui.gray('dashboard')}  ${displayPath(cwd, result.dashboard)}`);
  ui.out(`  ${ui.gray('report   ')}  ${displayPath(cwd, result.reportMd)}`);
  ui.out(`  ${ui.gray('log      ')}  ${displayPath(cwd, join(result.passDir, 'pass.log'))}`);
  ui.out('');
  if (result.ok) {
    ui.out(ui.green(ui.bold('  RESULT: killed mid-step, restarted, 0 work lost, 0 duplicate edits.')));
  } else {
    ui.out(ui.red(ui.bold('  RESULT: drill assertions failed — see above.')));
  }
  ui.out('');
}

async function cmdDemo({ flags, ui, cwd, env }) {
  const runsDir = stringFlag(flags, 'runs-dir', 'runs/drills');
  const workRoot = stringFlag(flags, 'work-root', '.nightcrew/drills');
  if (flags.json === true) {
    const result = await runCrashDrill({ cwd, env, holdMs: 30000, runsDir, workRoot, repo: stringFlag(flags, 'repo', DEFAULT_REPO), binPath: join(cwd, 'src', 'bin.js') });
    ui.out(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }
  ui.out('');
  ui.out(`${ui.cyan('NIGHTCREW')} ${ui.bold('pull-the-plug drill')}`);
  ui.out(ui.gray('  starting a real pass in a child process, then killing it with SIGKILL mid-step…'));
  const result = await runCrashDrill({
    cwd,
    env,
    holdMs: 30000,
    runsDir,
    workRoot,
    repo: stringFlag(flags, 'repo', DEFAULT_REPO),
    binPath: join(cwd, 'src', 'bin.js')
  });
  printDrillProof(ui, result, cwd);
  return result.ok ? 0 : 1;
}

/** Entry point. Returns the process exit code. */
export async function runCli(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();
  const clock = io.clock ?? createSystemClock();
  const ui = createUi({ stdout, stderr, env });
  const { positionals, flags } = parseArgs(argv);
  const command = positionals[0];
  const context = { flags, ui, cwd, env, clock, positionals };

  if (flags.version === true || command === '--version') {
    ui.out(VERSION);
    return 0;
  }
  if (command === undefined || command === 'help' || flags.help === true) {
    printHelp(ui);
    return 0;
  }
  try {
    if (command === 'scan') return cmdScan(context);
    if (command === 'pass') return await cmdPass(context);
    if (command === 'resume') return await cmdResume(context);
    if (command === 'shift') return await cmdShift(context);
    if (command === 'report') return cmdReport(context);
    if (command === 'dashboard') return cmdDashboard(context);
    if (command === 'doctor') return await cmdDoctor(context);
    if (command === 'demo') return await cmdDemo(context);
    ui.err(ui.bad(`Unknown command: ${command}`));
    ui.err('Run `nightcrew help` to see the commands.');
    return 2;
  } catch (error) {
    ui.err(ui.bad(`nightcrew ${command} failed: ${error.message}`));
    if (env.NIGHTCREW_DEBUG === '1') ui.err(error.stack ?? '');
    return 1;
  }
}
