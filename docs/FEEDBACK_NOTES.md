# Feedback form notes (paste-ready)

The event asks every participant for short feedback. Keep answers specific and under the word limits the form gives.

**What did you build?**
nightcrew — an overnight Omega workflow that fixes quiet repo rot (docs that lie about `npm run` scripts, broken anchors/links, README flags the code never implemented), hands code changes to Tirion headless, gates them on the target repo's tests and the SonarQube Cloud quality gate, leaves a local branch + patch and a one-page morning report, and resumes from an Omega checkpoint after `kill -9` without repeating finished steps or double-applying an edit.

**What worked well?**
- Omega's per-superstep checkpoint + file task journal made the crash story almost free: `runner.resume` plus an idempotent apply step was enough to get a 13-assertion, disk-verified drill.
- Omega's `functionModel` (`@future-agi/omega-core/testing`) let the whole pipeline run offline and deterministically in tests and the demo without a fake workflow branch.
- Tirion's `--format result-json` + `--prompt-permission-mode fail-on-ask` + `-o` are exactly what a machine-driven loop needs: parseable outcome, session id, and a hard stop on permission prompts.
- SonarQube Cloud Web API for the quality gate + open issues is simple enough to read inside a workflow step; CI-based analysis with lcov gave a real gate on the repo itself.

**What was hard or could be better?**
- The gap between "Automatic Analysis" (zero config, no coverage) and "CI-based analysis" (needs a token secret + lcov path) is easy to miss; a first-pass JS coverage example in the docs would save time.
- npm package naming: the `@future-agi/*` scope versus `@omega` tripped me up; making the install one line in the README would help.
- Long-running Omega runs have no batteries-included "sleep for 6 hours with heartbeats" helper; I wrote my own shift loop and scheduler.
- Tirion exit codes and the `result-json` schema are documented, but a minimal machine-readable example of failure outcomes (permission denied, timeout) would make adapters shorter.

**Did you use any other AI tools?**
See `docs/AI_TOOLS.md`: an AI coding assistant was used for pair-programming/scaffolding alongside Tirion; all code was reviewed, linted (ESLint + sonarjs) and covered by 57 tests; Tirion sessions are logged in `tirion/TIRION_LOG.md`.

**One line for the organisers:**
The 6-hour requirement and the "no fake logs" rule together push you to build something that actually survives the night — that is the right pressure. Thank you.
