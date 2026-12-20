import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const NPM_RUN = /\bnpm run(?:-script)?\s+([A-Za-z0-9:_-]+)/g;

export function listMarkdownFiles(repoDir) {
  const candidates = ['README.md'];
  return candidates.filter((relative) => existsSync(join(repoDir, relative)));
}

function suggestionFor(candidates) {
  if (candidates.length === 1) return `Point the README at the existing \`${candidates[0]}\` script.`;
  if (candidates.length > 1) return `Pick one of: ${candidates.join(', ')}`;
  return 'Add the script to package.json or correct the README command.';
}

/**
 * README says `npm run demo`, package.json has `demo:local` (or nothing). A missing
 * script is the first thing a new contributor hits, so it is a high-severity finding.
 */
export function scanScriptDrift(repoDir) {
  const packagePath = join(repoDir, 'package.json');
  if (!existsSync(packagePath)) return [];
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(packagePath, 'utf8'));
  } catch {
    return [];
  }
  const scripts = Object.keys(pkg.scripts ?? {});
  const findings = [];
  for (const relative of listMarkdownFiles(repoDir)) {
    const lines = readFileSync(join(repoDir, relative), 'utf8').split('\n');
    lines.forEach((line, lineIndex) => {
      for (const match of line.matchAll(NPM_RUN)) {
        const scriptName = match[1];
        if (scripts.includes(scriptName)) continue;
        const raw = match[0];
        const column = match.index + 1;
        const candidates = scripts.filter(
          (name) => name !== scriptName && (name.startsWith(`${scriptName}:`) || name.startsWith(`${scriptName}-`))
        );
        const file = relative;
        const firstLine = lines[lineIndex].trim();
        const base = {
          id: `script-drift:${file}:${scriptName}`,
          kind: 'script-drift',
          severity: 'high',
          file,
          line: lineIndex + 1,
          column,
          title: `README runs \`npm run ${scriptName}\`, which package.json does not define`,
          evidence: `${file}:${lineIndex + 1}: "${firstLine}" — package.json scripts: ${scripts.join(', ') || '(none)'}`,
          suggestion: suggestionFor(candidates)
        };
        if (candidates.length === 1) {
          findings.push({
            ...base,
            suggestedAction: 'apply',
            fix: {
              type: 'replace-text',
              file,
              line: lineIndex + 1,
              column,
              from: raw,
              to: `npm run ${candidates[0]}`
            }
          });
        } else {
          findings.push({ ...base, suggestedAction: 'needs_human', fix: null });
        }
      }
    });
  }
  return findings;
}
