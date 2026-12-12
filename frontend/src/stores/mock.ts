// The sample adapter: the demo store from off-chain/stores/demo-store.csv and a
// handful of invented purchases. Fixed, so the demo is repeatable. Every read
// says `source: "sample"`.
import { buildReport, type CatalogStore } from "./build";
import type { Purchase, StoresAdapter } from "./types";

const MIN = 60_000;

const DEMO: CatalogStore = {
  storeId: "demo",
  name: "Demo store",
  payTo: "0x7a3d5c1e9b2f4a60c8d1e3f5a7b9c0d2e4f61a83",
  products: [
    { sku: "mug", name: "Ceramic mug", description: "Hand-glazed ceramic mug (taza de ceramica), 300 ml, for coffee or tea", priceUsd: "0.90", stock: 3, sold: 2 },
    { sku: "notebook", name: "Dotted notebook", description: "A5 dotted notebook (cuaderno), 120 pages, recycled paper", priceUsd: "0.95", stock: 8, sold: 2 },
    { sku: "bottle", name: "Steel water bottle", description: "Insulated steel bottle (botella termica), 500 ml, keeps drinks cold for 24 hours", priceUsd: "1.00", stock: 2, sold: 1 },
    { sku: "tote", name: "Canvas tote bag", description: "Sturdy canvas shopping bag (bolsa de tela) with a long handle", priceUsd: "1.00", stock: 0, sold: 0 },
  ],
};

// Minutes before "now" and what was bought.
const SALES: [number, string][] = [
  [12, "mug"],
  [95, "notebook"],
  [190, "bottle"],
  [420, "notebook"],
  [1_300, "mug"],
];

function hash(i: number) {
  return (i + 1).toString(16).padStart(2, "0").repeat(32);
}

export function createMockStores({
  // A fixed clock for tests. Without it the sample history follows the real time.
  now,
  // How long a read takes, so the skeletons show.
  delayMs = 0,
}: { now?: number; delayMs?: number } = {}): StoresAdapter {
  return {
    async getStores() {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      const at = now ?? Date.now();
      const sales: Purchase[] = SALES.map(([ago, sku], i) => {
        const p = DEMO.products.find((x) => x.sku === sku)!;
        return { orderHash: hash(i), storeId: DEMO.storeId, sku, name: p.name, priceUsd: p.priceUsd, at: at - ago * MIN };
      });
      return buildReport("sample", at, [structuredClone(DEMO)], sales);
    },
  };
}
