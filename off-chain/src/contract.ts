import { bundledBlueprint } from "./blueprint.generated.js";

// Core, framework-agnostic bindings to the Cauce validators. This module has no
// Node-only dependencies (no `fs`), so it is safe to import in a browser
// frontend as well as a backend. The on-chain blueprint is bundled in at build
// time from ../blueprint/plutus.json (see scripts/bundle-blueprint.mjs), so
// consumers never supply it.
//
// Transaction builders for each validator come with B-04 (#20). Their datum,
// redeemer and parameter shapes are in spec/settlement.md and spec/pool.md.

/** Plutus language version the on-chain validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

/**
 * Shape of the CIP-57 blueprint produced by the on-chain `aiken build`. Only
 * the fields this library reads are named; the index signature tolerates the
 * many other fields a real plutus.json carries (preamble, definitions, …).
 */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/**
 * Blueprint titles of the validators, as `<module>.<validator>.<purpose>`.
 * spec/ names the same titles; keep them stable, other tracks bind to them.
 */
export const VALIDATOR_TITLES = {
  settlement: "settlement.settlement.spend",
  pool: "pool.pool.spend",
  share: "share.share.mint",
} as const;

/** Compiled (unparameterized) code of each validator. */
export type CauceValidators = Record<keyof typeof VALIDATOR_TITLES, string>;

/** The compiled code of the validator with this exact blueprint title. */
export function findValidator(blueprint: Blueprint, title: string): string {
  const validator = blueprint.validators.find((v) => v.title === title);
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(
      `Validator "${title}" not found in blueprint. Available: ${known}`,
    );
  }
  return validator.compiledCode;
}

/** Pull the settlement, pool and share validators out of a blueprint. */
export function getCauceValidators(blueprint: Blueprint): CauceValidators {
  return {
    settlement: findValidator(blueprint, VALIDATOR_TITLES.settlement),
    pool: findValidator(blueprint, VALIDATOR_TITLES.pool),
    share: findValidator(blueprint, VALIDATOR_TITLES.share),
  };
}

/** The blueprint inlined at build time, or null if none was bundled. */
export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/**
 * The validators bundled at build time. Throws if none was bundled: build the
 * on-chain component (its `just build` writes ../blueprint/plutus.json), then
 * run the off-chain `just build`.
 */
export function getBundledValidators(): CauceValidators {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`.",
    );
  }
  return getCauceValidators(bundledBlueprint);
}
