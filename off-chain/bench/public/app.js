// The bench page: renders /api/state, sends actions to /api/action and
// follows /api/log. No framework, no build step. Text from the server is
// always inserted as text, never as HTML.

const $ = (id) => document.getElementById(id);
const ada = (lovelace) => (lovelace === null || lovelace === undefined ? "—" : `${(Number(lovelace) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 6 })} ADA`);
const short = (s) => (s && s.length > 22 ? `${s.slice(0, 12)}…${s.slice(-8)}` : s);
const when = (iso) => new Date(iso).toLocaleString();

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined) node.append(c instanceof Node ? c : String(c));
  return node;
}

function table(headers, rows) {
  if (rows.length === 0) return el("div", { class: "empty" }, "None.");
  return el("table", {}, el("tr", {}, headers.map((h) => el("th", {}, h))), rows.map((r) => el("tr", {}, r.map((c) => el("td", {}, c)))));
}

function kv(pairs) {
  return el("dl", { class: "kv" }, pairs.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]));
}

function failed(part) {
  return part && typeof part === "object" && "error" in part ? el("div", { class: "failed" }, part.error) : null;
}

async function act(action, params = {}) {
  const res = await fetch("/api/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, params }) });
  if (!res.ok) alertLog(`Couldn't run ${action}: ${(await res.json()).error}`);
  followLog();
}

function alertLog(text) {
  $("banners").prepend(el("div", { class: "banner bad" }, text));
}

function button(label, action, params, enabled = true, title) {
  return el("button", { type: "button", disabled: !enabled, title, onclick: () => act(action, params) }, label);
}

// ------------------------------------------------------------ rendering

function renderStatus(s) {
  $("network").textContent = s.label === "devnet" ? `devnet (CARDANO_NETWORK=${s.network})` : s.network;
  $("chain").textContent = s.chain === "up" ? "chain: up" : s.missing.length ? "chain: not configured" : `chain: ${s.chain}`;
  $("chain").className = `tag ${s.chain === "up" ? "ok" : "failed"}`;
  const banners = $("banners");
  banners.replaceChildren();
  if (s.missing.length) {
    banners.append(el("div", { class: "banner warn" }, el("strong", {}, "Not ready: "), el("ul", {}, s.missing.map((m) => el("li", {}, m)))));
  } else if (s.chain !== "up" && s.chain !== "unknown") {
    banners.append(el("div", { class: "banner bad" }, s.chain));
  }
  if (s.archived) banners.append(el("div", { class: "banner warn" }, s.archived));
  if (!s.blueprint) banners.append(el("div", { class: "banner warn" }, "No blueprint bundled: run `just build` from the repo root, then restart the bench."));
  if (s.generatedWallet) {
    banners.append(el("div", { class: "banner warn" }, "Using a throwaway wallet generated for this session (no MNEMONIC in off-chain/.env.local). It's gone when the bench stops; fine on a devnet."));
  }
}

function renderRoles(roles, faucet) {
  const box = $("roles");
  if (failed(roles)) return box.replaceChildren(failed(roles));
  box.className = "";
  box.replaceChildren(
    table(
      ["Role", "What it does", "Address", "Balance", ""],
      roles.map((r) => [
        el("strong", {}, r.role),
        r.note,
        el("span", { class: "mono", title: r.address }, short(r.address)),
        r.lovelace === undefined ? "—" : el("span", {}, ada(r.lovelace), r.shares && r.shares !== "0" ? el("div", {}, `${Number(r.shares) / 1e6} shares`) : null),
        faucet ? button("Fund 100", "fund", { role: r.role, ada: "100" }) : "",
      ]),
    ),
  );
}

function renderInstance(instance, settings) {
  const box = $("instance");
  if (!instance) return box.replaceChildren("Not set up yet.");
  box.className = "";
  box.replaceChildren(
    kv([
      ["Settings policy", el("span", { class: "mono" }, instance.settingsPolicy)],
      ["Settlement address", el("span", { class: "mono" }, instance.settlementAddress)],
      ["Pool address", el("span", { class: "mono" }, instance.poolAddress)],
      ["Fees and caps", failed(settings) ?? (settings ? `pool ${Number(settings.poolFeeBps) / 100}%, Cauce ${Number(settings.cauceFeeBps) / 100}%, orders up to ${ada(settings.maxOrderPrice)}, outside up to ${ada(settings.outsideCap)}` : "—")],
    ]),
  );
}

function renderMandate(m) {
  const box = $("mandate");
  if (!m) return box.replaceChildren("No mandate wallet yet.");
  if (failed(m)) return box.replaceChildren(failed(m));
  box.className = "";
  box.replaceChildren(
    kv([
      ["Balance", `${ada(m.balance)} (the agent can spend ${ada(m.spendable)}; 2 ADA stay for the wallet itself)`],
      ["Spent this period", `${ada(m.spentThisPeriod)} of ${ada(m.caps.periodMax)}`],
      ["Left this period", ada(m.leftThisPeriod)],
      ["Period ends", when(m.periodEnds)],
      ["Per purchase", `up to ${ada(m.caps.perPurchaseMax)}`],
      ["Address", el("span", { class: "mono" }, m.address)],
    ]),
  );
}

function renderSettlement(s) {
  const orders = $("orders");
  const tabs = $("tabs");
  if (!s) {
    orders.replaceChildren("—");
    tabs.replaceChildren("—");
    return;
  }
  if (failed(s)) {
    orders.replaceChildren(failed(s));
    tabs.replaceChildren(failed(s));
    return;
  }
  orders.className = "";
  orders.replaceChildren(
    el("h3", { style: "font-size:13px;margin:8px 0 4px" }, "Open orders"),
    table(
      ["Order", "Price", "Locked", "Deadline", ""],
      s.orders.map((o) => [
        el("span", { class: "mono" }, short(o.ref)),
        ada(o.price),
        ada(o.lovelace),
        when(o.deadline),
        el("span", {}, button("Release", "release", { order: o.ref }, !o.canRefund, "Relayer, before the deadline"), " ",
          button("Refund", "refund", { order: o.ref }, o.canRefund, "Anyone, after the deadline"), " ",
          button("Cancel", "cancel", { order: o.ref }, true, "Relayer, any time")),
      ]),
    ),
    s.unreadable.length ? el("p", { class: "why" }, `${s.unreadable.length} UTxO(s) at settlement that aren't a valid order or tab (ignored).`) : null,
  );
  tabs.className = "";
  tabs.replaceChildren(
    el("h3", { style: "font-size:13px;margin:8px 0 4px" }, "Open tabs"),
    table(
      ["Tab id", "Payee", "Holds", "Claimed", "Fees", "Newest voucher", "Expires", ""],
      s.tabs.map((t) => {
        const amount = el("input", { value: (Number(t.voucher ?? t.claimed) / 1e6 + 6).toString(), size: 5, title: "Cumulative ADA" });
        return [
          el("span", { class: "mono" }, short(t.tabId)),
          t.payee === "pool" ? "the pool" : el("span", { class: "mono" }, short(t.payee)),
          ada(t.lovelace),
          ada(t.claimed),
          ada(t.fees),
          t.voucher === null ? "—" : ada(t.voucher),
          when(t.expiry),
          el("span", {},
            amount, " ",
            el("button", { type: "button", disabled: t.expired, title: "Agent: cumulative total", onclick: () => act("voucher", { tabId: t.tabId, amount: amount.value }) }, "Sign voucher"), " ",
            button("Claim", "claim", { tabId: t.tabId }, !t.expired && t.voucher !== null, "Payee, before expiry"), " ",
            button("Close", "close", { tabId: t.tabId }, t.expired, "Anyone, after expiry")),
        ];
      }),
    ),
  );
}

function renderPool(p) {
  const box = $("pool");
  if (!p) return box.replaceChildren("—");
  if (failed(p)) return box.replaceChildren(failed(p));
  box.className = "";
  box.replaceChildren(
    kv([
      ["Total shares", `${Number(p.shares) / 1e6}`],
      ["My shares (owner)", `${Number(p.myShares) / 1e6}`],
      ["Value per share", `${p.valuePerShare} ADA`],
      ["Pool value V", ada(p.value)],
      ["ADA in the pool B", ada(p.lovelace)],
      ["Outside Cardano (outside)", ada(p.outside)],
      ["Held for Cauce (cauce_owed)", ada(p.cauceOwed)],
    ]),
    el("h3", { style: "font-size:13px;margin:8px 0 4px" }, "Payouts waiting to be collected"),
    table(["Payout", "Amount", "Cauce's part"], p.payouts.map((x) => [el("span", { class: "mono" }, short(x.ref)), ada(x.lovelace), ada(x.cauceFee)])),
  );
}

function renderLog(entries) {
  const box = $("entries");
  if (!entries.length) return box.replaceChildren("Nothing yet.");
  box.className = "";
  box.replaceChildren(
    ...entries.map((e) =>
      el("div", { class: "entry" },
        el("div", { class: "head" }, el("strong", { class: e.status }, e.status), el("span", {}, `#${e.id} ${e.role}`), el("span", { class: "why" }, new Date(e.at).toLocaleTimeString())),
        el("div", {}, e.summary),
        e.txHash ? el("div", {}, "tx ", el("a", { href: e.explorer, target: "_blank", rel: "noreferrer", class: "mono" }, short(e.txHash)), e.fee ? ` · fee ${e.fee}` : "", e.size ? ` · ${e.size} bytes` : "") : null,
        e.note ? el("div", { class: "why" }, e.note) : null,
        e.reason ? el("div", { class: "failed" }, e.reason) : null,
        e.raw ? el("details", {}, el("summary", {}, "Raw error"), el("pre", {}, e.raw)) : null,
      ),
    ),
  );
}

// ------------------------------------------------------------ loop

let following = false;

async function refresh() {
  try {
    const s = await (await fetch("/api/state")).json();
    renderStatus(s.status);
    renderRoles(s.roles ?? [], s.status.faucet);
    renderInstance(s.instance, s.settings);
    renderMandate(s.mandate);
    renderSettlement(s.settlement);
    renderPool(s.pool);
    renderLog(s.log ?? []);
  } catch (error) {
    alertLog(`The bench isn't answering: ${error}`);
  }
}

async function followLog() {
  if (following) return;
  following = true;
  try {
    for (;;) {
      const entries = await (await fetch("/api/log")).json();
      renderLog(entries);
      if (!entries.some((e) => e.status === "running")) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
  } finally {
    following = false;
  }
  await refresh();
}

for (const form of document.querySelectorAll("form[data-action]")) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    act(form.dataset.action, Object.fromEntries(new FormData(form)));
  });
}
$("refresh").addEventListener("click", refresh);
refresh();
setInterval(() => following || refresh(), 20_000);
