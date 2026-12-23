#!/usr/bin/env bash
set -e +u
set -o pipefail

. scripts/utils/migration-env.sh

prepare_migration_env

echo "Compiling contracts..."
yarn hardhat compile

echo "Starting migration..."
yarn hardhat --network "$RUN_NETWORK" run --no-compile scripts/utils/migrate.ts

# The steps write the state file as plain JSON. Format it like the committed one, so the diff shows only real changes
yarn prettier --write "$NETWORK_STATE_FILE" || echo "Warning: failed to format $NETWORK_STATE_FILE"

# Need this to get sure the last transactions are mined
# yarn hardhat --network "$RUN_NETWORK" run --no-compile scripts/utils/mine.ts
