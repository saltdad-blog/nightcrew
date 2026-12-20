# nightcrew

**An overnight crew that fixes the quiet rot in a repository — docs that lie about `npm run` scripts, anchors that point at deleted headings, README flags the code never implemented — and survives `kill -9` without losing a single edit.**

`npm run 3am` is the 5-second proof: a real `SIGKILL` lands mid-edit, a new process resumes from the Omega checkpoint, and the drill's last line is `RESULT: killed mid-step, restarted, 0 work lost, 0 duplicate edits.` (13/13 checks read from files on disk). Node 22.19+ and git only — no accounts, no network, no API keys.

I keep repos where the docs and the code drift apart a little every week. Nobody reads 40 pages of docs before a release, so the rot only shows up when someone follows the README and nothing works. I wanted something that could work that list at 3 a.m. while I sleep, leave a one-page report and a local branch by morning, and not be a pile of made-up logs.

Nightcrew is that. It runs an [Omega](https://github.com/future-agi/omega) workflow on a copy of a repo: deterministic scanners find the rot, one LLM agent (Triage) ranks it and decides what is safe to touch, deterministic fixers and [Tirion](https://tirioncode.com) make the edits, a gatekeeper runs the target repo's tests and the SonarQube Cloud quality gate, and a second LLM agent (Chronicler) writes the short note. Nothing gets pushed or merged. You wake up to `morning-report.md`, a self-contained `dashboard.html`, and a patch.

The part I actually care about: **when the process dies mid-pass, the next run picks up at the last checkpoint.** The scan is not repeated, the model is not asked to triage again, and an edit that was already written is not applied twice. There is no demo-only code path — `resume`, Ctrl+C, a reboot and the crash drill below all take the same route through `src/pass.js`.

---

## Try it in 30 seconds

Needs Node 22.19+ and git. No accounts, no network, no API keys.

```bash
npm ci
npm run 3am
```

`3am` is the pull-the-plug drill. It starts a real pass in a child process on the included `examples/rotting-service` target repo, waits until the `apply` step is open with one edit on disk, sends `SIGKILL`, then runs the normal `resume` command in a new process:

```
  THE 3 A.M. TEST · kill -9 mid-step, restart, resume · drill-20261220-144245
  time of death     SIGKILL · pid 24 · 14:42:48 UTC · step 'apply' was open
  on disk           checkpoint after_superstep @ superstep 3 · next [apply]
  survived intact   input, scan, sonar, triage  (not re-run)
  new process       pid 40 · resumed at apply → verify → chronicler → publish → final
  work lost         0 edits · 0 scans · 0 triage calls
  duplicate edits   0  (1 edit made before the kill was recognised and skipped)

  after resume   tests PASS (3 passed) · gate passed_tests_only · 2 applied once each (1 before the kill, 1 after)
  checks         13/13 passed
  ...
  RESULT: killed mid-step, restarted, 0 work lost, 0 duplicate edits.
```

The 13 checks come from the files on disk, not from the child's exit message — checkpoint contents, effect ledger, model-call counts, the patch, and the final `pass.json`. The drill uses the `scripted` model provider (deterministic stand-in, clearly labelled everywhere) so it runs offline for $0. A qualifying 6-hour shift refuses `scripted` unless you pass `--offline-ok`.

What you get from the drill run:

- `runs/drills/<drill id>/dashboard.html` — open it in a browser (one file, no external requests)
- `runs/drills/<drill id>/morning-report.md` — the summary below
- `pass.json`, `note.md`, `changes.patch`, `checkpoint.json`, `effects.jsonl`, `journal.json`, `events.jsonl`, `pass.log`

The latest committed drill is in `runs/drills/`. To see the same pipeline without the kill:

```bash
node src/bin.js pass --repo examples/rotting-service --id try-1 --tirion none --model scripted
node src/bin.js scan --repo examples/rotting-service
node src/bin.js doctor          # what is installed and configured on this machine
```

---

## What it does all night

Every scanner is a pure function over files — no network, no model calls.

| Scanner (`src/scanners/`) | Looks for | What happens |
| --- | --- | --- |
| `script-drift` | `` `npm run X` `` in Markdown where `package.json` has no `X` | one near-candidate (`X:local`) → recipe applies it; several or none → needs you |
| `links` | relative links, images and `#anchors` that do not resolve | heading edit-distance 1 with a single closest match → recipe fixes it; otherwise needs you |
| `flag-drift` | `--flag` in a fenced command like `node src/server.js --port 8080`, missing from that source file | handed to **Tirion** as a scoped fix prompt |
| `lock-drift` | dependency declared in `package.json` but missing from `package-lock.json` | needs you (doing `npm install` unattended is not my idea of safe) |
| `todos` | `TODO:` / `FIXME:` in `src/**` | listed for a human; never auto-deleted |

Then the pass runs nine Omega supersteps:

```
input → scan → sonar → triage → apply → verify → chronicler → publish → final
                         ▲ agent          ▲ Tirion / recipes   ▲ agent
```

- **Triage** (LLM, no tools) gets the findings JSON and returns `apply | tirion | needs_human | skip` per item. The response is parsed and clamped: a model can never mark a finding `apply` when no recipe exists, nor invent ids.
- **apply** runs recipes strictly in place (`from` must match at the recorded line and column), hands code findings to `tirion` headless, and caps work per pass (`--max-fixes`, default 2). Already-fixed items are recognised by re-scanning the line and skipped — that is what makes a resumed apply safe.
- **verify** runs the target repo's `npm test` and reads the SonarQube Cloud gate + open issues. Changes are promoted to a local branch (`nightcrew/<passId>`) and `changes.patch` only when the gate says so. Rules, in order: target tests fail → `failed`, nothing promoted; SonarQube gate not `OK` or not verified → `blocked` (with `--require-sonar`), otherwise `passed_tests_only`; both clear → `passed`.
- **Chronicler** (LLM, no tools) writes the 3–4 sentence crew note from the facts JSON. Every number in the report itself is rendered from `pass.json` and the effect ledger, not from the model.

Between passes, `memory` (Omega `FileMemoryStore`, workspace `nightcrew`) remembers which items are `needs_human`, `tirion_failed` or `resolved`, so pass 2 does not spend model calls on questions already answered. In the sample repo the three-pass shift finds 8 → 6 → 5 findings and ends at 3 fixed, 5 needing you, 0 noise.

**Guardrails** (also printed in every report):

- works on a copy under `.nightcrew/` — the source repo is never edited;
- read-only outside the copy: SonarQube is queried with GET, nothing is pushed or merged;
- every code change goes to Tirion with `--prompt-permission-mode fail-on-ask`;
- changes are kept as a local branch plus a patch; a human merges;
- the model writes triage reasons and the crew note; numbers come from files and ledgers.

---

## What the morning looks like

`node src/bin.js shift …` (or a single `pass`) writes:

```
runs/<shift id>/morning-report.md      one page, human first
runs/<shift id>/morning-report.json     same data, machine readable
runs/<shift id>/dashboard.html          self-contained dark dashboard (no CDN, no fonts, no JS)
runs/<shift id>/passes/pass-001/…       pass.json, note.md, changes.patch, checkpoint.json,
                                        checkpoints.jsonl, journal.json, effects.jsonl,
                                        events.jsonl, pass.log, pass.jsonl, pass-meta.json
runs/<shift id>.log / .jsonl            the shift log: pass results, heartbeats, every checkpoint
```

The dashboard opens with **The 3 a.m. test** panel when a pass was interrupted (the nine steps, with the interrupted step marked `resumed`, reused vs re-run, duplicate edits, scans and model calls) and with a quiet "Uninterrupted" panel when nothing was. Below: fixed items (with *recipe*, *applied before interrupt* or *Tirion · session*), **Needs you** with the next step and where it stopped, deferred items, pass-by-pass table, gates (tests, SonarQube conditions, Tirion sessions), the crew, **Rules of the night**, **Honest notes** (scripted model, Sonar not configured, Tirion unavailable…), and the log tail.

The report opens with a TL;DR and one **Do this first** line. For the sample three-pass shift:

```
**TL;DR** Fixed 3 of 8 finding(s) in 3 pass(es). 5 need you, 0 deferred.

**Fixed (3)**
- README runs `npm run demo`, which package.json does not define — README.md:10 · pass 1 · recipe
- Anchor `#v120` does not exist in CHANGELOG.md — README.md:29 · pass 1 · recipe
- Anchor `#configuraton` does not exist in docs/ops.md — README.md:22 · pass 2 · recipe

**Needs you (5)**
- Missing image `docs/architecture.png` — README.md:25
  - next: Restore the image or remove the embed.
- README documents `--port` for src/server.js, but the code never reads it — README.md:18
  - next: Implement `--port` in src/server.js, or remove it from the README.
  - why it stopped: Tirion binary not available
...
```

---

## Architecture

```
 src/bin.js            CLI entry (pass | resume | shift | scan | report | dashboard | demo crash | doctor)
 src/cli.js            argument parsing, printing, exit codes
 src/pass.js           one pass: meta, runtime, Omega run/resume, recovery record
 src/shift.js          long shift: schedule, heartbeats, in-flight pass resume, finalization
 src/crew.js           the Omega workflow (9 steps) + the 2 agent specs + model provider factory
 src/tools.js          5 workflow tools: scan_repo, fetch_sonar, apply_fixes, verify_changes, publish_report
 src/scanners/*        script-drift, links, lock-drift, flag-drift, todos
 src/fix.js            idempotent text recipe
 src/triage.js         prompt template, plan parser + clamp, deterministic fallback, scripted replies
 src/tirion.js         headless Tirion adapter (--prompt, --cd, --format result-json, fail-on-ask)
 src/sonar.js          SonarQube Cloud Web API client (quality gate + issues, read-only)
 src/test-gate.js      runs the target repo's `npm test`, parses TAP/spec counts
 src/gate.js           tests + SonarQube → passed | passed_tests_only | blocked | failed
 src/git.js            work copy, baseline commit, local branch + patch
 src/checkpoint.js     atomic checkpoint.json + checkpoints.jsonl
 src/ledger.js         effects.jsonl + summariseLedger (the proof used everywhere)
 src/memory.js         Omega FileMemoryStore wrapper
 src/report.js         aggregate passes → findings, morning report (.md/.json), guardrails
 src/dashboard.js      self-contained HTML renderer
 src/demo.js           the pull-the-plug drill (spawn, wait for inflight marker, SIGKILL, resume, assert)
 src/finalize.js       single-pass report/dashboard writer
 examples/rotting-service/   the target repo used in the demo (8 planted findings, 3 green tests)
 tirion/               build prompts, headless prompts, session log template
 docs/                 architecture, recovery, demo script, 6-hour runbook, award critique, AI tools, feedback
 scripts/              run-6h.sh, run-6h.ps1 (Windows), verify-log.mjs
```

**Omega** gives the workflow engine, per-superstep checkpoints, the file task journal, the agent abstractions, the model router and the memory store. Each superstep is written to disk before the next one starts; the runner receives `{ input }` and, on resume, `{ checkpoint }`. The tools are plain objects; every side effect is also appended to `effects.jsonl` with a timestamp and pass id.

**State on disk** (all under the pass directory unless noted):

| File | Written by | Read on resume? |
| --- | --- | --- |
| `pass-meta.json` | `pass.js` before the run | yes — same model, repo, limits |
| `checkpoint.json` | Omega via checkpoint store (atomic replace) | yes — `{ input }` + `checkpoint` |
| `checkpoints.jsonl` | same, append-only history for the report | for the recovery record |
| `journal.json` | Omega file task journal | yes — succeeded tool calls replay, the interrupted one re-runs |
| `effects.jsonl` | ledger | yes — `appliedByItem` proves no duplicate edits |
| `memory.json` (per shift) | `FileMemoryStore` | yes — known items |
| `pass.log` / `effects.jsonl` | log + ledger | no |

**SonarQube Cloud** is used in two ways: the crew reads the gate and open issues of the watched project during every pass (`fetch_sonar`, `GET /api/qualitygates/project_status` + `/api/issues/search`), and the repo itself is analysed by the official `SonarSource/sonarqube-scan-action` in `.github/workflows/ci.yml` against `sonar-project.properties` with `coverage/lcov.info`. The default quality gate is plain **Sonar way**; the crew gates on the project's gate and does not loosen any rule. Point `SONAR_TOKEN`, `SONAR_PROJECT_KEY`, `SONAR_ORGANIZATION` at this repo for the hackathon run (see `docs/RUNBOOK_6H.md`).

**Tirion** is invoked headless for `flag-drift` findings:

```
tirion --prompt <scoped prompt> --cd <work copy> --format result-json \
       -o runs/tirion/<session>.json --prompt-permission-mode fail-on-ask --timeout 240
```

The adapter parses `outcome`, `session_id` and `final_text`, records `tirion.result` in the ledger, and re-scans the file afterwards: if the finding is gone and the gates pass, the item is *Fixed · Tirion · session …*; if the binary is missing, it says so and moves the item to **Needs you** (never pretends). `tirion/` holds the prompts used to build this project with Tirion and the session log (`tirion/TIRION_LOG.md`).

---

## The 6-hour shift

```bash
# one-time: install Ollama and pull a local model (free)
ollama pull qwen2.5:3b

# one command, 6 hours, a pass every 30 min, heartbeat every 60 s
# (needs .env with SONAR_TOKEN / SONAR_PROJECT_KEY / SONAR_ORGANIZATION — see .env.example)
scripts/run-6h.sh night-shift-20261221 ollama:qwen2.5:3b
```

Windows (PowerShell) — the same wrapper with the same arguments:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\run-6h.ps1 night-shift-20261221 ollama:qwen2.5:3b
```

or the same thing explicitly:

```bash
node --env-file=.env src/bin.js shift \
  --repo examples/rotting-service \
  --id night-shift-20261221 \
  --hours 6 --every-min 30 --heartbeat-sec 60 --max-fixes 2 \
  --model ollama:qwen2.5:3b --require-sonar
```

- `--require-sonar` holds every change back if the SonarQube gate cannot be verified.
- `shift` refuses `--model scripted` unless you pass `--offline-ok`; the log and the report both print the model and whether it was live.
- Every 30 minutes a pass runs; every 60 seconds a heartbeat line lands in the log (`heartbeat · shift alive · elapsed … · next pass in …`), including between passes. The JSONL spans the full window: first line `shift.started`, last line `shift.report` ≥ 6 h later.
- If the machine reboots or the terminal closes: run the same command again. It resumes the in-flight pass from its checkpoint and keeps the original schedule and shift id. `SIGINT`/`SIGTERM` are logged as `shift.interrupted` with exit code 130/143.
- Before submitting, check the log:

```bash
node scripts/verify-log.mjs --id night-shift-20261221 --hours 6
```

It checks the JSONL span, that the shift completed, pass and heartbeat counts, that the model was not `scripted`, and that the SonarQube gate was queried.

`runs/` is committed on purpose — it is the evidence. `.nightcrew/` (work copies) is not.

---

## Tests

```bash
npm test              # 57 tests, node:test, ~25 s
npm run test:coverage # writes coverage/lcov.info
npm run lint          # ESLint 9 + eslint-plugin-sonarjs (no-console, cognitive complexity, etc.)
```

Line coverage of `src/` is 98% (`node --test --experimental-test-coverage`). The suite covers every scanner on crafted fixtures, the fix recipe (including path escape and line out of range), triage parsing and clamping, gate truth table, git work copy/branch/patch, the Tirion adapter with fake binaries (success, exit 1, timeout, missing, non-JSON), the Sonar client against a local HTTP server, the test gate (pass/fail/timeout), a full scripted pass, memory skip on later passes, a fake-Tirion pass (fix, no-change, failure), the shift runner on a fake clock (schedule, heartbeats, resume, failed pass), report/dashboard rendering (empty states, XSS escaping, recovery panel), the CLI, and the kill-and-resume drill itself.

---

## What it does not do

- No push, no PR, no merge, no deploy. It leaves a local branch and a patch.
- Link checking is Markdown-relative only; it does not fetch external URLs.
- It does not run `npm install`; lockfile drift is a needs-you item.
- Triage is one ranking pass, not a conversation. There is no web UI beyond the static dashboard.
- The `scripted` provider is a deterministic stand-in for offline runs and tests. It is not an LLM and is labelled as such in every artifact.
- In this repo's committed sample runs, SonarQube was not connected (no token) and Tirion was not installed in the build container; the reports say so under **Honest notes**. The 6-hour qualifying run is started with both configured — see `docs/RUNBOOK_6H.md`.

---

## Judging map (official scorecard, checked 2026-12-21 KST)

Source: `wemakedevs.org/hackathons/nightshift` → *The scorecard*. Finalists are scored out of 100 by Sonar, Future AGI and WeMakeDevs. The highest total wins **Best use of both tools ($1,500)**; Sonar picks **Best use of Tirion ($1,000)** from the Tirion scores; Future AGI picks **Best use of Omega ($1,000)** from the Omega scores. Tie-break: the higher "work together" score wins. Bonuses picked separately by WeMakeDevs: **Best Morning Report** (AirPods 5) and **Best social media post** (Keychron; one post on X *and* LinkedIn, both tagging Sonar, Future AGI and WeMakeDevs, before submissions close). One random participant who stars Omega on GitHub wins an Apple HomeView.

| Official criterion (points) | What the judges look for | Where to find it in this repo | Status |
| --- | --- | --- | --- |
| How well you used Tirion and SonarQube (25) — Sonar | Tirion is central to how the project was built; SonarQube issues are found and fixed where you can see it; the quality gate passes on real code, not a nearly empty repo | `src/tirion.js` (headless Tirion, `fail-on-ask`), `src/sonar.js`, `src/gate.js`; build prompts `tirion/prompts/01..03`, `tirion/TIRION_LOG.md`, `runs/tirion/`; repo CI `sonar-project.properties`, `.github/workflows/ci.yml`; 57 tests, ~98% line coverage | ✅ public repo live · ⏳ needs the user: SonarQube Cloud import + `SONAR_TOKEN`, 3 build sessions, 6 h run |
| How well you used Omega (25) — Future AGI | clear agent roles that hand work to each other; progress saved so no finished work repeats after a restart; a long unattended run with a readable log | `src/crew.js` (9 supersteps, 2 agents, 5 tools), `src/checkpoint.js`, `src/memory.js`, `src/shift.js`; `npm run 3am` (13 checks from disk); 6 h log verified by `scripts/verify-log.mjs` | ✅ drill committed · ⏳ 6 h run |
| How well the two tools work together (20) — Sonar + Future AGI | **Good:** built with Tirion, runs on Omega. **Better:** Omega agents also read SonarQube results and act on them. **Best:** every code change goes to Tirion and nothing is merged until SonarQube passes | aiming at **Best**: `apply` hands code changes to Tirion headless; `verify` runs the target tests and reads the SonarQube Cloud gate; `--require-sonar` holds changes while the gate is not OK or unverified; nothing is pushed or merged | ✅ in code · ⏳ live-run proof |
| Would a real team leave this running? (20) — WeMakeDevs | the chore is a real one, and the work can be trusted | docs-vs-code drift, broken anchors, README flags; runs on a copy, never pushes, needs-you list, local branch + patch, Rules of the night, Honest notes | ✅ fixture + drill · ⏳ 6 h run |
| Demo video (10) — WeMakeDevs | clear in 3 minutes or less, showing both tools and the pull-the-plug test (page: *"It should show Tirion building your project, your agents at work, and the pull-the-plug test."*) | `docs/DEMO_SCRIPT.md` (2:55; build-session shot + runtime Tirion pass + `npm run 3am` + 6 h log) | ⏳ record after the 6 h run |
| Bonus: Best Morning Report | clear, useful, honest about what went wrong, fun to read | `morning-report.md` + `dashboard.html`: TL;DR, Do this first, Needs you, Honest notes, Rules of the night, pass-by-pass, log tail | ✅ |

### Qualify gates (checked before any scoring)

| Gate | Our evidence | Status |
| --- | --- | --- |
| Public GitHub repo, started during the hackathon (Dec 17–23, 2026) | first commit `dfaf318` 2026-12-20 23:43 KST (inside the window); [saltdad-blog/nightcrew](https://github.com/saltdad-blog/nightcrew) | ✅ public since 2026-12-21 |
| SonarQube Cloud project link, quality gate passing on `main` | `sonar-project.properties` placeholders; CI runs lint, coverage with lcov, official `SonarSource/sonarqube-scan-action` | ⏳ import + repository secrets |
| Agents run on Omega, ≥6 h unattended during the hackathon, log in `runs/` | `src/shift.js`, `scripts/run-6h.sh`, `scripts/verify-log.mjs` (9 checks); no qualifying run yet | ⏳ run before 2026-12-24 03:29 KST |
| Pull-the-plug test | `npm run 3am`: real `SIGKILL` + resume, 13/13 checks from disk | ✅ drill committed |
| Demo video ≤3:00 showing Tirion building, agents at work, pull-the-plug test | `docs/DEMO_SCRIPT.md` | ⏳ record |
| Feedback form on Tirion and Omega | `docs/FEEDBACK_NOTES.md` (paste-ready) | ⏳ submit with the form |

---

## Built with, and AI tools

Built for the WeMakeDevs × Future AGI × Sonar **Night Shift** hackathon (December 2026), solo. Omega, Tirion and SonarQube Cloud are the three tools the event asks for; all three are integrated in the product, not only in the README. AI pair-programming was used alongside Tirion while writing this codebase — disclosure and details are in `docs/AI_TOOLS.md` and `tirion/TIRION_LOG.md`. The design questions I asked myself before calling it done are in `docs/AWARD_CRITIQUE.md`.

MIT licensed. `examples/rotting-service` is a deliberately broken fixture, not a real project.
