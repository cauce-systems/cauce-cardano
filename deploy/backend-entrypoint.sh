#!/bin/sh
# Prepares what the stack reads from files, from the service's variables, then runs it.
set -eu

# The state that survives a restart (the test wallets, the agent's wallet, the relayer's ledger) lives on
# the volume (DATA_DIR). The first time, it is seeded from STACK_STATE_GZ_B64 / STACK_LEDGER_GZ_B64
# (gzip + base64 of .stack/preprod.json and .stack/ledger-preprod.json), when set; after that the volume wins.
DATA_DIR="${DATA_DIR:-/data}"
mkdir -p "$DATA_DIR/stack"
chmod 700 "$DATA_DIR/stack"
# Decode into a temporary file and move it into place only if it is not empty: a truncated value must not
# leave a broken file that every later start would skip seeding over.
seed() { # seed <target> <value>
  if [ ! -f "$1" ] && [ -n "$2" ]; then
    if printf '%s' "$2" | base64 -d 2>/dev/null | gunzip > "$1.tmp" 2>/dev/null && [ -s "$1.tmp" ]; then
      chmod 600 "$1.tmp"
      mv "$1.tmp" "$1"
    else
      rm -f "$1.tmp"
      echo "Ignoring a seed that does not decode: $1" >&2
    fi
  fi
}
seed "$DATA_DIR/stack/preprod.json" "${STACK_STATE_GZ_B64:-}"
seed "$DATA_DIR/stack/ledger-preprod.json" "${STACK_LEDGER_GZ_B64:-}"
unset STACK_STATE_GZ_B64 STACK_LEDGER_GZ_B64
rm -rf .stack
ln -s "$DATA_DIR/stack" .stack

# The Base Sepolia key the relayer pays the provider with: a file (EVM_KEY_FILE), written from EVM_PRIVATE_KEY.
if [ -n "${EVM_PRIVATE_KEY:-}" ]; then
  umask 077
  printf '%s' "$EVM_PRIVATE_KEY" > /tmp/evm.key
  export EVM_KEY_FILE=/tmp/evm.key
  unset EVM_PRIVATE_KEY
fi
export STORE_STOCK_FILE="${STORE_STOCK_FILE:-$DATA_DIR/stack/stock.json}"
# The agent network (agents, bounties, submissions) survives restarts on the volume too.
export NETWORK_DB_FILE="${NETWORK_DB_FILE:-$DATA_DIR/stack/network.sqlite}"

exec node_modules/.bin/tsx src/stack/cli.ts serve
