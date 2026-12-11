// CLI for the Base Sepolia pieces.
//   npx tsx src/base/cli.ts seller            start the demo seller (#18)
//   npx tsx src/base/cli.ts pay <url>         pay an x402 endpoint (#5)
// Keys never live in the repo: EVM_KEY_FILE points at a file holding a 0x private key.

import { readFileSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";
import { createSeller } from "./seller.js";
import { payX402 } from "./pay.js";

function key(): `0x${string}` {
  const file = process.env.EVM_KEY_FILE;
  if (!file) throw new Error("set EVM_KEY_FILE to a file holding a 0x… EVM private key");
  return readFileSync(file, "utf8").trim() as `0x${string}`;
}

const [cmd, arg] = process.argv.slice(2);

if (cmd === "seller") {
  const payTo = (process.env.SELLER_PAY_TO ?? privateKeyToAccount(key()).address) as `0x${string}`;
  const port = Number(process.env.PORT ?? 4021);
  createSeller({ payTo, price: process.env.PRICE }).listen(port, () =>
    console.log(`x402 seller on :${port}, paying to ${payTo} (Base Sepolia)`),
  );
} else if (cmd === "pay" && arg) {
  try {
    console.log(JSON.stringify(await payX402(arg, key()), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
} else {
  console.error("usage: cli.ts seller | cli.ts pay <url>");
  process.exit(2);
}
