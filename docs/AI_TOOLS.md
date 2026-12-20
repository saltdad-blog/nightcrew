# AI tools used on this project

The hackathon asks that other AI coding tools be disclosed alongside the three event tools (Omega, Tirion, SonarQube Cloud). This is the full list.

| Tool | Role | Disclosure |
| --- | --- | --- |
| **Omega** (`@future-agi/omega-core`, `omega-memory`, `omega-sdk` 1.8.3) | workflow engine, checkpoints, file task journal, agents, model routing, memory | event tool — runtime dependency of the product |
| **Tirion** (Sonar's coding agent, headless) | code-change fixes inside the workflow; build/review sessions during development | event tool — runtime integration in `src/tirion.js`; every real session is recorded in `tirion/TIRION_LOG.md` with its JSON in `runs/tirion/`. **No Tirion session has been run yet as of 2026-12-21 06:30 KST** (the log is an empty template until then). |
| **SonarQube Cloud** | quality gate + open issues read by every pass; the repo's own CI analysis against Sonar way | event tool — `src/sonar.js`, `.github/workflows/ci.yml`, `sonar-project.properties` |
| AI coding assistant (pair-programming) | drafting and refactoring modules, writing tests, docs review — before the planned Tirion sessions | disclosed here; not part of the runtime; all output reviewed by hand and verified by `npm run lint`, `npm test` (57 tests, 98% line coverage of `src/`) and the crash drill |

What the AI assistance did **not** produce:

- The 6-hour shift log in `runs/night-shift-*/` — that is produced only by running `src/bin.js shift` on the machine with the live model configured.
- The Tirion session logs — those are produced by running real `tirion` commands (commands are in `tirion/TIRION_LOG.md` and `docs/RUNBOOK_6H.md`).
- The `scripted` provider replies are deterministic code written for offline tests; every artifact labels runs that use it as `offline scripted`.

The model backend of a run is always printed in the log, the report ("Honest notes") and the dashboard. A qualifying 6-hour run uses `ollama:qwen2.5:3b` (local, free) or another live provider — the CLI refuses `scripted` unless `--offline-ok` is given.
