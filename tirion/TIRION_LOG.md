# Tirion session log

**No Tirion session has been run on this repository yet** (as of 2026-12-21 06:30 KST). The table below is empty on purpose: a row is added only after a real `tirion` command has finished and its `-o` JSON is saved under `runs/tirion/`. The session id must be copied from that JSON or from the pass report. Nothing is pre-filled and no session id is invented.

The two kinds of sessions to record:

1. **build** — `tirion/prompts/0x-*.md`, run while working on nightcrew itself (the "Built with Tirion" requirement);
2. **runtime** — headless sessions that `nightcrew` starts itself for a `flag-drift` finding (`src/tirion.js`), output in `runs/<run>/`.

## How a session is captured

```bash
# build — headless with a saved prompt (inside the repo)
tirion --prompt @tirion/prompts/01-recovery-review.md --cd . \
       --format result-json -o runs/tirion/build-01.json \
       --prompt-permission-mode fail-on-ask --timeout 600

# runtime (the product does this for you; to reproduce manually)
tirion --prompt "Fix the --port drift …" --cd .nightcrew/shifts/<id>/repo \
       --format result-json -o runs/tirion/runtime-01.json \
       --prompt-permission-mode fail-on-ask --timeout 240
```

Then add one row per real session:

| # | Date (KST) | Kind | Prompt file | Command / session id | Outcome | Files changed | Tests after | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| — | — | — | — | — | **not run yet** | — | — | add rows only from a real `runs/tirion/*.json` |

Rules for this log:

- Never write a session id you did not see in the JSON output or the report.
- If a session failed or was reverted, keep the row and say `reverted` in Notes — the log is a record, not a trophy shelf.
- `--prompt-permission-mode fail-on-ask` is mandatory; a session that stopped on a permission prompt is an honest "needs you", not a failure to hide.
