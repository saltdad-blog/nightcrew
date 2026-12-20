# Award critique — five rounds of asking myself what a winning entry needs

Written before calling the work finished (2026-12-20 KST). Each round: the question, the blunt answer, and what actually changed in the product, UI, README or demo because of it.

## Round 1 — What will every other Night Shift entry look like, and what kills the template?

**Answer.**
A near-certain majority of entries will share the same skeleton, because the same handful of models and the same event brief produce it:

- a "team" of 4–6 agents with job-title names doing issue triage or "fix failing tests", each agent doing a small LLM call and passing JSON;
- a README that opens with "in today's fast-paced world" and a bullet list of features, adjectives doing the work ("seamless", "autonomous", "revolutionary");
- a demo of scrolling terminal logs, hitting the 6-hour mark with a cron-style loop that does nearly nothing between passes;
- a crash segment that is a `Ctrl+C` in the middle of a sleep, followed by `resume` without proof of what was or was not repeated;
- a generic Markdown summary as the morning report, or no report.

**What I did about it.**

- **Names are boring on purpose, evidence is loud.** No "AI SWAT team". The README says what the tool fixes, what it refuses to touch, and where the receipts are.
- **The mind/muscle split is explicit.** Two LLM agents, five tools, nine fixed supersteps — stated in one line. Deterministic code does scanning, editing, gating and counting; the LLM only ranks and writes one paragraph. Sonar engineers will notice that the numbers do not depend on a model hallucinating them.
- **No cron-shaped emptiness.** A pass is a real 9-step Omega workflow with checkpoint + journal + ledger; the shift log carries a heartbeat every minute and full pass results every 30 minutes; `verify-log.mjs` checks the span and the content.
- **The crash demo proves non-repetition, not just survival.** The judge can see `scans=1`, `triage=1`, `chronicler=1`, `duplicate edits=0`, `already-fixed skips=1` — all read from files.
- **A "Rules of the night" list** in the report (works on a copy, no push/merge, read-only Sonar, Tirion `fail-on-ask`, model note ≠ report numbers). Most entries won't say what their agent is forbidden to do.

## Round 2 — What is the single 10-second moment a judge remembers out of 100?

**Answer.** "It literally printed its own time of death, came back in a new process, and lost zero edits."

The old output had the same facts buried in thirteen assertion lines. That is a table of contents, not a memory.

**What changed.**

- The drill now leads with an autopsy block: `time of death · SIGKILL · pid … · step 'apply' was open` → `on disk · checkpoint after_superstep @ superstep 3 · next [apply]` → `survived intact · input, scan, sonar, triage (not re-run)` → `new process · pid … resumed at apply → verify → chronicler → publish → final` → `work lost · 0 edits · 0 scans · 0 triage calls` → `duplicate edits · 0 (1 edit made before the kill was recognised and skipped)`.
- The command is `npm run 3am`; the dashboard panel is titled **The 3 a.m. test** and shows the same nine-step pipeline with the interrupted step painted mint and labelled *resumed*.
- The 13 checks are still printed below the block for anyone who pauses the video; the headline is six lines.

## Round 3 — Does every WOW element serve the actual rubric, or is it a gimmick?

**Answer.** Checked each one against the event criteria:

| WOW element | Serves | Hollow? |
| --- | --- | --- |
| `time of death` / new pid / 0 lost | Omega (25): checkpoint + journal + resume are *shown*, not claimed; demo (10): a 15-second killer opening | No — it is the product's core claim, measured from disk |
| `duplicate edits 0`, `scans 1`, `triage 1` | Omega + "all tools together": proves the workflow was not restarted from scratch | No |
| `rules of the night` panel | Real-world problem solving (20): trust boundaries for something that runs unattended | No |
| Tirion session id in the ledger and in "Fixed · Tirion · session …" | Best Use of Tirion + SonarQube (25): code changes must go through Tirion; Sonar's agent is visible in the loop | No |
| Sonar gate reading + `--require-sonar` blocking | Best Use of Tirion + SonarQube (25) + all tools (20): Sonar isn't only a repo badge; the crew refuses to promote on a red or unverified gate | No |
| Dashboard + TL;DR + "Do this first" + Honest notes | Bonus: best morning report; real-world usefulness | No |
| `verify-log.mjs` checklist | Event rule (≥ 6 h unattended, log in `runs/`) | No |

Anything that did not map to a criterion was cut: no fake agent chat, no animated terminal intro, no "AI is changing everything" paragraph, no invented benchmark.

## Round 4 — Is the visible copy in a human voice?

**Answer.** No: the first dashboard draft read like a marketing landing page ("While you were asleep." plus numeric stat cards with no opinion), the morning report was a raw table, and the drill read like verbose test output.

**What changed.**

- **Dashboard**: a TL;DR sentence built from facts (e.g. "Fixed 3 of 8 finding(s) in 3 pass(es). 5 need you, 0 deferred. One pass was killed mid-step and resumed: 0 edits lost, 0 repeats."), one **Do this first** line (the top needs-you suggestion), fixed items that name *who* fixed them (recipe / applied before interrupt / Tirion + session), needs-you items with "next:" and "why it stopped:", a **Rules of the night** panel, and **Honest notes** that name the scripted model, missing Sonar token or missing Tirion binary without spin.
- **Report**: same content as Markdown, TL;DR + Do this first at the top.
- **CLI**: "an overnight crew that fixes repo rot and survives kill -9"; pass summary rows named in plain verbs; the drill block above.
- **README**: first person, short sentences, no adjective stacking, a "What it does not do" section and an honest note that the committed sample runs used the scripted stand-in and had no Sonar token / Tirion binary.
- Banned from all copy: revolutionary, seamless, game-changing, unleash, empower, cutting-edge, "in today's world".

## Round 5 — Red-team it as a cynical head judge. What are the two weakest spots?

**Weak spot 1 — "The crash is staged: `--drill-hold-ms` is a pause hook, and the model is scripted."**
Fair. Fixes: (a) say it first, in `docs/RECOVERY.md` and the README, and separate clearly what is staged (the pause) from what is not (the SIGKILL, the new process, the resume path, the 13 disk-based checks); (b) make the resume path identical to production — the paused pass ignores the pause on resume (`drillHoldMs = isResume ? 0 : meta.drillHoldMs`), and `shift` after Ctrl+C/reboot calls the same `runPass`; (c) the shift refuses `scripted` without `--offline-ok`, and every artifact prints the model and live flag; (d) the video's last act shows a real `Ctrl+C` during the real 6-hour shift and the `RESUMED from checkpoint` line, or the 6-hour log itself. Anything else would be pretending.

**Weak spot 2 — "Tirion and SonarQube could be decoration in a repo that was mostly written before the hackathon."**
Honest part: the code was drafted with AI pair-programming before the qualifying sessions; `docs/AI_TOOLS.md` says so, and the event requires disclosing other AI tools. What we control: (a) Tirion is invoked *inside* the product for the code-drift path (`src/tirion.js`, `tirion.result`/`tirion.failed` in the ledger, session id in the report and dashboard); (b) three scoped Tirion build/review sessions are scripted in `tirion/` with a log template, to be run on camera and committed; (c) SonarQube is used twice — the repo's own CI scan against Sonar way with lcov, and the crew reading the gate/issues each pass with `--require-sonar` blocking promotion; (d) the committed 6-hour run must be a live model with Sonar configured, verified by `verify-log.mjs`; if the report says "scripted" or "not checked", it does not count. Remaining risk: if the Tirion sessions or the live 6-hour run are missing at submission, the story falls to "promising but unproven" — that is why `SUBMISSION_CHECKLIST.md` puts them first.

**Third, smaller:** an entry could copy the sample fixture and call it a real-world problem. The answer is not a bigger fixture; it is that the scanners run on any repo (`--repo <path>`), the work copy/gate/guardrails are the real product, and the sample is labelled a fixture in the README.

## Outcome

These changes are in: `src/report.js` (TL;DR, Do this first, guardrails, honest notes), `src/dashboard.js` (3 a.m. test panel, rules, first action, empty states), `src/cli.js` (autopsy block, `THE 3 A.M. TEST`), `package.json` (`npm run 3am`), `src/pass.js`/`src/demo.js` (path fixes, drill verification), `README.md`, `docs/RECOVERY.md`, `docs/DEMO_SCRIPT.md`, `docs/RUNBOOK_6H.md` and the checklist. Tests and the drill were re-run after every change.
