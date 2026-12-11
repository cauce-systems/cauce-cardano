// Amounts typed by a person ↔ base units in code. People type ADA; the code
// only ever handles lovelace (DESIGN.md › Chain transactions). Exact: bigint
// and string arithmetic, never floating point.

export const ADA_DECIMALS = 6;
// The share token has no decimals on chain; the dashboard shows it with 6,
// like ADA, so a pool launched 1:1 starts at 1 ADA per share.
export const SHARE_DECIMALS = 6;

export type Parsed = { ok: true; value: bigint } | { ok: false; error: string };

function parseUnits(
  text: string,
  decimals: number,
  messages: { invalid: string; zero: string },
): Parsed {
  const trimmed = text.trim();
  // A comma is only a thousands separator in groups of three ("1,000.5").
  // Anything else ("2,5") is a decimal comma: refuse it rather than read 25.
  if (trimmed.includes(",") && !/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(trimmed))
    return { ok: false, error: "Use a dot for decimals, like 2.5" };
  const clean = trimmed.replace(/,/g, "");
  const match = /^(\d*)(?:\.(\d*))?$/.exec(clean);
  if (!match || (!match[1] && !match[2])) return { ok: false, error: messages.invalid };
  const [, whole = "", fraction = ""] = match;
  if (fraction.length > decimals) return { ok: false, error: `Use at most ${decimals} decimals` };
  const value = BigInt((whole || "0") + fraction.padEnd(decimals, "0"));
  if (value <= 0n) return { ok: false, error: messages.zero };
  return { ok: true, value };
}

export function parseAda(text: string): Parsed {
  return parseUnits(text, ADA_DECIMALS, {
    invalid: "Enter an amount in ADA, like 250",
    zero: "Enter more than 0 ADA",
  });
}

export function parseShares(text: string): Parsed {
  return parseUnits(text, SHARE_DECIMALS, {
    invalid: "Enter a number of shares, like 120",
    zero: "Enter more than 0 shares",
  });
}

// Base units → "48,210.25", rounded down to `maxDecimals`, trailing zeros cut.
export function formatUnits(value: bigint, decimals: number, maxDecimals: number): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const scale = 10n ** BigInt(decimals);
  const whole = (abs / scale).toLocaleString("en-US");
  const fraction = (abs % scale).toString().padStart(decimals, "0").slice(0, maxDecimals).replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

export function formatAda(lovelace: bigint, maxDecimals = 2): string {
  return `${formatUnits(lovelace, ADA_DECIMALS, maxDecimals)} ADA`;
}

// For an input's value: all 6 decimals, no unit, no grouping.
export function adaInputValue(lovelace: bigint): string {
  return formatUnits(lovelace, ADA_DECIMALS, ADA_DECIMALS).replace(/,/g, "");
}

export function sharesInputValue(shares: bigint): string {
  return formatUnits(shares, SHARE_DECIMALS, SHARE_DECIMALS).replace(/,/g, "");
}

export function formatShares(shares: bigint, maxDecimals = 2): string {
  const text = formatUnits(shares, SHARE_DECIMALS, maxDecimals);
  return `${text} ${text === "1" ? "share" : "shares"}`;
}
