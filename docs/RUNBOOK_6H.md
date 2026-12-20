# The six-hour run — runbook

Deadline: **2026-12-24 03:29 KST** (2026-12-23 18:29 UTC). The event asks for agents running on Omega unattended for at least six hours inside the hackathon window, with the run log in `runs/`.

## Pick your window

The run itself must fit before the deadline, and the demo + form + push come after it. Times below are KST.

| Start | End | Notes |
| --- | --- | --- |
| **Mon 12-21, 08:00–09:00** | 14:00–15:00 | Recommended. Leaves two days for the demo, form, and a second attempt if something breaks. |
| Tue 12-22, 09:00 | 15:00 | Fine. |
| Wed 12-23, 09:00 | 15:00 | Last comfortable window. |
| Wed 12-23, 19:30 | **01:30 Thu** | Absolute latest safe start: 2 h before the 03:29 deadline, enough to record the last part of the demo, upload, and submit. Do not start later. |

A run that ends after 03:29 KST does not count, even if it ran six hours.

What the 6 h log will look like: the fixture has 8 planted findings. Pass 1–2 fix what the deterministic recipes cover and hand the `flag-drift` item to Tirion; the rest are recorded as **needs you** in Omega memory. Passes 4–12 re-scan, make the two small model calls (Triage + Chronicler), apply nothing new, and keep the 60 s heartbeat going. The pass-by-pass table says so plainly — quiet passes are the point of memory, not a stalled process.

## 0. Preflight (do this before the window)

```bash
node --version            # v22.19+
npm ci
npm run lint && npm test && npm run 3am
node src/bin.js doctor
```

`doctor` prints a ✓/! line for Node, Omega packages, git, Tirion, SonarQube and the model. Everything must be ✓ except "Target repo" warnings.

- [ ] **Tirion** installed and logged in: `tirion --version` prints a version. If it is somewhere else, set `TIRION_BIN=/path/to/tirion` in `.env`.
- [ ] **Ollama** (free, local): `ollama pull qwen2.5:3b`, then `ollama list` shows it. `NIGHTCREW_MODEL=ollama:qwen2.5:3b`. (Any spec Omega supports works: `openai:gpt-4o-mini`, etc. — that costs money.)
- [ ] **SonarQube Cloud**: repo pushed to GitHub; imported at sonarcloud.io (free for public repos); `sonar-project.properties` lines 1–2 updated with the real organization key and project key; GitHub repo secret `SONAR_TOKEN` added; the `ci` workflow green and the project's quality gate **Passed** (Sonar way).
- [ ] **Sonar read token** for the crew: SonarQube Cloud → My Account → Security → generate a token (user token is fine; it is read-only in our client because we only send GET). Put in `.env`:
  ```
  SONAR_TOKEN=…
  SONAR_PROJECT_KEY=<project key from sonar-project.properties>
  SONAR_ORGANIZATION=<organization key>
  SONAR_BRANCH=main
  NIGHTCREW_MODEL=ollama:qwen2.5:3b
  ```
- [ ] **One dry pass** with the real model, real Tirion and `--require-sonar`:
  ```bash
  node --env-file=.env src/bin.js pass --repo examples/rotting-service \
      --id dry-run-1 --model ollama:qwen2.5:3b --tirion tirion --require-sonar
  ```
  Expect: Triage runs, recipes apply, the `--port` item is attempted by Tirion (session id in the summary or it lands in "needs you" with a reason), tests pass, gate `passed` (tests + Sonar), `change set nightcrew/dry-run-1 @ …`. Open `runs/dry-run-1/dashboard.html` and check the Gates panel says `OK`, not `Not verified`. Delete `runs/dry-run-1` afterwards if you want a clean `runs/` (optional).
- [ ] Machine sleep off, screen lock okay, mains power plugged in. Use `tmux` or `nohup` so closing the terminal does not kill the run.

## 1. Start the shift

```bash
# option A: tmux (recommended — you can re-attach, closing the window is fine)
tmux new -s nightcrew
scripts/run-6h.sh night-shift-20261221 ollama:qwen2.5:3b
# detach with Ctrl+B then D

# option B: nohup
nohup scripts/run-6h.sh night-shift-20261221 ollama:qwen2.5:3b > runs/night-shift-20261221.console.log 2>&1 &
```

**Windows (PowerShell)** — the same wrapper, same arguments, run from the repo root:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\run-6h.ps1 night-shift-20261221 ollama:qwen2.5:3b
```

Keep the PowerShell window open for the whole run and leave the machine plugged in with sleep off. Closing the window or pressing Ctrl+C saves the checkpoint; run the same line again to resume. The morning steps (section 3) run in PowerShell as `node scripts/verify-log.mjs --id night-shift-20261221 --hours 6`, then the same `git add` / `commit` / `push`.

The wrapper runs, with `--require-sonar` and a `.env` loaded via `--env-file`:

```bash
node --env-file=.env src/bin.js shift --repo examples/rotting-service \
  --id night-shift-20261221 --hours 6 --every-min 30 --heartbeat-sec 60 \
  --max-fixes 2 --model ollama:qwen2.5:3b --require-sonar
```

What you should see within the first minute:

```
shift night-shift-20261221 started · window 6h 0m · pass every 30m · heartbeat 60s · model=ollama:qwen2.5:3b · repo examples/rotting-service
pass 1 started · model=ollama:qwen2.5:3b · …
… checkpoints …
… heartbeat · shift alive · elapsed 1m 0s · next pass in 24m 12s
```

Hard rules while it runs:

- Do **not** edit files inside `.nightcrew/` or `runs/` — that is the live run state.
- Do not start a second shift with the same id.
- Checking progress is fine: `tail -n 5 runs/night-shift-20261221.log`.

## 2. If something dies (reboot, terminal closed, killed process)

Run the **same command** again:

```bash
scripts/run-6h.sh night-shift-20261221 ollama:qwen2.5:3b
```

It loads `state.json`, logs `shift shift-20261221 RESUMED`, resumes the in-flight pass from `checkpoint.json` (scan/triage reused, no double edit), and continues the remaining schedule with the original start time and end time. `Ctrl+C` during a pass logs `shift.interrupted` (exit 130) and is handled the same way.

If the state says the shift was already completed, re-running just rewrites the report and exits.

## 3. Morning: verify and commit the evidence

```bash
node scripts/verify-log.mjs --id night-shift-20261221 --hours 6
```

Expect nine `PASS` lines and `LOG OK`. It checks: first line `shift.started`; last line `shift.completed` exactly once; time span ≥ 6.000 h; ≥ 1 pass completed; no failed pass; heartbeats present; model is not `scripted`; SonarQube was queried; the human log exists. If a check fails, look at the named artifact before submitting — do not edit the log.

Then:

```bash
ls runs/night-shift-20261221/           # morning-report.md, morning-report.json, dashboard.html, passes/
cat runs/night-shift-20261221/morning-report.md
git add runs tirion && git commit -m "night-shift: 6h run log, report and Tirion sessions"
git push origin main
```

Open `runs/night-shift-20261221/dashboard.html` and check the **Honest notes** panel: the model line must not say "offline scripted", and the Sonar line must not say "not checked". If either does, the run does not meet the bar — fix the configuration and run again in a fresh window (the 6 h must be inside the deadline).

## 4. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `shift needs a real model` | `--model` is `scripted` | use `ollama:qwen2.5:3b` or a hosted spec |
| gate `blocked_by_sonarqube` on every pass | Sonar token/key/org wrong or gate not OK | `node src/bin.js doctor`, check the project's gate on sonarcloud.io; fix, then start a new shift id or wait for the next pass |
| `Tirion binary not available` in Needs you | `tirion` not on PATH | set `TIRION_BIN` in `.env`, re-run the dry pass |
| Sonar gate `ERROR` on the project itself | new-code issues or coverage < 80% | `npm run test:coverage` locally, check the Sonar page, fix before the run (the CI workflow uploads the same lcov) |
| shift log stops with no `shift.completed` | process died and was not restarted | run the same command; verify the span still reaches 6 h |
| the model is slow | CPU-only ollama on a laptop | 3B model on a modern CPU ≈ 20–60 s per call; only two calls per pass matter, the 30-min cadence absorbs it |
| port 11434 connection refused | ollama not running | `ollama serve` (or the desktop app) |
