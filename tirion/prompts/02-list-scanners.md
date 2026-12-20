Add a tiny CLI feature to nightcrew:

Add a `--list-scanners` flag to `node src/bin.js scan --list-scanners` that prints the scanner names (one per line: script-drift, links, lock-drift, flag-drift, todos) and exits 0 without scanning, using the existing `ui` object (no console.log in src/).

Acceptance criteria:
- `src/cli.js` handles the flag before any repo access; the list comes from one exported array in `src/scanners/index.js` (export the scanner registry; do not duplicate names as string literals in cli.js).
- Add a test in test/cli.test.js asserting the exit code is 0 and the output lists all five names in order on a temp cwd with no repo (pass `--repo nope/missing` too — it must still exit 0).
- Update the help text in src/cli.js with the new flag.
- `npm run lint` and `npm test` must pass. Follow the house rules: no new dependencies, sonarjs rules (no nested ternary/template, no duplicate string literals, cognitive complexity <= 18).

If anything fails, fix it or revert your own changes with `git checkout -- <file>` and report what failed. Do not touch runs/, .nightcrew/ or examples/.
