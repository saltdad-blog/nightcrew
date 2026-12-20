# 3-minute demo script

Format: screen recording, 1080p, 30 fps, terminal font ≥ 16 pt, dark theme. No webcam needed. Notifications off. Close tabs with private data; if you show the SonarQube Cloud console, keep the browser zoom on the project page (no account email visible), and never show `.env`, `SONAR_TOKEN` or GitHub tokens.

Total time: **2:55**. The first 20 seconds are the hook and they are the whole pitch: a real `kill -9`, a new process, zero lost work.

Official requirements for this video (wemakedevs.org/hackathons/nightshift, checked 2026-12-21 KST): **3 minutes or less**, and it should show **Tirion building your project, your agents at work, and the pull-the-plug test**. The shot list below covers all three; the build-session shot at 0:50 is what makes "built with Tirion" visible, not just claimed.

## Before you hit record (2 minutes)

```bash
npm ci
npm run lint && npm test         # green
node scripts/verify-log.mjs --id night-shift-20261221 --hours 6   # PASS (after the 6 h run exists)
ls runs/night-shift-20261221       # dashboard.html, morning-report.md, passes/
```

Open two browser tabs in advance: the SonarQube Cloud project page (Overview: quality gate OK) and the GitHub Actions run of `ci`. Have the repo at `main` with the `runs/` evidence committed.

## Shot list

| Time | Screen | Command / action | What you say (first person, short) |
| --- | --- | --- | --- |
| 0:00–0:20 | Terminal | `npm run 3am` | "Every repo I own rots quietly: docs lie about scripts, links die, README flags the code never shipped. I built a crew that fixes that at 3 a.m. — and doesn't lose work if the machine dies. Watch." |
| 0:14 | Terminal (the output block "THE 3 A.M. TEST") | point at `time of death SIGKILL · step 'apply' was open`, `survived intact … (not re-run)`, `work lost 0 edits`, `duplicate edits 0`, `RESULT: killed mid-step, restarted, 0 work lost, 0 duplicate edits.` | "That was a real SIGKILL sent to a child process mid-edit. New process, same checkpoint — scan and triage were not re-run, the edit from before the kill was recognised and skipped. Thirteen checks, all from files on disk." |
| 0:20–0:50 | Browser → `runs/drills/<latest>/dashboard.html` | scroll: the 3 a.m. test panel (nine chips, `apply` marked *resumed*), Fixed / Needs you, Rules of the night, Honest notes | "This is the morning view. One static file, no network. The top panel is the crash proof; below it, what was fixed with a recipe, what needs a human and why, and what the crew will never do — no push, no merge, read-only Sonar, Tirion with fail-on-ask." |
| 0:50–1:05 | Editor + terminal | open `runs/tirion/build-01.json` (the JSON from `tirion --prompt @tirion/prompts/01-recovery-review.md ... -o runs/tirion/build-01.json`) and `tirion/TIRION_LOG.md`; if you have a screen recording of the build session, show 5 s of it here | "Tirion built this repo with me. These are the build sessions: the prompt, the result JSON, the session id, and the files it changed. Three of them are in `runs/tirion/`." |
| 1:05–1:35 | Terminal + editor | show `tirion --version`; run `node --env-file=.env src/bin.js pass --repo examples/rotting-service --id demo-tirion --model ollama:qwen2.5:3b --tirion tirion --require-sonar`; while it runs open `src/crew.js` (nine steps) and `src/tirion.js` (the headless flags) | "And the crew calls Tirion itself. The pass is nine Omega supersteps: scan, Sonar read, Triage agent, apply, verify, Chronicler agent, publish. Two LLM agents, five tools. Triage only returns a validated JSON plan. The `--port` drift is a code change, so it goes to Tirion headless — prompt, `--cd`, `--format result-json`, `fail-on-ask` — and its session id ends up in the ledger." |
| 1:25–1:35 | Terminal | the pass summary: `fixed … · tests PASS · gate passed · change set nightcrew/demo-tirion @ …` | "Tests and the Sonar gate both cleared, so the change is on a local branch with a patch. Nothing was pushed." |
| 1:35–2:05 | Browser → SonarQube Cloud project overview, then GitHub Actions `ci` | point at the quality gate badge (Sonar way, passed) and the coverage/duplication numbers; switch to the Actions run showing `SonarQube Cloud scan` | "The repo itself is analysed by the official scan action on every push, against Sonar way, with coverage from `npm run test:coverage`. 98% line coverage, no new issues. And inside each pass the crew reads this same gate — if it's not OK, or can't be verified with `--require-sonar`, the change set is held back." |
| 2:05–2:45 | Terminal | `wc -l runs/night-shift-20261221.log`, `head -n 6 …`, `tail -n 6 …`, `grep -c "heartbeat" …`, then `node scripts/verify-log.mjs --id night-shift-20261221 --hours 6` | "This is the qualifying run: six hours unattended, twelve passes every thirty minutes, a heartbeat every minute between them. The first line is `shift.started`, the last is `shift.completed`, more than six hours apart. `verify-log` checks the span, the passes, the heartbeats, the live model and that the gate was actually queried. If the box dies mid-shift, the same command resumes the in-flight pass from its checkpoint." |
| 2:45–2:55 | Browser → dashboard.html top | end on the 3 a.m. test panel | "Omega for the durable workflow, Tirion for the code changes, SonarQube for the gate, one morning report. Repo and run logs are in the submission. It runs on a copy, it never pushes, and it shows its receipts." |

## Optional 40-second cut (if the form allows a shorter video)

1. `npm run 3am` → hold on the "work lost 0 edits / duplicate edits 0 / RESULT" lines (15 s).
2. `open dashboard.html` → the 3 a.m. test panel (10 s).
3. `node scripts/verify-log.mjs --id night-shift-20261221 --hours 6` → `LOG OK` (10 s).
4. One sentence: "Omega workflow, Tirion code fixes, SonarQube gate — a real kill -9 lost zero edits."

## What NOT to do in the video

- Do not narrate features you cannot show on screen in the same take.
- Do not run the drill with an edited terminal or a pasted output file — `npm run 3am` takes ~5 seconds, just let it run.
- Do not claim "fully autonomous software engineer". The honest sentence is: "It fixes the boring, mechanical rot, gates every change, and tells me what it would not touch."
- Do not show `.env`, tokens, personal browser tabs or the machine's account name.
- Do not pad to 3:00 with slides. Stop at 2:55.

## Checklist after recording

- [ ] 2:55 or shorter, audio clear, 1080p.
- [ ] First 15 s contain: `kill -9` → restart → 0 lost.
- [ ] Tirion building the project is on screen (a build session from `runs/tirion/build-01.json` and `tirion/TIRION_LOG.md`).
- [ ] Tirion is visibly running in the pass (session line or summary), SonarQube gate is visibly on screen.
- [ ] The 6 h `verify-log` output says `LOG OK`.
- [ ] No secrets, no personal info, no other people's names.
- [ ] Upload as unlisted YouTube or Loom; put the link in the submission form and the README top (optional).
