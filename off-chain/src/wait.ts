// How long to wait for a transaction to show up after it is submitted. A local
// devnet makes a block every second, so 90 s is generous; preprod's blocks
// average 22 s and can take 100 s, so set CAUCE_TX_WAIT_MS (milliseconds) there.

/** Default wait for a transaction to land, in milliseconds. Read at call time, like `validitySlackMs`. */
export function txWaitMs(): number {
  const n = Number(process.env.CAUCE_TX_WAIT_MS ?? "");
  return Number.isFinite(n) && n >= 10_000 ? n : 90_000;
}

/**
 * How far before "now" a transaction's validity starts. A node checks the
 * start against its own tip, which lags the clock: by a second or two on a
 * devnet, but by a block or more on preprod (22 s on average, up to 100 s), so
 * a start of "now minus 10 s" can still be in the node's future. Read at call
 * time, so a runner can set CAUCE_VALIDITY_SLACK_MS (milliseconds) for preprod
 * after the modules are loaded.
 */
export function validitySlackMs(fallback = 10_000): number {
  const n = Number(process.env.CAUCE_VALIDITY_SLACK_MS ?? "");
  return Number.isFinite(n) && n >= 1_000 ? n : fallback;
}
