# Tirion session log

Every Tirion session used on this project is listed here. Fill one row per session and commit the `-o` JSON next to this file (`runs/tirion/`). The two kinds of sessions:

1. **build** — `tirion/prompts/0x-*.md`, run interactively or headless while working on nightcrew itself (the "Built with Tirion" requirement);
2. **runtime** — headless sessions that `nightcrew` starts itself for a `flag-drift` finding (`src/tirion.js`), output in `runs/<run>/`.

## How a session is captured

```bash
# interactive (build) — inside the repo
tirion --cd . --prompt-permission-mode fail-on-ask --timeout 600 -o runs/tirion/build-01.json

# headless with a saved prompt (build)
tirion --prompt @tirion/prompts/01-recovery-review.md --cd . \
       --format result-json -o runs/tirion/build-01.json \
       --prompt-permission-mode fail-on-ask --timeout 600

# runtime (the product does this for you; to reproduce manually)
tirion --prompt "Fix the --port drift …" --cd .nightcrew/shifts/<id>/repo \
       --format result-json -o runs/tirion/runtime-01.json \
       --prompt-permission-mode fail-on-ask --timeout 240
```

Then fill the row:

| # | Date (KST) | Kind | Prompt file | Command / session id | Outcome | Files changed | Tests after | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 2026-12-21 | build | `tirion/prompts/01-recovery-review.md` | `runs/tirion/build-01.json` · `ses_…` | completed | `docs/TIRION_REVIEW.md` | `npm test` ✓ | |
| 2 | 2026-12-21 | build | `tirion/prompts/02-list-scanners.md` | `runs/tirion/build-02.json` · `ses_…` | completed | `src/cli.js`, `test/cli.test.js`, `README.md` | `npm test` ✓ | |
| 3 | 2026-12-21 | build | `tirion/prompts/03-link-checker-edge-cases.md` | `runs/tirion/build-03.json` · `ses_…` | completed | `test/scanners.test.js` | `npm test` ✓ | |
| 4 | 2026-12-21 | runtime | `flag-drift` prompt (generated) | `runs/night-shift-20261221/passes/pass-002/pass.json` · `ses_…` | completed | `src/server.js` (work copy) | `npm test` ✓ | session id in report |

Rules for this log:

- Never write a session id you did not see in the JSON output or the report.
- If a session failed or was reverted, keep the row and say `reverted` in Notes — the log is a record, not a trophy shelf.
- `--prompt-permission-mode fail-on-ask` is mandatory; a session that stopped on a permission prompt is an honest "needs you", not a failure to hide.
