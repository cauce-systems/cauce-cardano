import { describe, expect, it, vi } from "vitest";
import { PoolBusyError } from "./errors";
import { withContentionRetry } from "./retry";

describe("withContentionRetry (DESIGN.md › Chain transactions)", () => {
  it("returns the first result when the pool isn't busy", async () => {
    const refresh = vi.fn();
    await expect(withContentionRetry(async () => "ok", refresh)).resolves.toBe("ok");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("on a busy pool, refetches the pool state and retries once", async () => {
    const order: string[] = [];
    let calls = 0;
    const op = async () => {
      order.push(`try ${++calls}`);
      if (calls === 1) throw new PoolBusyError();
      return "ok";
    };
    const refresh = async () => void order.push("refresh");
    await expect(withContentionRetry(op, refresh)).resolves.toBe("ok");
    expect(order).toEqual(["try 1", "refresh", "try 2"]);
  });

  it("gives up after the second busy failure", async () => {
    const op = vi.fn(async () => {
      throw new PoolBusyError();
    });
    await expect(withContentionRetry(op, async () => {})).rejects.toBeInstanceOf(PoolBusyError);
    expect(op).toHaveBeenCalledTimes(2);
  });

  it("doesn't retry other failures", async () => {
    const op = vi.fn(async () => {
      throw new Error("declined");
    });
    await expect(withContentionRetry(op, async () => {})).rejects.toThrow("declined");
    expect(op).toHaveBeenCalledTimes(1);
  });
});
