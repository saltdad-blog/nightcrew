import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Dependencies declared in package.json that never made it into package-lock.json.
 * They install differently on CI than on the machine where the edit was made.
 */
export function scanLockDrift(repoDir) {
  const packageFile = join(repoDir, 'package.json');
  if (!existsSync(packageFile)) return [];
  const pkg = readJson(packageFile);
  if (!pkg) return [];
  const declared = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const names = Object.keys(declared);
  if (names.length === 0) return [];
  const lockFile = join(repoDir, 'package-lock.json');
  if (!existsSync(lockFile)) {
    return [
      {
        id: 'lock-drift:missing-lockfile',
        kind: 'lock-drift',
        severity: 'medium',
        file: 'package-lock.json',
        line: 1,
        column: 1,
        title: 'package.json declares dependencies but there is no package-lock.json',
        evidence: `package.json declares ${names.length} package(s): ${names.join(', ')} — no lockfile to pin them`,
        suggestion: 'Run `npm install` and commit package-lock.json.',
        suggestedAction: 'needs_human',
        fix: null
      }
    ];
  }
  const lock = readJson(lockFile);
  if (!lock) return [];
  const root = lock.packages?.[''] ?? null;
  const locked = root ? { ...(root.dependencies ?? {}), ...(root.devDependencies ?? {}) } : lock.dependencies ?? {};
  return names
    .filter((name) => !(name in locked))
    .map((name) => ({
      id: `lock-drift:${name}`,
      kind: 'lock-drift',
      severity: 'medium',
      file: 'package-lock.json',
      line: 1,
      column: 1,
      title: `\`${name}\` is declared in package.json but missing from package-lock.json`,
      evidence: `package.json declares ${name}@${declared[name]}; packages[""].dependencies in package-lock.json has no entry for it`,
      suggestion: 'Run `npm install` and commit the updated package-lock.json, or remove the unused dependency.',
      suggestedAction: 'needs_human',
      fix: null
    }));
}
