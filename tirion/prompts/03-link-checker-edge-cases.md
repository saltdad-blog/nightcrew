In nightcrew, review `src/scanners/links.js` (manual Markdown link parser, heading slugging, closest-anchor via edit distance) and `test/scanners.test.js`.

Task:
1. Add at least 4 new edge-case tests to `test/scanners.test.js` for `findLinks`, `anchorsOf` or `scanLinks` — pick real risks, for example: two links on one line, an image inside a link, a heading containing code or punctuation, a link target with spaces or parentheses (should be skipped, not crash), a link to a directory, an anchor with uppercase letters.
2. Run `npm test`. If any new test exposes a genuine bug in links.js, fix it with the smallest possible change and keep the test. If a behaviour is a deliberate limit, assert the current behaviour and note it in a short comment.
3. Do not change examples/rotting-service (the sample repo's 8 findings are asserted in test/scanners.test.js).
4. Run `npm run lint && npm test` and paste the summary. No new dependencies.
