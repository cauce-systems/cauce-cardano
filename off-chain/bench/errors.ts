// Turning a failed action into a reason a person can act on. The raw error
// is always kept next to it, so nothing is hidden.

export type Explained = { reason: string; raw: string };

function rawOf(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause;
    const extra = cause instanceof Error && !error.message.includes(cause.message) ? ` (cause: ${cause.message})` : "";
    return `${error.name}: ${error.message}${extra}`;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** The validator's trace, when the evaluator reports one. */
function traceOf(raw: string): string | undefined {
  const match = raw.match(/(?:Trace|traces?|logs?)\W+["[]*([^"\]\n]{3,200})/i);
  return match?.[1]?.trim();
}

const RULES: [RegExp, (raw: string) => string][] = [
  [/BusyError|spent .* first|BadInputsUTxO|Unknown transaction input|already spent/i, () =>
    "Someone spent that UTxO first (another action got there before this one). Refresh and retry."],
  [/OutsideValidityIntervalUTxO|VALID_FROM_FUTURE|outside.*validity/i, () =>
    "The transaction is outside its time window: the deadline or expiry hasn't passed yet, or has already passed. Wait or check the times."],
  [/Reward\[\d+\] failed|withdrawal: script evaluation failed/i, () =>
    "The agent's mandate wallet refused it: the amount is over a cap (per purchase or for the period) or goes somewhere not on its allow-list."],
  [/EVALUATION_FAILED|script evaluation failed|ScriptFailure|PlutusFailure|ValidationTagMismatch/i, (raw) => {
    const trace = traceOf(raw);
    return `A validator refused the transaction${trace ? `: ${trace}` : ""}. The off-chain checks passed, so this is a rule only the chain enforces (a signature, a key, a value).`;
  }],
  [/no ADA-only UTxO/i, () =>
    "The wallet needs a UTxO holding only ADA (no tokens such as pool shares), and has none. Fund it with plain ADA and retry."],
  [/INSUFFICIENT_FUNDS|InsufficientFunds|ValueNotConservedUTxO|not enough|has no UTxO|fund it first/i, () =>
    "The wallet paying for this doesn't have enough ADA. Fund it (on devnet, use Fund) and retry."],
  [/INSUFFICIENT_COLLATERAL|collateral/i, () =>
    "The paying wallet has no ADA-only UTxO to put up as collateral. Fund it with plain ADA and retry."],
  [/fetch failed|XMLHttpRequest is not defined|ECONNREFUSED|ENOTFOUND|socket hang up|ETIMEDOUT|network error/i, () =>
    "Can't reach the chain. On devnet, start it with `just -f devnet/Justfile dev`; on preprod, check DEMETER_API_KEY and the connection."],
  [/hasn't landed after/i, () =>
    "It was submitted but hasn't shown up on chain yet. It may still land: refresh in a moment before retrying."],
  [/No blueprint/i, () => "There's no blueprint: run `just build` from the repo root, then restart the bench."],
];

/**
 * A plain-language reason for a failed action, and the raw error. The
 * builders' own refusals (deadline not reached, voucher not newer, …) are
 * already written for people, so they pass through as they are.
 */
export function explainError(error: unknown): Explained {
  const raw = rawOf(error);
  for (const [pattern, reason] of RULES) if (pattern.test(raw)) return { reason: reason(raw), raw };
  const message = error instanceof Error ? error.message : raw;
  return { reason: message.split(/ Ledger: /)[0], raw };
}
