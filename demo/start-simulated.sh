#!/usr/bin/env bash
# Starts the simulated demo (see Dockerfile.simulated): the local backend, then the page built
# for the deployment it just wrote. Exits when either dies, so the platform restarts it - from
# scratch, as every start deploys fresh chains.
set -euo pipefail
LOG=/tmp/local.log

cd /app/demo/operator
# A fresh admin key per start (not anvil's well-known one); the faucet gets public limits.
ADMIN_KEY=random FAUCET_COOLDOWN_MS="${FAUCET_COOLDOWN_MS:-600000}" FAUCET_PER_IP_LIMIT="${FAUCET_PER_IP_LIMIT:-20}" \
  npx tsx src/local/local-cli.ts > >(tee "$LOG") 2>&1 &
BACKEND=$!

for _ in $(seq 1 300); do
  grep -q "ready:" "$LOG" 2>/dev/null && break
  kill -0 "$BACKEND" 2>/dev/null || { echo "the local backend exited"; exit 1; }
  sleep 1
done
grep -q "ready:" "$LOG" || { echo "the local backend did not come up"; exit 1; }

cd /app/demo/frontend
VITE_DEPLOYMENT_JSON="$(cat /app/deployments/local.json)" npx vite build --logLevel warn
OPERATOR_URL=http://127.0.0.1:8787 node server.mjs &
PAGE=$!

wait -n "$BACKEND" "$PAGE"
echo "a process exited; stopping"
exit 1
