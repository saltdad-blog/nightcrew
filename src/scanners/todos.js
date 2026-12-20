import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toPosix } from '../util.js';

const TASK_TAG = /\b(?:TODO|FIXME)\b/;
const SOURCE_EXT = /\.(?:m?js|cjs|ts|tsx)$/;
const MAX_FINDINGS = 20;

function sourceFiles(repoDir) {
  const files = [];
  const walk = (dir, relativeDir, depth) => {
    if (depth > 4 || files.length >= MAX_FINDINGS) return;
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const abs = join(dir, entry.name);
      const rel = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, rel, depth + 1);
      } else if (entry.isFile() && SOURCE_EXT.test(entry.name)) {
        files.push(toPosix(rel));
      }
    }
  };
  walk(join(repoDir, 'src'), 'src', 0);
  return files;
}

/** Task comments (the two classic marker words) in src/. Never auto-resolved: surfaced for a human. */
export function scanTodos(repoDir) {
  const findings = [];
  for (const file of sourceFiles(repoDir)) {
    const lines = readFileSync(join(repoDir, file), 'utf8').split('\n');
    lines.forEach((line, lineIndex) => {
      if (findings.length >= MAX_FINDINGS) return;
      const match = TASK_TAG.exec(line);
      if (!match) return;
      const note = line
        .slice(match.index + match[0].length)
        .replace(/^[\s:-]+/, '')
        .replace(/\*\/\s*$/, '')
        .trim();
      const notePart = note ? ` — ${note}` : '';
      const title = `${match[0]} in ${file}:${lineIndex + 1}${notePart}`;
      findings.push({
        id: `todo:${file}:${lineIndex + 1}`,
        kind: 'todo',
        severity: 'low',
        file,
        line: lineIndex + 1,
        column: match.index + 1,
        title,
        evidence: `${file}:${lineIndex + 1}: ${line.trim()}`,
        suggestion: 'Turn it into an issue (or delete it) when someone has time.',
        suggestedAction: 'needs_human',
        fix: null
      });
    });
  }
  return findings;
}
