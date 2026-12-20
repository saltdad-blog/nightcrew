# runs/

Everything the crew writes. Committed on purpose: this is the evidence.

| Path | What it is |
| --- | --- |
| `runs/drills/drill-*/` | One offline **pull-the-plug drill** (`npm run 3am`): a real `SIGKILL` of a child pass + `resume` from the Omega checkpoint. Uses the deterministic `scripted` provider (labelled in every file). Contains `dashboard.html`, `morning-report.md/.json`, `pass.json`, `note.md`, `checkpoint.json`, `effects.jsonl`, `journal.json`, `events.jsonl`, `changes.patch`, `pass.log`. |
| `runs/night-shift-<YYYYMMDD>.log` / `.jsonl` | The **qualifying 6-hour shift** log (added when the live run is done): start, every pass, heartbeats every 60 s, every checkpoint, completion. `node scripts/verify-log.mjs --id night-shift-<YYYYMMDD> --hours 6` checks it. |
| `runs/night-shift-<YYYYMMDD>/` | Morning report (`morning-report.md`, `morning-report.json`), `dashboard.html`, `shift-state.json`, and `passes/pass-NNN/` with each pass's artifacts. |
| `runs/tirion/` | JSON output of Tirion build sessions (`-o`), listed in `tirion/TIRION_LOG.md`. |

Work copies and scheduler state live in `.nightcrew/` and are not committed.

A run whose files say `offline scripted provider` in the report is a drill/test run, not the qualifying shift. The qualifying shift refuses the `scripted` model unless `--offline-ok` is passed, and its report shows the live model spec and the SonarQube gate result.
