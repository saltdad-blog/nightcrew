import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { atomicWriteFileSync, ensureDir } from './util.js';

const COPY_EXCLUDE = new Set(['node_modules', '.git', '.nightcrew', 'runs', 'coverage']);

const BOT = ['-c', 'user.name=Nightcrew', '-c', 'user.email=nightcrew@localhost'];
const GIT_CANDIDATES = ['/usr/bin/git', '/usr/local/bin/git', '/opt/homebrew/bin/git', 'C:\\Program Files\\Git\\cmd\\git.exe'];

function locateGit() {
  const fromEnv = process.env.NIGHTCREW_GIT;
  if (fromEnv) return fromEnv;
  return GIT_CANDIDATES.find((candidate) => existsSync(candidate)) ?? 'git';
}

const GIT_BIN = locateGit();

function git(args, cwd) {
  const run = spawnSync(GIT_BIN, args, { cwd, encoding: 'utf8', timeout: 60000 });
  return {
    ok: run.status === 0,
    status: run.status,
    stdout: (run.stdout ?? '').trim(),
    stderr: (run.stderr ?? '').trim()
  };
}

/**
 * Copy the target repo into the crew's working directory. `fresh: false` reuses an
 * existing working copy so a resumed pass continues on the files it already fixed.
 */
export function ensureWorkCopy({ sourceRepo, workRepo, fresh = true }) {
  if (!existsSync(sourceRepo)) throw new Error(`Target repository does not exist: ${sourceRepo}`);
  if (existsSync(workRepo)) {
    if (!fresh) return { workRepo, reused: true };
    rmSync(workRepo, { recursive: true, force: true });
  }
  ensureDir(dirname(workRepo));
  cpSync(sourceRepo, workRepo, {
    recursive: true,
    filter: (src) => {
      const name = basename(src);
      return !COPY_EXCLUDE.has(name);
    }
  });
  initBaseline(workRepo);
  return { workRepo, reused: false };
}

/** Start a local git baseline so every pass can show a real diff and commit. */
export function initBaseline(workRepo) {
  if (existsSync(join(workRepo, '.git'))) return;
  git(['init', '-q', '-b', 'main'], workRepo);
  git(['add', '-A'], workRepo);
  git([...BOT, 'commit', '-q', '-m', 'nightcrew: baseline snapshot'], workRepo);
}

/**
 * If the working copy changed, commit it on a local `nightcrew/<passId>` branch and
 * write a patch file. Nothing is pushed; a human merges.
 */
export function saveChangeSet({ workRepo, passId, patchFile }) {
  const status = git(['status', '--porcelain'], workRepo);
  if (!status.ok || status.stdout === '') {
    return { changed: false, branch: null, commit: null, files: [], patchFile: null };
  }
  const before = git(['rev-parse', 'HEAD'], workRepo);
  const branch = `nightcrew/${passId}`.replace(/[^A-Za-z0-9_./-]/g, '-');
  git(['checkout', '-q', '-B', branch], workRepo);
  git(['add', '-A'], workRepo);
  const commit = git([...BOT, 'commit', '-q', '-m', `nightcrew(${passId}): overnight fixes`], workRepo);
  if (!commit.ok) {
    return { changed: true, branch, commit: null, files: [], patchFile: null, error: commit.stderr };
  }
  const files = git(['diff', '--name-only', before.stdout, 'HEAD'], workRepo).stdout.split('\n').filter(Boolean);
  let patchWritten = null;
  if (patchFile && before.ok) {
    const patch = git(['diff', '--binary', before.stdout, 'HEAD'], workRepo);
    if (patch.ok) {
      ensureDir(dirname(patchFile));
      atomicWriteFileSync(patchFile, `${patch.stdout}\n`);
      patchWritten = patchFile;
    }
  }
  const head = git(['rev-parse', '--short', 'HEAD'], workRepo).stdout;
  return { changed: true, branch, commit: head, files, patchFile: patchWritten };
}

export function currentBranch(workRepo) {
  const result = git(['rev-parse', '--abbrev-ref', 'HEAD'], workRepo);
  return result.ok ? result.stdout : null;
}

export { git as runGit, GIT_BIN };
