// Done-when for #25: `.env.example` names the provider key and commits no
// secrets.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const example = readFileSync(resolve(__dirname, "../.env.example"), "utf-8");
const assignments = example
  .split("\n")
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith("#"))
  .map((l) => {
    const i = l.indexOf("=");
    return { key: l.slice(0, i), value: l.slice(i + 1) };
  });

describe(".env.example", () => {
  it("lists the optional Blockfrost key", () => {
    expect(assignments.map((a) => a.key)).toContain(
      "VITE_BLOCKFROST_PROJECT_ID",
    );
  });

  it("has every value empty", () => {
    expect(assignments.filter((a) => a.value !== "")).toEqual([]);
  });
});
