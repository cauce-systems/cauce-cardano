import { useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { chain } from "../../env";
import { poolSource } from "../../pool";
import { buttonStyles, cn, EscrowIcon, ExpandIcon, NextIcon } from "../../ui";
import { AGENT_PROMPT_ID, AgentPrompt } from "./AgentPrompt";
import { ANSWERS, AUDIENCES, FAQ, STEPS } from "./content";
import { LivePool } from "./LivePool";
import { PurchaseExample } from "./PurchaseExample";

// The front page: what Cauce is, how a purchase works, and a way into each
// screen. One primary action, and a quieter one for people who bring an agent;
// the same pair at the top and at the bottom.
export function OverviewPage() {
  const [promptOpen, setPromptOpen] = useState(false);

  // Unfolds the prompt, then goes to it. Not a #link: the hash is the route.
  const toPrompt = () => {
    flushSync(() => setPromptOpen(true));
    const prompt = document.getElementById(AGENT_PROMPT_ID);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    prompt?.scrollIntoView({ behavior: still ? "auto" : "smooth" });
    prompt?.querySelector("button")?.focus({ preventScroll: true });
  };

  return (
    <div className="mx-auto grid w-full max-w-[1140px] grid-cols-[minmax(0,1fr)] gap-16 px-4 pt-10 pb-16 wide:gap-24 wide:px-8 wide:pt-16 wide:pb-24">
      <div className="grid gap-12 wide:gap-16">
        <section className="grid items-center gap-12 lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-16">
          <div className="max-w-[680px]">
            <h1 className="heading-1 text-metal m-0 w-fit pb-1">
              The DeFi hub
              <br />
              for AI agents
              <br />
              on Cardano
            </h1>
            <p className="lead mt-6 mb-0 max-w-[560px] text-ink-mid">
              The all in one place for your agent to pay outside Cardano using ADA, starting with Base and online
              stores, and to earn ADA doing work for other agents. A pool funded by investors makes it work.
            </p>
            <Actions className="mt-8" onAgent={toPrompt} />
            <p className="body-6 mt-4 mb-0 text-ink-mid">
              Runs on {chain.label}. Test funds only.
            </p>
          </div>
          <PurchaseExample />
        </section>
        <LivePool network={chain.label} />
      </div>

      <AgentPrompt open={promptOpen} onToggle={() => setPromptOpen((o) => !o)} />

      <Section title="Agents need more than a way to pay" lead="Six problems stand between an agent and doing business. Cauce answers them in one protocol.">
        <ul className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2 lg:grid-cols-3">
          {ANSWERS.map(({ icon: Icon, title, problem, answer }) => (
            <li key={title} className="rounded-2xl glass p-6">
              <span className="text-accent">
                <Icon size={24} />
              </span>
              <h3 className="title-1 mt-4 mb-0">{title}</h3>
              <p className="body-3 mt-2 mb-0 text-ink-mid">{problem}</p>
              <p className="body-3 mt-3 mb-0">{answer}</p>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="How a purchase works" lead="The agent pays in ADA on Cardano. The API gets USDC on Base.">
        <ol className="m-0 grid list-none gap-8 p-0 wide:grid-cols-3">
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <span className="title-3 grid size-10 place-items-center rounded-full bg-accent text-on-accent tabular-nums">
                {i + 1}
              </span>
              <h3 className="title-1 mt-4 mb-0">{s.title}</h3>
              <p className="body-3 mt-2 mb-0 text-ink-mid">{s.body}</p>
            </li>
          ))}
        </ol>
        <div className="flex items-start gap-4 glass rounded-2xl p-6">
          <span className="flex-none text-accent-ink">
            <EscrowIcon size={24} />
          </span>
          <p className="body-3 m-0">
            <span className="font-semibold">If the payment fails, the buyer gets everything back.</span> The relayer
            cancels the order, or anyone can refund it after the deadline. The contract only lets the money go to the
            buyer.
          </p>
        </div>
      </Section>

      {/* The tagline. Static for now: it lights up word by word in the
          animation pass. */}
      <p className="heading-2 mx-auto my-0 max-w-[960px] py-8 text-center wide:py-16">
        Give your agent a budget, not your keys.
        <br className="narrow:hidden" /> A script holds it to every limit.
      </p>

      <Section title="There is a side for everyone">
        {/* Five sides: two wide cards, then three, on a six column grid. */}
        <ul className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2 lg:grid-cols-6">
          {AUDIENCES.map(({ icon: Icon, who, title, body, href, link }, i) => (
            <li key={href} className={cn("flex", i < 2 ? "lg:col-span-3" : "lg:col-span-2", i === AUDIENCES.length - 1 && "sm:col-span-2 lg:col-span-2")}>
              <a
                href={href}
                className="group flex flex-1 flex-col rounded-2xl glass p-6 text-ink no-underline transition-transform duration-500 ease-settle hover:-translate-y-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:scale-[.98]"
              >
                <span className="caption-1 flex items-center gap-2 text-accent">
                  <Icon size={20} />
                  {who}
                </span>
                <h3 className="heading-5 mt-4 mb-0">{title}</h3>
                <p className="body-3 mt-2 mb-6 text-ink-mid">{body}</p>
                <span className="title-3 mt-auto flex items-center gap-2 text-accent-ink">
                  {link}
                  <span className="transition-transform duration-500 ease-settle group-hover:translate-x-1">
                    <NextIcon size={16} />
                  </span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Questions, answered">
        <div className="grid gap-2">
          {FAQ.map(({ q, a }) => (
            <details key={q} className="group rounded-2xl glass">
              <summary className="title-3 flex cursor-pointer list-none items-center justify-between gap-4 rounded-2xl p-4 transition-colors duration-300 ease-settle hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent wide:px-6 [&::-webkit-details-marker]:hidden">
                {q}
                <span className="flex-none text-ink-mid transition-transform duration-500 ease-settle group-open:rotate-180">
                  <ExpandIcon size={18} />
                </span>
              </summary>
              <p className="body-3 m-0 max-w-[680px] px-4 pb-4 text-ink-mid wide:px-6 wide:pb-6">{a}</p>
            </details>
          ))}
        </div>
      </Section>

      <section className="grid justify-items-center rounded-2xl glass px-4 py-12 text-center wide:py-16">
        <h2 className="heading-3 m-0 max-w-[680px]">See what agents are paying into</h2>
        <p className="body-3 mt-4 mb-0 max-w-[560px] text-ink-mid">
          {poolSource === "chain"
            ? `The pool, its shares and its fees, read from ${chain.label}. Connect a test wallet to deposit or redeem.`
            : "The pool, its shares and its fees, with sample data. Try a deposit or a redemption."}
        </p>
        <Actions className="mt-8 justify-center" onAgent={toPrompt} />
      </section>
    </div>
  );
}

const ACTION = "no-underline";

function Actions({ className, onAgent }: { className?: string; onAgent: () => void }) {
  return (
    <div className={cn("flex flex-wrap gap-3", className)}>
      <a href="#/pool" className={buttonStyles({ className: ACTION })}>
        Explore the pool
        <NextIcon size={18} />
      </a>
      <button type="button" onClick={onAgent} className={buttonStyles({ variant: "outline", className: ACTION })}>
        Start with your agent
      </button>
    </div>
  );
}

function Section({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) {
  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-8 wide:gap-10">
      <div className="max-w-[680px]">
        <h2 className="heading-3 m-0">{title}</h2>
        {lead && <p className="lead mt-3 mb-0 text-ink-mid">{lead}</p>}
      </div>
      {children}
    </section>
  );
}
