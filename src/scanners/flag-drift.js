import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { isInside, toPosix } from '../util.js';

const NODE_COMMAND = /\bnode\s+([\w./-]+\.(?:m?js|cjs))(?=\s|$)/g;
const FLAG = /--[A-Za-z][A-Za-z0-9-]*/g;

function flagsInFenceLines(lines) {
  const found = [];
  let inFence = false;
  lines.forEach((line, lineIndex) => {
    if (line.trimStart().startsWith('```')) {
      inFence = !inFence;
      return;
    }
    if (inFence) found.push({ line, lineIndex });
  });
  return found;
}

function flagFinding({ line, lineIndex, targetRelative, flag, column }) {
  return {
    id: `doc-flag-drift:${targetRelative}:${flag}`,
    kind: 'doc-flag-drift',
    severity: 'medium',
    file: 'README.md',
    line: lineIndex + 1,
    column,
    title: `README documents \`${flag}\` for ${targetRelative}, but the code never reads it`,
    evidence: `README.md:${lineIndex + 1}: \`${line.trim()}\` — ${targetRelative} contains no "${flag}" handler`,
    suggestion: `Implement \`${flag}\` in ${targetRelative} (or correct the README command).`,
    suggestedAction: 'tirion',
    fix: null,
    tirionPrompt: [
      'Fix a documentation/code drift in this repository.',
      `README.md line ${lineIndex + 1} tells users to run: ${line.trim()}`,
      `But ${targetRelative} never reads the ${flag} flag.`,
      `Implement the ${flag} option in ${targetRelative} with the smallest change: keep the existing environment-variable fallback, validate the value, and export whatever helper makes it testable.`,
      `Add or update a test under test/ that covers the new option, then run the test suite and make sure it passes.`,
      `Only touch ${targetRelative} and files under test/. Do not edit README.md or package.json.`
    ].join('\n')
  };
}

/**
 * Flags a README command passes to a project script (`node src/server.js --port 8080`)
 * that the script never reads. Code has to change here, so this is a Tirion job.
 */
export function scanFlagDrift(repoDir) {
  const readme = join(repoDir, 'README.md');
  if (!existsSync(readme)) return [];
  const findings = [];
  const seen = new Set();
  for (const { line, lineIndex } of flagsInFenceLines(readFileSync(readme, 'utf8').split('\n'))) {
    for (const match of line.matchAll(NODE_COMMAND)) {
      const targetAbs = resolve(repoDir, match[1]);
      if (!isInside(repoDir, targetAbs) || !existsSync(targetAbs) || statSync(targetAbs).isDirectory()) continue;
      const targetRelative = toPosix(relative(repoDir, targetAbs));
      const source = readFileSync(targetAbs, 'utf8');
      const rest = line.slice(match.index + match[0].length);
      for (const flagMatch of rest.matchAll(FLAG)) {
        const flag = flagMatch[0];
        const id = `doc-flag-drift:${targetRelative}:${flag}`;
        if (seen.has(id) || source.includes(flag)) continue;
        seen.add(id);
        const column = match.index + match[0].length + flagMatch.index + 1;
        findings.push(flagFinding({ line, lineIndex, targetRelative, flag, column }));
      }
    }
  }
  return findings;
}
