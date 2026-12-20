import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { writeDashboard } from './dashboard.js';
import { buildReportData, writeReportFiles } from './report.js';
import { readJsonFile, tailLines, toPosix, writeJsonFile } from './util.js';

/** Build morning-report.md/.json and dashboard.html for a single-pass run directory. */
export function finalizeSinglePass({ cwd, passDir }) {
  const result = readJsonFile(join(passDir, 'pass.json'), null);
  if (!result) throw new Error(`No pass.json in ${passDir}`);
  const data = buildReportData({
    id: result.passId,
    title: result.mode === 'shift' ? `Night shift pass ${result.passNumber}` : 'Pull-the-plug drill',
    mode: result.mode,
    repo: result.repo,
    model: result.model,
    startedAt: result.startedAt,
    finishedAt: result.finishedAt,
    passes: [result],
    interruptions: []
  });
  const logPath = join(passDir, 'pass.log');
  const logText = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
  const logTail = tailLines(logText, 220);
  data.logFile = toPosix(relative(cwd, logPath)).startsWith('..') ? toPosix(logPath) : toPosix(relative(cwd, logPath));
  writeJsonFile(join(passDir, 'morning-report.json'), data);
  writeReportFiles({ reportDir: passDir, data, logTail });
  const dashboard = writeDashboard({ reportDir: passDir, data, log: logTail });
  return {
    data,
    reportMd: join(passDir, 'morning-report.md'),
    reportJson: join(passDir, 'morning-report.json'),
    dashboard,
    passDir: toPosix(relative(cwd, passDir))
  };
}
