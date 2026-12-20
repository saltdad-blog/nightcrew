# Nightcrew morning report — drill-20261220-144245

**Pull-the-plug drill** · 3s · 1 pass(es) · **2 fixed** · **4 need you** · **2 deferred**

**TL;DR** Fixed 2 of 8 finding(s) in 1 pass(es). 4 need you, 2 deferred. One pass was killed mid-step and resumed: 0 edits lost, 0 repeats.

**Do this first:** Restore the image or remove the embed.

> Reviewed 8 findings; fixed 2 with safe recipes (Tirion: not attempted). 4 item(s) need a human. Tests pass (3 passed, 0 failed). SonarQube quality gate: not checked (SONAR_TOKEN / SONAR_PROJECT_KEY not set).

## At a glance

| Metric | Value |
| --- | --- |
| Repository | `examples/rotting-service` |
| Model | `scripted` (offline scripted provider) |
| Window | 2026-12-20T14:42:48.034Z → 2026-12-20T14:42:50.551Z (3s) |
| Findings | 8 total · 2 fixed · 4 need you · 2 deferred |
| Tests | PASS (3 passed, 0 failed) |
| SonarQube gate | not verified (SONAR_TOKEN / SONAR_PROJECT_KEY not set) |
| Gate result | passed_tests_only — tests passed; SonarQube gate not verified |
| Recovery | 1 pass(es) resumed from checkpoint |

## Fixed (2)

- **README runs `npm run demo`, which package.json does not define** — `README.md:10` · pass 1 · applied before interrupt
- **Anchor `#v120` does not exist in CHANGELOG.md** — `README.md:29` · pass 1 · recipe

## Needs you (4)

- **Missing image `docs/architecture.png`** — `README.md:25`
  - next: Restore the image or remove the embed.
  - why it stopped: Not safe to automate; a human should decide.
- **Broken link to `docs/deploy.md`** — `README.md:23`
  - next: Create the page, fix the path, or remove the link.
  - why it stopped: Not safe to automate; a human should decide.
- **`tiny-log` is declared in package.json but missing from package-lock.json** — `package-lock.json:1`
  - next: Run `npm install` and commit the updated package-lock.json, or remove the unused dependency.
  - why it stopped: Not safe to automate; a human should decide.
- **TODO in src/server.js:5 — (auth): add rate limiting to /login before the public launch.** — `src/server.js:5`
  - next: Turn it into an issue (or delete it) when someone has time.
  - why it stopped: Not safe to automate; a human should decide.

## Deferred to a later pass (2)

- **Anchor `#configuraton` does not exist in docs/ops.md** — `README.md:22` · Deferred to a later pass (per-pass fix limit).
- **README documents `--port` for src/server.js, but the code never reads it** — `README.md:18` · Deferred to a later pass (per-pass fix limit).

## Pass by pass

| Pass | Finished (UTC) | Findings | Fixed | Deferred | Needs you | Tests | Gate | Change set |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 14:42:50 | 8 | 2 | 2 | 4 | PASS | passed_tests_only | nightcrew/drill-20261220-144245 @ bd1cc45 |

## Recovery

- Pass 1: checkpoint `after_superstep` at superstep 3
  - reused: [input, scan, sonar, triage]
  - ran after resume: [apply, verify, chronicler, publish, final]
  - ledger proof: scans 1, verify runs 1, model calls {"triage":1,"chronicler":1}, duplicate edits 0, already-fixed skips 1

## Rules of the night

- Works on a copy. The source repository is never edited.
- Read-only outside the copy: SonarQube is queried with GET, nothing is pushed or merged.
- Every code change goes to Tirion with --prompt-permission-mode fail-on-ask; a refused permission stops the attempt.
- Changes are kept as a local branch plus a patch file. A human merges.
- The model writes the triage reasons and the short crew note. Every number in this report is rendered from files and ledgers.

## Tools

- Tirion headless sessions: none attempted
- Omega workflow: checkpoint after every superstep, atomic checkpoint.json, file tool journal, local branch per pass.
- Logs: `runs/drill-20261220-144245.log` and `runs/drill-20261220-144245.jsonl` (shift mode), pass logs under `runs/drill-20261220-144245/passes/`.

## Honest notes

- The model backend was the offline `scripted` provider (deterministic stand-in). For a qualifying run use `--model ollama:qwen2.5:3b` or a hosted provider.
- SonarQube quality gate was not checked: SONAR_TOKEN / SONAR_PROJECT_KEY not set. Changes were promoted on tests alone.
- No code-change item required Tirion in this run.
- One pass was interrupted and resumed from its last checkpoint: reused [input, scan, sonar, triage], ran after resume [apply, verify, chronicler, publish, final].
