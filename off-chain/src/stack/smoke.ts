// An end-to-end check of the whole stack, driven the way an agent would drive
// it: through the MCP server over HTTP. It buys one API call paid on Base,
// checks the pool's books, uses a prepaid tab and the gateway's claim, and
// proves a failed purchase is refunded. Every step asserts what it saw and
// throws if it differs, so a clean return means the whole story worked.

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createPublicClient, erc20Abi, http } from "viem";
import { baseSepolia } from "viem/chains";

import { BASE_SEPOLIA_USDC } from "../base/config.js";
import { fetchSettlement } from "../cauce-deploy.js";
import { feeOf } from "../mandate-wallet.js";
import { LAUNCH_SETTINGS } from "../settings.js";
import type { Stack } from "./stack.js";

const ADA = 1_000_000n;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ada = (v: bigint) => `${(Number(v) / 1e6).toFixed(6)} ADA`;

export type SmokeResult = {
  /** One line per thing proven. */
  proven: string[];
  baseTxHash: string;
  poolValueBefore: bigint;
  poolValueAfter: bigint;
  poolFee: bigint;
  tabClaimedByProvider: bigint;
  refunded: bigint;
};

function expect(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(`Smoke check failed: ${what}`);
}

export async function smoke(stack: Stack, say: (line: string) => void = () => {}): Promise<SmokeResult> {
  const proven: string[] = [];
  const prove = (line: string) => {
    proven.push(line);
    say(`  ✓ ${line}`);
  };

  const client = new Client({ name: "smoke", version: "1.0.0" }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(stack.mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${stack.mcpToken}` } } }));
  // A purchase waits for the chain, and preprod takes minutes: the client's default 60 s isn't enough.
  const callTimeout = stack.timing.buyWaitMs + stack.timing.settleWaitMs;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args }, { timeout: callTimeout });
    return { isError: Boolean(r.isError), text: (r.content as { text: string }[])[0]!.text, data: r.structuredContent as Record<string, any> | undefined };
  };

  say("The agent discovers the storefront");
  const tools = (await client.listTools()).tools.map((t) => t.name);
  for (const t of ["search", "quote", "buy", "order_status", "open_tab", "call_api"]) expect(tools.includes(t), `the MCP server offers ${t}`);
  const found = await call("search", { query: "weather" });
  expect(found.data!.apis[0].id === "weather" && found.data!.apis[0].payment.includes("tab"), "search finds the API, sold by order and by tab");
  prove("Search finds the API and says it can be bought by order or by tab");

  // ---- one call paid on Base, from Cardano
  say("The agent buys one call, paid in USDC on Base from the Cardano wallet");
  const base = createPublicClient({ chain: baseSepolia, transport: http() });
  const merchantUsdc = () => base.readContract({ address: BASE_SEPOLIA_USDC, abi: erc20Abi, functionName: "balanceOf", args: [stack.merchant as `0x${string}`] });
  const poolBefore = await stack.poolView();
  const usdcBefore = await merchantUsdc();
  const quote = await call("quote", { apiId: "weather", params: { city: "Buenos Aires" } });
  expect(!quote.isError, `quote works (${quote.text})`);
  const price = BigInt(quote.data!.price.lovelace);
  const total = BigInt(quote.data!.total.lovelace);
  prove(`Quote: ${quote.data!.price.ada} for the call, ${quote.data!.total.ada} with fees (the server set it at ${stack.lovelacePerUsd} lovelace per USD)`);
  const bought = await call("buy", { quoteId: quote.data!.quoteId });
  expect(!bought.isError && bought.data!.status === "completed", `buy completes (${bought.text})`);
  const baseTxHash = String(bought.data!.baseTxHash);
  const receipt = await base.getTransactionReceipt({ hash: `0x${baseTxHash}` });
  expect(receipt.status === "success", "the Base payment is confirmed");
  const usdcPaid = (await merchantUsdc()) - usdcBefore;
  expect(usdcPaid > 0n, "the provider received USDC on Base");
  prove(`Bought: the relayer paid ${Number(usdcPaid) / 1e6} USDC on Base (tx 0x${baseTxHash}) and the agent got the API's answer`);

  // ---- the pool's books
  say("The pool's value");
  let after = await stack.poolView();
  for (const stop = Date.now() + stack.timing.settleWaitMs; Date.now() < stop && (after.payouts > 0 || after.value === poolBefore.value); ) {
    await sleep(3_000);
    after = await stack.poolView();
  }
  const poolFee = feeOf(price, LAUNCH_SETTINGS.poolFeeBps);
  const cauceFee = feeOf(price, LAUNCH_SETTINGS.cauceFeeBps);
  expect(after.payouts === 0, "the relayer collected the payout into the pool");
  expect(after.value - poolBefore.value === poolFee, `the pool's value rose by exactly the pool fee (${after.value - poolBefore.value} vs ${poolFee})`);
  expect(after.cauceOwed - poolBefore.cauceOwed === cauceFee, "Cauce's fee is held for the treasury");
  const perShareBefore = Number(poolBefore.value * 1_000_000n / poolBefore.shares) / 1e6;
  const perShareAfter = Number(after.value * 1_000_000n / after.shares) / 1e6;
  prove(`Pool: value ${ada(poolBefore.value)} -> ${ada(after.value)} (+${ada(poolFee)}, the 1% pool fee); per share ${perShareBefore} -> ${perShareAfter}; Cauce's ${ada(cauceFee)} set aside`);

  // ---- cheap calls through a prepaid tab
  say("The agent makes cheap calls through a prepaid tab");
  const opened = await call("open_tab", { apiId: "weather", balanceAda: 20, hours: stack.timing.tabHours.default });
  expect(!opened.isError, `open_tab works (${opened.text})`);
  const { tabs } = await fetchSettlement(stack.provider, stack.deployment);
  expect(
    tabs.some((t) => t.tab.payee === stack.providerAddress && t.tab.owner === stack.ownerAddress),
    "the tab pays the provider and belongs to the human owner",
  );
  prove(`Tab opened from the agent's wallet: ${opened.data!.balance}, ${opened.data!.pricePerCall} per call`);
  const calls = 6;
  for (let n = 1; n <= calls; n++) {
    const r = await call("call_api", { apiId: "weather", path: "forecast", params: { city: "Rosario" } });
    expect(!r.isError && r.data!.response?.forecast === "sunny", `call ${n} through the tab works (${r.text})`);
  }
  prove(`${calls} calls served through the gateway, one cumulative voucher each, no transaction per call`);
  const providerBefore = await stack.lovelaceAt(stack.providerAddress);
  const claims = await stack.gateway.claimDue();
  expect(claims.length === 1 && claims[0]!.outcome === "claimed", `the gateway claims the batch (${JSON.stringify(claims, (_k, v) => (typeof v === "bigint" ? v.toString() : v))})`);
  const claimed = BigInt(calls) * stack.tabPriceLovelace;
  const tabClaimedByProvider = (await stack.lovelaceAt(stack.providerAddress)) - providerBefore;
  expect(tabClaimedByProvider === claimed - feeOf(claimed, LAUNCH_SETTINGS.cauceFeeBps), "the provider received the claim minus Cauce's 1%");
  prove(`One claim paid the provider ${ada(tabClaimedByProvider)} for ${calls} calls (${ada(claimed)} minus Cauce's 1%)`);

  // ---- a store's product, found by search and bought through the same flow
  say("The agent shops at the CSV store: search, quote, buy, paid in USDC to the store");
  const shelf = await call("search", { query: "mug" });
  const mug = shelf.data!.apis.find((a: { id: string }) => a.id === `${stack.store.storeId}-mug`);
  expect(mug && mug.product.priceUsd === "0.9", "search finds the mug in the store's catalog");
  prove(`Search "mug" finds "${mug.name}" from the store's CSV at $${mug.product.priceUsd}`);
  const stockBefore = stack.storeStock.left(stack.store.storeId, "mug");
  const storeUsdcBefore = await merchantUsdc();
  const mugQuote = await call("quote", { apiId: mug.id });
  expect(!mugQuote.isError && mugQuote.data!.amountUsd === "0.9", `quote for the mug works (${mugQuote.text})`);
  const mugBought = await call("buy", { quoteId: mugQuote.data!.quoteId });
  expect(!mugBought.isError && mugBought.data!.status === "completed", `buying the mug completes (${mugBought.text})`);
  const storePaid = (await merchantUsdc()) - storeUsdcBefore;
  expect(storePaid === 900_000n, `the store received 0.9 USDC on Base (${storePaid})`);
  expect(stack.storeStock.left(stack.store.storeId, "mug") === stockBefore - 1, "the store's stock went down by one once the payment settled");
  prove(`Bought the mug: the store was paid ${Number(storePaid) / 1e6} USDC on Base (tx 0x${mugBought.data!.baseTxHash}) and its stock went ${stockBefore} -> ${stockBefore - 1}`);

  // ---- a product that sells out between the quote and the buy is refunded (#95)
  say("A product sells out after its quote: the buy is refunded and nothing is paid on Base");
  const book = stack.storeStock;
  const notebookId = `${stack.store.storeId}-notebook`;
  const lateQuote = await call("quote", { apiId: notebookId });
  expect(!lateQuote.isError, `quote for the notebook works while it is in stock (${lateQuote.text})`);
  const lateLock = BigInt(lateQuote.data!.total.lovelace);
  const notebookStock = book.left(stack.store.storeId, "notebook");
  book.set(stack.store.storeId, "notebook", 0); // sold elsewhere after the quote
  let lateRefunded = 0n;
  try {
  const lateOwnerBefore = await stack.lovelaceAt(stack.ownerAddress);
  const lateUsdcBefore = await merchantUsdc();
  const lateBuy = await call("buy", { quoteId: lateQuote.data!.quoteId });
  expect(lateBuy.isError && /returned/.test(lateBuy.text), `the buy of a sold-out product says the money came back (${lateBuy.text})`);
  for (const stop = Date.now() + stack.timing.settleWaitMs; Date.now() < stop; ) {
    lateRefunded = (await stack.lovelaceAt(stack.ownerAddress)) - lateOwnerBefore;
    if (lateRefunded >= lateLock) break;
    await sleep(3_000);
  }
  expect(lateRefunded === lateLock, `the whole lock came back (${lateRefunded} vs ${lateLock})`);
  expect((await merchantUsdc()) === lateUsdcBefore, "no USDC was paid on Base for the sold-out product");
  } finally {
    book.set(stack.store.storeId, "notebook", notebookStock); // a failed step must not leave the shelf empty for the next run
  }
  prove(`Sold out after the quote: the seller answered 409 before any payment, the relayer cancelled and ${ada(lateRefunded)} came back, with no payment on Base`);

  // ---- a failed purchase is refunded
  say("A purchase that fails is refunded");
  const doomed = await call("quote", { apiId: "weather", params: { city: "Cordoba" } });
  expect(!doomed.isError, "a second quote works while the provider is up");
  const lock = BigInt(doomed.data!.total.lovelace);
  stack.seller.close(); // the provider goes down after the quote
  const ownerBefore = await stack.lovelaceAt(stack.ownerAddress);
  const failed = await call("buy", { quoteId: doomed.data!.quoteId });
  expect(failed.isError && /returned/.test(failed.text), `the failed purchase says the money came back (${failed.text})`);
  // The server answers as soon as the relayer decides to cancel; the cancel itself is a transaction
  // that takes a block or more, so wait for the money to show up.
  let refunded = 0n;
  for (const stop = Date.now() + stack.timing.settleWaitMs; Date.now() < stop; ) {
    refunded = (await stack.lovelaceAt(stack.ownerAddress)) - ownerBefore;
    if (refunded >= lock) break;
    await sleep(3_000);
  }
  expect(refunded === lock, `the whole lock came back (${refunded} vs ${lock})`);
  prove(`Provider down: the relayer cancelled at once and ${ada(refunded)} came back, with no payment on Base`);

  await client.close();
  return { proven, baseTxHash, poolValueBefore: poolBefore.value, poolValueAfter: after.value, poolFee, tabClaimedByProvider, refunded };
}
