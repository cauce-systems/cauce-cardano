import { describe, expect, it } from "vitest";
import { storesAdapterContract } from "./adapterContract";
import { createMockStores } from "./mock";

const NOW = Date.UTC(2026, 11, 10, 15, 0);

storesAdapterContract("mock", async () => createMockStores({ now: NOW }));

describe("mock stores", () => {
  it("says its numbers are sample data", async () => {
    expect((await createMockStores({ now: NOW }).getStores()).source).toBe("sample");
  });

  it("is the same on every load, so the demo is repeatable", async () => {
    expect(await createMockStores({ now: NOW }).getStores()).toEqual(await createMockStores({ now: NOW }).getStores());
  });

  it("has a sold-out product and sales", async () => {
    const r = await createMockStores({ now: NOW }).getStores();
    expect(r.stores[0]!.products.some((p) => p.stock === 0)).toBe(true);
    expect(r.stores[0]!.orders).toBeGreaterThan(0);
  });
});
