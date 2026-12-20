const CODES = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m'
};

/** Tiny terminal painter. Colour is dropped when NO_COLOR is set or output is not a TTY. */
export function createUi({ stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  const color = Boolean(stdout.isTTY) && !env.NO_COLOR;
  const paint = (code, text) => (color ? `${CODES[code]}${text}${CODES.reset}` : String(text));
  const out = (line = '') => stdout.write(`${line}\n`);
  const err = (line = '') => stderr.write(`${line}\n`);
  const rule = (width = 72) => out(paint('gray', '─'.repeat(width)));
  return {
    color,
    paint,
    out,
    err,
    rule,
    bold: (text) => paint('bold', text),
    dim: (text) => paint('dim', text),
    gray: (text) => paint('gray', text),
    cyan: (text) => paint('cyan', text),
    green: (text) => paint('green', text),
    blue: (text) => paint('blue', text),
    yellow: (text) => paint('yellow', text),
    red: (text) => paint('red', text),
    ok: (text) => paint('green', `✓ ${text}`),
    warn: (text) => paint('yellow', `! ${text}`),
    bad: (text) => paint('red', `✗ ${text}`)
  };
}
