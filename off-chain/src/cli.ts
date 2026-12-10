import {
  getBundledValidators,
  hasBundledBlueprint,
  VALIDATOR_TITLES,
} from "./contract.js";
import { loadEnv } from "./node.js";

// Runnable entry point for `just dev` / `npm start`: shows the bundled
// blueprint and whether the environment is ready to submit transactions. The
// transaction commands arrive with B-04 (#20). The blueprint is bundled from
// ../blueprint/plutus.json before this runs (the npm "pre" hooks call
// scripts/bundle-blueprint.mjs).

function printStatus(): void {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled.");
    console.log(
      "Build the on-chain component first:  just -f ../on-chain/Justfile build",
    );
    return;
  }

  let validators;
  try {
    validators = getBundledValidators();
  } catch (err) {
    // A stale blueprint (built before a validator was added or renamed).
    console.log(err instanceof Error ? err.message : String(err));
    console.log(
      "Rebuild the on-chain component:  just -f ../on-chain/Justfile build",
    );
    return;
  }
  console.log("Bundled on-chain blueprint:");
  for (const key of Object.keys(VALIDATOR_TITLES) as (keyof typeof VALIDATOR_TITLES)[]) {
    console.log(
      `  ${VALIDATOR_TITLES[key].padEnd(28)} ${validators[key].length} hex chars`,
    );
  }
  console.log("");

  const env = loadEnv();
  if (env.ok) {
    console.log("Environment ready.");
  } else {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
  }
}

printStatus();
