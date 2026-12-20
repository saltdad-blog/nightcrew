import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const SAMPLE_REPO = join(ROOT, 'examples', 'rotting-service');

export function tempDir(prefix = 'nightcrew-test-') {
  const base = join(ROOT, '.tmp-tests');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, prefix));
}

export function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true });
}

export function writeTree(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const abs = join(root, relative);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

/** Write a fake executable that runs `jsSource` with this process's Node binary. */
export function makeFakeBin(dir, name, jsSource) {
  const scriptFile = join(dir, `${name}.mjs`);
  const wrapperFile = join(dir, name);
  writeFileSync(scriptFile, jsSource, 'utf8');
  writeFileSync(wrapperFile, `#!/bin/sh\nexec "${process.execPath}" "${scriptFile}" "$@"\n`, 'utf8');
  chmodSync(wrapperFile, 0o755);
  return wrapperFile;
}

export function captureIo() {
  let out = '';
  let err = '';
  return {
    stdout: {
      isTTY: false,
      write: (chunk) => {
        out += chunk;
      }
    },
    stderr: {
      isTTY: false,
      write: (chunk) => {
        err += chunk;
      }
    },
    text: () => out,
    errorText: () => err
  };
}

export function quietEnv(extra = {}) {
  return { PATH: process.env.PATH, HOME: process.env.HOME, NO_COLOR: '1', ...extra };
}
