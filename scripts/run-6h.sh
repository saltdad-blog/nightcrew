#!/usr/bin/env bash
# Start the qualifying six-hour shift. Re-run the same command after a crash or Ctrl+C and
# it resumes from the saved checkpoint without repeating finished steps.
#
#   scripts/run-6h.sh night-shift-20261221 ollama:qwen2.5:3b
#
# Needs SONAR_TOKEN / SONAR_PROJECT_KEY in the environment or in .env (node --env-file).
# Keep the machine awake for the whole window. Do not touch the process.
set -euo pipefail
cd "$(dirname "$0")/.."

SHIFT_ID="${1:-night-shift-$(date -u +%Y%m%d)}"
MODEL="${2:-${NIGHTCREW_MODEL:-ollama:qwen2.5:3b}}"
ENV_ARGS=()
if [ -f .env ]; then
  ENV_ARGS=(--env-file=.env)
fi

echo "shift:  $SHIFT_ID"
echo "model:  $MODEL"
echo "window: 6 hours, one pass every 30 minutes, heartbeat every 60 seconds"
echo "log:    runs/${SHIFT_ID}.log and runs/${SHIFT_ID}.jsonl"
echo

exec node "${ENV_ARGS[@]}" src/bin.js shift \
  --repo examples/rotting-service \
  --id "$SHIFT_ID" \
  --hours 6 \
  --every-min 30 \
  --heartbeat-sec 60 \
  --max-fixes 2 \
  --model "$MODEL" \
  --require-sonar
