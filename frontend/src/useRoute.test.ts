import { describe, expect, it } from "vitest";
import { normalizeRoute } from "./useRoute";

describe("normalizeRoute", () => {
  it("keeps a known route", () => {
    expect(normalizeRoute("#/pool")).toBe("#/pool");
  });

  it("sends anything else to the overview", () => {
    expect(normalizeRoute("")).toBe("#/");
    expect(normalizeRoute("#/pol")).toBe("#/");
  });
});
