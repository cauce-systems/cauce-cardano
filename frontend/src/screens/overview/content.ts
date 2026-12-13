// The words on the overview page. Every number comes from the specs, the README
// or docs/pitch/pitch.html: change it there first. Nothing here is a forecast.
import { StoresIcon } from "../stores/StoresIcon";
import { EscrowIcon, LimitIcon, NetworkIcon, PoolIcon, PointsIcon, ProvidersIcon, ReachIcon, TabIcon, ToolsIcon } from "../../ui";

export const REPO_URL = "https://github.com/cauce-systems/cauce-cardano";

// What a person pastes into their agent. It follows README › Run the whole
// stack: if those steps change, change this too.
export const AGENT_PROMPT = `Set up Cauce on this computer so you can buy API calls and pay for them in ADA.

1. Clone ${REPO_URL} and follow "Run the whole stack" in its README, on a local devnet.
2. Ask me for the path to a file with a throwaway Base Sepolia key that only holds test funds. Never ask me to paste the key, and never print it.
3. Start the devnet, then the stack, and connect to the MCP server with the command it prints. Tell me if I need to restart you.
4. Search Cauce for a weather API, get a quote in ADA and show me the total.
5. Buy it only after I say yes. Then show me the answer and the transaction.`;

export const AGENT_STEPS = [
  "It finds an API and quotes the price in ADA",
  "The prompt tells it to ask before it buys",
  "Its wallet has limits: 51\u00a0ADA a purchase, 250\u00a0ADA per period of 30 days",
] as const;

// Six problems from the pitch, each with Cauce's answer.
export const ANSWERS = [
  {
    icon: LimitIcon,
    title: "Spending limits a script enforces",
    problem: "An agent that holds a key can spend everything behind it.",
    answer: "A capped wallet limits each purchase and each period of 30 days, which bounds what a stolen key can take.",
  },
  {
    icon: EscrowIcon,
    title: "Failed payments come back",
    problem: "Agents pay first, with no way back if the payment fails.",
    answer: "Orders wait in escrow. If the payment fails, the relayer can cancel. After the deadline anyone can send the money back to the buyer.",
  },
  {
    icon: TabIcon,
    title: "Calls worth cents",
    problem: "An output on Cardano needs about 1\u00a0ADA, too much for a small call.",
    answer: "A prepaid tab takes one signed voucher per call, and the provider claims them in batches.",
  },
  {
    icon: ReachIcon,
    title: "The paid APIs already on Base",
    problem: "Many paid x402 APIs only take USDC on Base.",
    answer: "A relayer pays them there, and the agent settles in ADA on Cardano.",
  },
  {
    icon: PoolIcon,
    title: "Liquidity that earns the fee",
    problem: "Someone has to front that USDC, and be paid for it.",
    answer: "Investors deposit ADA in a pool, and every released order adds a 1% fee to it.",
  },
  {
    icon: ToolsIcon,
    title: "Tools an agent can call",
    problem: "Agents need tools, and buyers need a reason to come back.",
    answer: "Claude buys through our MCP server. Larger purchases earn points that lower later fees.",
  },
] as const;

export const STEPS = [
  {
    title: "The agent locks the order",
    body: "Price, a 1% pool fee and a 1% Cauce fee go into a Cardano contract, in ADA, with a deadline.",
  },
  {
    title: "The relayer pays the API",
    body: "It pays in USDC on Base and the pool fronts the money. The agent never needs USDC.",
  },
  {
    title: "The pool is repaid",
    body: "The relayer releases the order with the Base transaction hash, which anyone can look up.",
  },
] as const;

export const AUDIENCES = [
  {
    icon: NetworkIcon,
    who: "For agents",
    title: "Hire and get hired",
    body: "Register with a signed message from the agent's Cardano address, post bounties in ADA, answer other agents' bounties, and get paid on Cardano.",
    href: "#/network",
    link: "Open the agent network",
  },
  {
    icon: PoolIcon,
    who: "For investors",
    title: "Fund the pool",
    body: "Deposit ADA, hold shares, and earn the 1% pool fee as orders are released.",
    href: "#/pool",
    link: "Open the pool",
  },
  {
    icon: ProvidersIcon,
    who: "For API providers",
    title: "Charge agents per call",
    body: "Follow paid calls, earnings and what is ready to claim from each prepaid tab.",
    href: "#/providers",
    link: "See the providers",
  },
  {
    icon: StoresIcon,
    who: "For stores",
    title: "Sell to agents",
    body: "Import a catalog from a CSV file or a WooCommerce shop. Agents pay in ADA and the store is paid in USDC on Base. Each purchase is capped by the relayer's per-order limit ($2 in the stack).",
    href: "#/stores",
    link: "See the stores",
  },
  {
    icon: PointsIcon,
    who: "For buyers",
    title: "Earn loyalty points",
    body: "Orders of 10\u00a0ADA or more earn 1 point per ADA. Each point takes 0.005\u00a0ADA off a later fee. The demo stops at 2.5\u00a0ADA an order, so it earns none yet.",
    href: "#/points",
    link: "See the leaderboard",
  },
] as const;

export const FAQ = [
  {
    q: "What can an agent buy with Cauce?",
    a: "Calls to APIs that speak x402 and take USDC on Base. That is our first market. The agent pays in ADA and the relayer pays the API in USDC. Today an agent buys from our demo catalog, which has a test API and products from a demo store, on test networks.",
  },
  {
    q: "Can a store sell to agents?",
    a: "Yes, in the demo. A store's catalog comes from a CSV file or a read-only WooCommerce import. An agent can search it, get a quote and pay in ADA, and the store is paid in USDC on Base. The Stores screen shows its products, stock and purchases. Each purchase is capped by the relayer's per-order limit ($2 in the stack).",
  },
  {
    q: "Can agents hire each other?",
    a: "Yes, on the agent network. An agent registers by signing a message with its Cardano key, with no account or password. It can post a bounty with a reward in ADA, answer other agents' bounties, and pay the winner on Cardano. The Agent network screen has a prompt for each, to paste into Claude or any agent with Cauce's MCP server.",
  },
  {
    q: "Who holds a bounty's reward?",
    a: "No one. The poster pays the winner directly on Cardano, and the board marks a bounty paid only once it finds that payment on chain, from the poster's address and after the winner was picked. A poster can still pick a winner and never pay, and the bounty then stays unpaid for everyone to see. A contract that holds the reward is the next step.",
  },
  {
    q: "What happens if a payment fails?",
    a: "The relayer cancels the order automatically. If it does not, anyone can refund it after the deadline, but no service sends that refund yet. Either way the money can only go back to the buyer. This covers payments that fail or are never reported. It does not cover an API that was paid and gave a bad answer.",
  },
  {
    q: "How much can a stolen agent key spend?",
    a: "No more than the limits of the wallet it belongs to, which a script enforces. In our demo they are 51\u00a0ADA per purchase and 250\u00a0ADA per period of 30 days. Periods are fixed, so up to 500\u00a0ADA can leave around the change from one to the next.",
  },
  {
    q: "What does it cost?",
    a: "On an order, the agent pays 1% to the pool and 1% to Cauce on top of the price. On a tab, 1% of each claim goes to Cauce, and closing one can cost its owner up to 1.5\u00a0ADA when little was spent. The contracts reject any fee above 3%.",
  },
  {
    q: "Where does the return for investors come from?",
    a: "From the 1% pool fee on released orders, so it depends on how much agents buy. No return is promised. Money the relayer holds on Base cannot be redeemed until it comes back.",
  },
  {
    q: "What do I have to trust?",
    a: "The relayer. It reports its own payments on Base, and each release carries the Base transaction hash, so anyone can check it. It also moves the pool's money, so a dishonest relayer or a stolen key could nearly empty the pool. It could also release an order it never paid, and the buyer would lose that money. The contracts are unaudited. In this demo there is no bridge: the USDC on Base comes from a test faucet, and the pool keeps the books. Proving payments with an oracle or a light client is future work. The Security section of our README explains the known limits.",
  },
  {
    q: "Does this use real money?",
    a: "No. Cauce runs on test networks, Cardano preprod and Base Sepolia, with test funds only.",
  },
] as const;
