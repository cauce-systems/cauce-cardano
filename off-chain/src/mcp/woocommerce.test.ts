import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseCatalog } from "./catalog.js";
import { fetchWooProducts, importWooStore, mapWooProducts, UNMANAGED_STOCK } from "./woocommerce.js";

const PAY_TO = "0x000000000000000000000000000000000000dEaD";
const fixture = JSON.parse(readFileSync(new URL("./fixtures/woocommerce-products.json", import.meta.url), "utf8")) as Record<string, unknown>[];
const base = { id: 1, name: "Thing", sku: "thing", price: "1.00", type: "simple", status: "publish", manage_stock: true, stock_quantity: 3, stock_status: "instock", short_description: "", description: "" };
const one = (over: Record<string, unknown>) => mapWooProducts([{ ...base, ...over }]);

const json = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });
const USD = { code: "USD" };

/** A fake store: `pages` are the product pages in order. Records every request. */
function fakeStore(pages: unknown[][], o: { currency?: unknown; totalPages?: string } = {}) {
  const calls: { url: URL; headers: Headers; init: RequestInit }[] = [];
  const fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, headers: new Headers(init.headers), init });
    if (url.pathname.endsWith("/data/currencies/current")) return o.currency instanceof Response ? o.currency : json(o.currency ?? USD);
    const page = Number(url.searchParams.get("page") ?? "1");
    return json(pages[page - 1] ?? [], { "x-wp-totalpages": o.totalPages ?? String(pages.length) });
  };
  return { fetch: fetch as typeof globalThis.fetch, calls };
}
const conn = { url: "https://shop.example", consumerKey: "ck_test", consumerSecret: "cs_test" };

describe("WooCommerce product mapping", () => {
  it("maps the real API response of the test store", () => {
    const { products, warnings } = mapWooProducts(fixture);
    expect(warnings).toEqual([]);
    expect(products).toEqual([
      { sku: "tee-m", name: "Cotton t-shirt, size M", description: "Plain black tee. Out of stock on purpose.", priceUsd: "3", stock: 0 },
      { sku: "stick-5", name: "Sticker pack (5)", description: "Five matte vinyl stickers.", priceUsd: "0.5", stock: 100 },
      { sku: "tote-01", name: "Canvas tote bag", description: "Natural cotton canvas, 38 x 42 cm.", priceUsd: "2.5", stock: 12 },
      { sku: "note-a5", name: "A5 dotted notebook", description: "96 pages, dotted grid, lay-flat binding.", priceUsd: "2", stock: 35 },
      { sku: "mug-01", name: "Ceramic coffee mug", description: "A 350 ml white ceramic mug.", priceUsd: "1.5", stock: 20 },
    ]);
  });

  it("skips what is not published or not a simple product, with a warning each", () => {
    const { products, warnings } = mapWooProducts([
      { ...base, id: 1, sku: "ok" },
      { ...base, id: 2, sku: "draft", status: "draft" },
      { ...base, id: 3, sku: "private", status: "private" },
      { ...base, id: 4, sku: "var", type: "variable" },
      { ...base, id: 5, sku: "ext", type: "external" },
    ]);
    expect(products.map((p) => p.sku)).toEqual(["ok"]);
    expect(warnings).toHaveLength(4);
    expect(warnings.join("\n")).toMatch(/draft/);
    expect(warnings.join("\n")).toMatch(/variable/);
  });

  it("strips HTML and treats everything as text", () => {
    const { products } = one({ name: "Mug", short_description: '<p>Nice &amp; <b>big</b> mug</p><script>alert("x")</script>\n<p>Second&nbsp;line &lt;3</p>' });
    expect(products[0]!.description).toBe("Nice & big mug Second line <3"); // a script's body is dropped, not kept as text
  });

  it("uses the short description, then the description, then the name", () => {
    expect(one({ short_description: "<p>Short</p>", description: "<p>Long</p>" }).products[0]!.description).toBe("Short");
    expect(one({ short_description: "", description: "<p>Long</p>" }).products[0]!.description).toBe("Long");
    expect(one({ short_description: "", description: "" }).products[0]!.description).toBe("Thing");
  });

  it("does not split an emoji when it cuts", () => {
    const d = one({ description: `${"a".repeat(498)}😀😀😀` }).products[0]!.description;
    expect(d).toBe(`${"a".repeat(498)}…`);
    expect(d.length).toBeLessThanOrEqual(500);
  });

  it("keeps shop-controlled text in warnings free of control characters", () => {
    const { warnings } = mapWooProducts([{ ...base, status: "x\u001b[31mred\nfake line", sku: "s\u0007" }]);
    expect(warnings.join("")).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });

  it("cuts a long description to 500 characters", () => {
    const d = one({ description: `<p>${"a".repeat(900)}</p>` }).products[0]!.description;
    expect(d).toHaveLength(500);
    expect(d.endsWith("…")).toBe(true);
  });

  it("uses the current price, and the regular price when there is none", () => {
    expect(one({ price: "9.99", regular_price: "12.00" }).products[0]!.priceUsd).toBe("9.99");
    expect(one({ price: "", regular_price: "12.50" }).products[0]!.priceUsd).toBe("12.5");
  });

  it("skips a product with no price, a free one, or a price that is not plain dollars", () => {
    for (const price of ["", "0", "0.00", "-1", "1,50", "abc", "1.0000001", "1e3"]) {
      const r = one({ price, regular_price: "" });
      expect(r.products, price).toEqual([]);
      expect(r.warnings, price).toHaveLength(1);
    }
  });

  it("counts stock: the quantity when the store manages it, a default when it does not, 0 when out", () => {
    expect(one({ manage_stock: true, stock_quantity: 7 }).products[0]!.stock).toBe(7);
    expect(one({ manage_stock: true, stock_quantity: -2 }).products[0]!.stock).toBe(0); // oversold on backorder
    expect(one({ manage_stock: true, stock_quantity: null, stock_status: "instock" }).products[0]!.stock).toBe(0); // counted, but no number: never guess
    expect(one({ manage_stock: false, stock_quantity: null, stock_status: "instock" }).products[0]!.stock).toBe(UNMANAGED_STOCK);
    expect(one({ manage_stock: false, stock_quantity: null, stock_status: "outofstock" }).products[0]!.stock).toBe(0);
    expect(one({ manage_stock: false, stock_quantity: null, stock_status: "onbackorder" }).products[0]!.stock).toBe(0);
    // a managed count of zero wins over a stale "instock" flag
    expect(one({ manage_stock: true, stock_quantity: 0, stock_status: "instock" }).products[0]!.stock).toBe(0);
  });

  it("makes a sku from the store's own, or from the numeric id when there is none", () => {
    expect(one({ sku: "MUG 01_b" }).products[0]!.sku).toBe("mug-01-b");
    expect(one({ id: 42, sku: "" }).products[0]!.sku).toBe("wc-42");
    expect(one({ id: 43, sku: "   " }).products[0]!.sku).toBe("wc-43");
  });

  it("skips the second of two products that end up with the same sku", () => {
    const { products, warnings } = mapWooProducts([
      { ...base, id: 1, sku: "A B" },
      { ...base, id: 2, sku: "a-b" },
    ]);
    expect(products).toHaveLength(1);
    expect(warnings[0]).toMatch(/not unique/);
  });

  it("one bad product skips that product, not the import", () => {
    const { products, warnings } = mapWooProducts([
      { ...base, id: 1, sku: "good" },
      { ...base, id: 2, sku: "bad", name: "Evil\u0000name" },
      { ...base, id: 3, sku: "long", name: "x".repeat(81) },
      { ...base, id: 4, sku: "worse", name: 5 },
      "not an object",
      null,
      { ...base, id: 6, sku: "also-good" },
    ]);
    expect(products.map((p) => p.sku)).toEqual(["good", "also-good"]);
    expect(warnings).toHaveLength(5);
  });

  it("refuses an answer that is not a list of products", () => {
    expect(() => mapWooProducts({ code: "woocommerce_rest_cannot_view" } as unknown as unknown[])).toThrow(/list of products/);
  });
});

describe("WooCommerce import over HTTP", () => {
  it("fetches with HTTP Basic, builds the store and its catalog entries", async () => {
    const { fetch, calls } = fakeStore([fixture]);
    const store = await importWooStore({ ...conn, fetch, storeId: "woo", payTo: PAY_TO, baseUrl: "http://seller.test" });
    expect(store.products).toHaveLength(5);
    expect(store.apis[0]).toMatchObject({ id: "woo-tee-m", resource: "http://seller.test/store/woo/products/tee-m", payTo: PAY_TO, product: { storeId: "woo", sku: "tee-m", priceUsd: "3", stock: 0 } });
    expect(parseCatalog(store.apis)).toHaveLength(5);
    const products = calls.find((c) => c.url.pathname.endsWith("/products"))!;
    expect(products.url.pathname).toBe("/wp-json/wc/v3/products");
    expect(products.url.searchParams.get("per_page")).toBe("100");
    expect(products.headers.get("authorization")).toBe(`Basic ${Buffer.from("ck_test:cs_test").toString("base64")}`);
    // never follow a redirect with the key, never wait forever
    expect(products.init.redirect).toBe("error");
    expect(products.init.signal).toBeDefined();
  });

  it("works for a store installed in a sub-folder", async () => {
    const { fetch, calls } = fakeStore([fixture]);
    await importWooStore({ ...conn, url: "https://example.org/shop/", fetch, storeId: "woo", payTo: PAY_TO, baseUrl: "http://s" });
    expect(calls.some((c) => c.url.pathname === "/shop/wp-json/wc/v3/products")).toBe(true);
  });

  it("reads every page the store announces", async () => {
    const mk = (n: number) => ({ ...base, id: n, sku: `p${n}` });
    const { fetch, calls } = fakeStore([[mk(1), mk(2)], [mk(3)], [mk(4)]]);
    const store = await importWooStore({ ...conn, fetch, storeId: "woo", payTo: PAY_TO, baseUrl: "http://s" });
    expect(store.products.map((p) => p.sku)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(calls.filter((c) => c.url.pathname.endsWith("/products")).map((c) => c.url.searchParams.get("page"))).toEqual(["1", "2", "3"]);
  });

  it("keeps reading until a short page when the shop does not say how many pages it has", async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({ ...base, id: i + 1, sku: `p${i + 1}` }));
    const { fetch, calls } = fakeStore([full, [{ ...base, id: 500, sku: "last" }]], { totalPages: "garbage" });
    const store = await importWooStore({ ...conn, fetch, storeId: "woo", payTo: PAY_TO, baseUrl: "http://s" });
    expect(store.products).toHaveLength(101);
    expect(calls.filter((c) => c.url.pathname.endsWith("/products"))).toHaveLength(2);
    expect(store.warnings.join("\n")).toMatch(/did not say how many pages/);
  });

  it("skips a sku too long for the store id, in the same place the stack reads it", async () => {
    const { fetch } = fakeStore([[{ ...base, sku: "a".repeat(40) }, { ...base, id: 2, sku: "ok" }]]);
    const store = await fetchWooProducts({ ...conn, fetch, storeId: "s".repeat(30) });
    expect(store.products.map((p) => p.sku)).toEqual(["ok"]);
    expect(store.warnings.join("")).toMatch(/too long/);
  });

  it("stops at a page limit instead of reading a huge store forever", async () => {
    const { fetch } = fakeStore([[{ ...base }]], { totalPages: "100000" });
    await expect(importWooStore({ ...conn, fetch, storeId: "woo", payTo: PAY_TO, baseUrl: "http://s" })).rejects.toThrow(/more than \d+ pages/);
  });

  it("allows http only for localhost, and refuses credentials inside the url", async () => {
    const { fetch } = fakeStore([fixture]);
    const run = (url: string) => importWooStore({ ...conn, url, fetch, storeId: "woo", payTo: PAY_TO, baseUrl: "http://s" });
    await expect(run("http://shop.example")).rejects.toThrow(/https/);
    await expect(run("ftp://shop.example")).rejects.toThrow(/https/);
    await expect(run("https://user:pw@shop.example")).rejects.toThrow(/credentials/);
    await expect(run("not a url")).rejects.toThrow(/not a valid URL/);
    await expect(run("http://localhost:8080")).resolves.toBeDefined();
    await expect(run("http://127.0.0.1:8080")).resolves.toBeDefined();
  });

  it("refuses a store that is not priced in dollars", async () => {
    const { fetch } = fakeStore([fixture], { currency: { code: "EUR" } });
    await expect(importWooStore({ ...conn, fetch, storeId: "woo", payTo: PAY_TO, baseUrl: "http://s" })).rejects.toThrow(/EUR/);
  });

  it("carries on, with a warning, when the store will not say its currency", async () => {
    const { fetch } = fakeStore([fixture], { currency: new Response("no", { status: 403 }) });
    const store = await importWooStore({ ...conn, fetch, storeId: "woo", payTo: PAY_TO, baseUrl: "http://s" });
    expect(store.products).toHaveLength(5);
    expect(store.warnings.join("\n")).toMatch(/currency/);
  });

  it("explains a wrong key without echoing it", async () => {
    const fetch = (async () => new Response('{"code":"woocommerce_rest_cannot_view"}', { status: 401 })) as typeof globalThis.fetch;
    const err = await importWooStore({ ...conn, fetch, storeId: "woo", payTo: PAY_TO, baseUrl: "http://s" }).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/401/);
    expect((err as Error).message).not.toMatch(/ck_test|cs_test/);
  });

  it("refuses an oversized answer", async () => {
    const big = (async () => new Response("[" + " ".repeat(2_000), { status: 200 })) as typeof globalThis.fetch;
    await expect(importWooStore({ ...conn, fetch: big, maxBytes: 1_000, storeId: "woo", payTo: PAY_TO, baseUrl: "http://s" })).rejects.toThrow(/larger than/);
  });

  it("refuses an answer that is not JSON", async () => {
    const html = (async () => new Response("<html>login</html>", { status: 200 })) as typeof globalThis.fetch;
    await expect(importWooStore({ ...conn, fetch: html, storeId: "woo", payTo: PAY_TO, baseUrl: "http://s" })).rejects.toThrow(/not JSON/);
  });

  it("fails when nothing can be imported", async () => {
    const { fetch } = fakeStore([[{ ...base, status: "draft" }]]);
    await expect(importWooStore({ ...conn, fetch, storeId: "woo", payTo: PAY_TO, baseUrl: "http://s" })).rejects.toThrow(/no products/i);
  });

  it("checks the store id and payTo like the CSV import does", async () => {
    const { fetch } = fakeStore([fixture]);
    await expect(importWooStore({ ...conn, fetch, storeId: "Bad Id", payTo: PAY_TO, baseUrl: "http://s" })).rejects.toThrow(/store id/);
    await expect(importWooStore({ ...conn, fetch, storeId: "woo", payTo: "0x1", baseUrl: "http://s" })).rejects.toThrow(/payTo/);
  });
});
