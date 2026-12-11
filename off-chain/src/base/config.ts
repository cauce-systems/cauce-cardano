// Base Sepolia settings shared by the demo seller (#18) and the payer (#5).
// The relayer (#17) reuses `payX402` to pay real merchants on the same network.

/** CAIP-2 id of Base Sepolia. */
export const BASE_SEPOLIA = "eip155:84532" as const;

/** Public x402 facilitator for testnets. It verifies and settles `exact` payments. */
export const DEFAULT_FACILITATOR_URL = "https://x402.org/facilitator";

/** Test USDC on Base Sepolia (6 decimals). Get some at https://faucet.circle.com */
export const BASE_SEPOLIA_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as const;
