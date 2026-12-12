import { CheckIcon, cn, CopyButton, ExpandIcon } from "../../ui";
import { AGENT_PROMPT, AGENT_STEPS, REPO_URL } from "./content";

export const AGENT_PROMPT_ID = "start-with-your-agent";

// The way in for agents: a prompt to paste into one, folded until someone
// wants it. Cauce has no hosted MCP server, so the prompt sets up the local
// stack first, and the text says so.
export function AgentPrompt({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <section id={AGENT_PROMPT_ID} aria-label="Start with your agent" className="glass scroll-mt-24 rounded-2xl">
      <h2 className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${AGENT_PROMPT_ID}-body`}
          onClick={onToggle}
          className="flex w-full cursor-pointer items-center justify-between gap-4 rounded-2xl p-4 text-left transition-colors duration-300 ease-settle hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent wide:p-6"
        >
          <span>
            <span className="heading-5 block">Tell your agent to start here</span>
            <span className="body-3 mt-1 block text-ink-mid">A prompt to paste into Claude Code or another coding agent.</span>
          </span>
          <span
            className={cn(
              "grid size-10 flex-none place-items-center rounded-full bg-accent-wash text-accent-ink transition-transform duration-500 ease-settle",
              open && "rotate-180",
            )}
          >
            <ExpandIcon size={18} />
          </span>
        </button>
      </h2>

      <div
        id={`${AGENT_PROMPT_ID}-body`}
        hidden={!open}
        className={cn("gap-8 p-4 pt-2 wide:p-6 wide:pt-2 lg:grid-cols-2 lg:gap-16", open && "grid animate-unfold")}
      >
        <div>
          <p className="body-3 m-0 text-ink-mid">
            It sets Cauce up on your computer and makes a first purchase with test funds.
          </p>
          <ul className="body-3 mt-6 mb-0 grid list-none gap-2 p-0">
            {AGENT_STEPS.map((s) => (
              <li key={s} className="flex items-center gap-2">
                <span className="flex-none text-accent">
                  <CheckIcon size={16} />
                </span>
                {s}
              </li>
            ))}
          </ul>
          <p className="body-6 mt-6 mb-0 text-ink-mid">
            You need a Base Sepolia key with test USDC and the tools in the{" "}
            <a
              href={`${REPO_URL}#prerequisites`}
              target="_blank"
              rel="noopener"
              className="rounded-sm text-accent-ink underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent"
            >
              setup guide
            </a>
            .
          </p>
        </div>

        <div className="min-w-0">
          <div className="flex items-center justify-between gap-3">
            <h3 className="title-3 m-0">Prompt for your agent</h3>
            <CopyButton value={AGENT_PROMPT} label="Copy prompt" showLabel />
          </div>
          <p className="body-6 mt-4 mb-0 rounded-lg bg-ground/70 p-4 break-words whitespace-pre-line">{AGENT_PROMPT}</p>
        </div>
      </div>
    </section>
  );
}
