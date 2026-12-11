// Which providers adapter to run, decided from what is configured. Pure, so it
// is unit-tested; index.ts applies it.
//
// The real one needs both a gateway (GATEWAY_URL in the root .env, written by
// whichever gateway runs) and the settlement validator in the blueprint
// (golden rule 2: the blueprint may be absent). Otherwise the screen falls
// back to the sample data instead of breaking.
export const SETTLEMENT_TITLE = "settlement.settlement.spend";

export type ProvidersChoice = { kind: "gateway"; gatewayUrl: string } | { kind: "sample"; reason: string };

export function chooseProviders(env: { gatewayUrl?: string; blueprintTitles: readonly string[] | null }): ProvidersChoice {
  const gatewayUrl = (env.gatewayUrl ?? "").trim();
  if (!gatewayUrl) return { kind: "sample", reason: "No gateway: GATEWAY_URL is blank in .env" };
  if (!env.blueprintTitles) return { kind: "sample", reason: "No blueprint: run `just build`" };
  if (!env.blueprintTitles.includes(SETTLEMENT_TITLE)) return { kind: "sample", reason: `The blueprint has no ${SETTLEMENT_TITLE}` };
  return { kind: "gateway", gatewayUrl };
}
