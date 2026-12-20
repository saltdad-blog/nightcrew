# Build brief (what this project is, for a Tirion session)

Paste this when you want Tirion to get oriented before doing a scoped task in this repo.

```
You are working in the nightcrew repository (Node.js 22 ESM, no TypeScript, no build step).

What it is: an unattended overnight agent crew for repository rot.
- `src/scanners/` are pure file scanners (script-drift, links, lock-drift, flag-drift, todos).
- `src/crew.js` defines a 9-superstep Omega workflow: input → scan_repo → fetch_sonar →
  triage (LLM agent, returns a JSON plan) → apply_fixes (idempotent text recipes + Tirion
  headless for flag-drift) → verify_changes (target tests + SonarQube Cloud quality gate,
  local branch + changes.patch only when promoted) → chronicler (LLM agent, one note) →
  publish_report (pass.json, note.md) → final.
- `src/pass.js` runs or resumes one pass from an Omega checkpoint + file task journal;
  `src/shift.js` schedules passes for hours with heartbeats and resumes the active pass
  after a crash. `src/demo.js` is the kill -9 drill.
- `examples/rotting-service` is a deliberately broken fixture repo. Do not "fix" the
  fixture content; scanners' expected findings are asserted in test/scanners.test.js.

House rules:
- No new runtime dependencies. Node built-ins + @future-agi/* only.
- ESLint 9 + eslint-plugin-sonarjs is enforced: no console in src (use the ui object),
  no nested ternaries, no nested template literals, cognitive complexity <= 18,
  no duplicate string literals, no hard-coded secrets.
- Tests: `node --test "test/**/*.test.js"`; lint: `npm run lint`.
- Never push, never touch .nightcrew/ or runs/.
- When you change a file, run `npm run lint && npm test` and report the result.
```

The first three scoped tasks are in `prompts/01-recovery-review.md`, `02-list-scanners.md`, `03-link-checker-edge-cases.md`. Log every session in `TIRION_LOG.md`.
