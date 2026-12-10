import { describe, expect, it } from "vitest";

import {
  type Blueprint,
  getBundledValidators,
  getCauceValidators,
  hasBundledBlueprint,
  VALIDATOR_TITLES,
} from "./contract.js";

// The blueprint is bundled before tests run (the npm "pretest" hook calls
// scripts/bundle-blueprint.mjs). The bundled-blueprint tests run only once the
// on-chain component has been built; the others need no blueprint at all.
const bundled = hasBundledBlueprint();

describe("blueprint bindings", () => {
  it.runIf(bundled)(
    "the bundled blueprint carries settlement, pool and share",
    () => {
      const { settlement, pool, share } = getBundledValidators();
      for (const code of [settlement, pool, share]) {
        expect(code).toMatch(/^[0-9a-f]+$/);
      }
    },
  );

  it("binds to the validator titles named in spec/", () => {
    expect(VALIDATOR_TITLES).toEqual({
      settlement: "settlement.settlement.spend",
      pool: "pool.pool.spend",
      share: "share.share.mint",
    });
  });

  it("names the missing validator when the blueprint lacks one", () => {
    const blueprint: Blueprint = {
      validators: [
        { title: "settlement.settlement.spend", compiledCode: "00" },
        { title: "pool.pool.spend", compiledCode: "01" },
      ],
    };
    expect(() => getCauceValidators(blueprint)).toThrow(
      /share\.share\.mint/,
    );
  });
});
