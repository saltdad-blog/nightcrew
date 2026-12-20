# Architecture

Nightcrew is one small Node.js program. There is no server, no database and no build step. Everything a run knows is in files on disk, because that is what makes the crash story true.

## One pass, nine Omega supersteps

```
input ─▶ scan_repo ─▶ fetch_sonar ─▶ triage (agent) ─▶ apply_fixes ─▶ verify_changes ─▶ chronicler (agent) ─▶ publish_report ─▶ final
```

| # | node | kind | what it does | side effects |
| --- | --- | --- | --- | --- |
| 1 | `input` | transform | passes repo path, pass id, shift id, pass number | — |
| 2 | `scan` | tool `scan_repo` | 5 scanners over the work copy; returns findings JSON + known-items JSON from memory | `effects.jsonl: tool.scan` |
| 3 | `sonar` | tool `fetch_sonar` | reads SonarQube Cloud quality gate + open issues (GET only) | `effects.jsonl: tool.sonar*` |
| 4 | `triage` | agent (no tools) | returns JSON plan: `apply / tirion / needs_human / skip` per finding | `effects.jsonl: model.call` |
| 5 | `apply` | tool `apply_fixes` | recipes (idempotent) + Tirion headless for code items; capped by `maxFixes`; records memory | `effects.jsonl: fix.* / tirion.*`, files in the work copy, `memory.json` |
| 6 | `verify` | tool `verify_changes` | runs target `npm test`; evaluates gate; local branch + patch only if promoted | `effects.jsonl: tool.verify* / changeset.*`, git branch in the work copy, `changes.patch` |
| 7 | `chronicler` | agent (no tools) | 3–4 sentence crew note from facts JSON | `effects.jsonl: model.call` |
| 8 | `publish` | tool `publish_report` | writes `pass.json` + `note.md` | those files, `effects.jsonl: report.published` |
| 9 | `final` | transform | returns the summary string | — |

The graph is linear on purpose. Each superstep is one line in `events.jsonl`, one checkpoint in `checkpoints.jsonl` (and `checkpoint.json`), and one place a kill can land.

## Checkpoint, journal, ledger, memory

- **Omega checkpoint** — after every superstep the runner emits `workflow.checkpointed` with `phase`, `superstep`, `completedNodeIds`, `nextNodeIds` and the serialisable `state.input`. Our checkpoint store atomically replaces `checkpoint.json` (write temp + rename) and appends a one-line summary to `checkpoints.jsonl`. Latest file wins on reload.
- **Omega file task journal** (`journal.json`) — the run's tool-call journal. A succeeded tool call replays its recorded result instead of executing again; the interrupted call is the only one that re-runs. Tools are annotated `idempotent: true` (and `readOnly` for scan/sonar) so the runner can re-enter the interrupted superstep safely.
- **Effect ledger** (`effects.jsonl`) — append-only JSONL written by our own code: `tool.scan`, `model.call` (`{agent}`), `fix.applied` (`{itemId, by}`), `fix.skipped`, `fix.error`, `tirion.result`, `tirion.failed`, `tool.verify.*`, `changeset.saved|held`, `drill.hold`, `report.published`. `summariseLedger()` turns it into the proof numbers shown in the report and dashboard: `scans`, `verifyRuns`, `modelCallsByAgent`, `appliedByItem` (count per item id), `skippedAlreadyFixed`, `tirionSessions`.
- **Memory** (`memory.json` per shift, Omega `FileMemoryStore`, workspace `nightcrew`) — one entry per finding id with state `needs_human | tirion_failed | resolved`. Triage receives `knownJson` and is told to `skip` known ids; even if it ignores that, the plan parser clamps nothing here and the deterministic fallback applies. Later passes therefore cost zero model calls for already-answered items.

## Idempotent apply

Recipes are `{ type: 'replace-text', file, line, column, from, to }`. `applyTextFix`:

1. resolves the file inside the work copy (path traversal → error);
2. if the text at `line:column` already equals `to` (or the line already contains `to`) → `already-fixed` (no write, ledger `fix.skipped`);
3. else if the text at `line:column` equals `from` → replace, write atomically → `applied`;
4. else if `from` occurs exactly once on that line → replace there → `applied`;
5. else → `error` → needs-human.

The `apply` tool also re-checks `findingStillPresent(workRepo, id)` before touching an item, so a resumed apply that replays an item already applied before the kill returns `already-fixed` and moves on. `appliedTotal` is then computed as the number of distinct item ids with a `fix.applied` entry in the ledger — a resume cannot inflate the count.

## Gates

`evaluateGate({ tests, sonar, appliedCount, requireSonar })`:

| condition | status | level | promoted |
| --- | --- | --- | --- |
| an applied change exists and target tests fail | `failed` | `target_tests_failed` | no |
| the repo has no test script and applied > 0 | treated as tests passing (`ran: false`) — documented limit | — | depends on Sonar |
| Sonar checked and gate `OK`, tests fine | `passed` | `tests+sonarqube` | yes (if applied > 0) |
| Sonar checked and gate not `OK` | `blocked` | `blocked_by_sonarqube` | no |
| Sonar not verified and `requireSonar` | `blocked` | `blocked_by_sonarqube` | no |
| Sonar not verified and not required | `passed_tests_only` | `tests_only` | yes (if applied > 0) |
| nothing applied | `passed` / `passed_tests_only` (applied = 0) | — | no (nothing to promote) |

When promoted, `saveChangeSet` creates branch `nightcrew/<passId>` (if not already on a nightcrew branch), commits all work-copy changes with a message naming the pass, and writes `git diff main...HEAD` to `changes.patch`. Nothing leaves the machine.

## Shift loop

`runShift` owns `state.json` under `.nightcrew/shifts/<shiftId>/` and `runs/<shiftId>.jsonl|.log`.

- schedule: pass `k` is due at `startedAt + k * everyMs`, only while `due < startedAt + durationMs`;
- between passes it sleeps until the next due time or until 60 s after the last heartbeat (whichever is first) and logs a heartbeat (text log every 5th beat to keep the file readable; JSONL gets all of them);
- before each pass it writes `state.activePass`; after a pass completes it moves the result into `state.passes` and clears `activePass`;
- if a pass is in `activePass` at start-up (crash, Ctrl+C, reboot), it calls `runPass` for that pass number, which auto-resumes from `checkpoint.json`; then the normal schedule continues;
- `SIGINT`/`SIGTERM` write `shift.interrupted` and exit 130/143;
- at the end (or when a completed shift is loaded again by its id) it builds report data from the pass files, writes `morning-report.md/.json` and `dashboard.html`, logs `shift.report` and `shift.completed`. The last log line is written after the full window has elapsed.

## Why the model surface is small

The LLM touches two things: a JSON plan (`triage`) and a paragraph (`chronicler`). Everything else — what changed, which test passed, whether the gate was green, how many model calls happened — is computed in JS from files. That keeps the failure modes small and makes the proof checkable. The `scripted` provider returns deterministic replies for those two prompts so the whole pipeline can run in tests and in the drill with no network.

## Module map

- `src/util.js` — atomic writes, JSON/JSONL helpers, path containment, truncation.
- `src/clock.js` — system clock and a fake clock (tests, shift scheduling tests).
- `src/log.js` — `createShiftLog` (JSONL + text, heartbeats, optional mirror), `createNullLog`.
- `src/config.js` — argv parser (`--k v`, `--k=v`, `--flag`, positionals), env config, shift option resolution.
- `src/checkpoint.js` — store, phase classifiers, `describeCheckpoint`.
- `src/ledger.js` — ledger and `summariseLedger`.
- `src/memory.js` — `FileMemoryStore` wrapper with `listKnown()` / `remember()`.
- `src/scanners/*` — pure scanners; `index.js` exports `scanRepo` and `findingStillPresent`.
- `src/triage.js` — template, prompt builder, parser + clamp, deterministic fallback, scripted replies.
- `src/fix.js`, `src/git.js`, `src/test-gate.js`, `src/sonar.js`, `src/tirion.js`, `src/gate.js`.
- `src/tools.js` — the five workflow tools.
- `src/crew.js` — workflow definition, agent specs, model provider (`scripted` via Omega's `functionModel`; anything else via Omega's provider router).
- `src/pass.js`, `src/shift.js`, `src/finalize.js`, `src/report.js`, `src/dashboard.js`, `src/demo.js`, `src/cli.js`, `src/ui.js`.
