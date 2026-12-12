# DESIGN.md: how the dashboard looks and behaves

Rules for the Cauce dashboard, written so a person or an agent can follow them
without asking. The components live in `src/ui`; the tokens in
`src/ui/tokens.css`. Every component is on screen at `#/design`.

If a screen needs something these rules don't cover, add the rule here and the
component in `src/ui`. Don't solve it inside the screen.

## Foundations

- **One accent.** Green (`accent`) marks what matters: the primary action, the
  highlighted bar, the active tab. Everything else is ink and grey.
- **Type.** Geist for everything, one family. Titles and headline numbers are
  semibold. No italics.
- **Icons** come from Phosphor, through `src/ui/icons.tsx`.
- **Numbers** use tabular figures (`tabular-nums`) and say their unit:
  `48,210 ADA`, not `48210`.
- **Surfaces.** A slow green current (`FlowBackground`, in `AppShell`) runs
  behind every screen. Boxes on the page are liquid glass (the `glass` utility:
  `Card`, `Metric`, `DataTable`). What opens on top of them (dialogs, toasts,
  inputs) stays solid, so it reads at once.
- With reduced motion the current stands still; with reduced transparency the
  glass turns solid.
- **Dark theme** follows the system, or `data-theme="dark"` on `<html>`. A new
  token goes in all three blocks of `tokens.css`.
- **Controls are 44px tall** (36px for `size="sm"`), inputs use 16px text so
  phones don't zoom.
- **Phone first.** `narrow:` and `wide:` (768px) are the only breakpoints.

## Menu

- It floats at the top of every screen, at every width, and stays there on
  scroll. Never a sidebar.
- On a phone the links open in a full height panel. Escape, a link or the
  toggle closes it.
- Changing screen starts at the top of the new one.

## Overview page

The front page (`src/screens/overview`) follows the `landing-page-design` skill
(github.com/elayadesign/ai-design-skills).

- Text uses a named style from `tokens.css` (`heading-1`, `title-3`, `body-3`),
  never a loose size and weight.
- One primary action, "Explore the pool", and a secondary one, "Start with your
  agent", that goes to the prompt. The same pair at the top and the bottom.
- The heading is moving metal (`text-metal`), used here only. With reduced
  motion it stands still.
- The words live in `content.ts`. Every number there comes from the specs or
  the pitch; nothing is invented or forecast.

## Messages

Four layers. Pick by answering in order; the first yes is the layer.

| Question | Layer | Example |
|---|---|---|
| Must something be decided before going on? | `ConfirmModal` | "Redeem 120 shares?" · Redeem |
| Is a value wrong or missing? | Field error (`FormField error`) | "Enter at least 10 ADA" |
| Did something fail that needs fixing, or is there something to read calmly? | `Notice` | "Deposit failed" · Retry |
| Is it a small, low-impact event? | `Toast` | "Address copied" |

### ConfirmModal

- Any action that can't be undone asks first: redeem, withdraw, close a tab.
  Red on a button doesn't replace the question.
- What can be undone doesn't ask.
- `title` is the question with the thing affected ("Redeem 120 shares?"), never
  "Are you sure?". `confirmLabel` repeats the verb ("Redeem"), never "OK".
- `description` says what happens and whether it can be undone.
- `onConfirm` returns the transaction's promise. While it runs the button spins
  and nothing else can be touched. If it fails, the error stays inside the
  dialog. Only a `DisplayableError`'s message is shown as is.
- Focus starts on Cancel.

### Field error

- Under its field, when submitting. Never in a toast.
- Says how to fix it: "Enter at least 10 ADA", not "Invalid value".

### Notice

- In the page flow, at its section's width. Stays until resolved or dismissed.
- An error has no X: it goes away when it's resolved.
- Tones: `error`, `warning`, `info`, `success`. The icon repeats the tone.
- `title` says what happened in one line; `children` say what's next; `action`
  is a `Button variant="link"` with a verb ("Retry").

### Toast

- Every action that succeeds says so: short, past tense, naming what changed
  ("Deposit submitted · 250 ADA").
- `success` and `info` leave after 5 seconds; `warning` and `error` stay until
  closed. One success at a time; warnings and errors stack, up to three.
- `error` is for what failed where nobody was looking. An error inside a modal
  goes in the modal.
- Never a question. At most one action, one tap, with a verb.

## Chain transactions

- A transaction has three visible states: **building** (button spinner),
  **submitted** (toast with the tx hash and a link to the explorer),
  **confirmed** (the numbers on screen update).
- A UTxO contention failure ("the pool is busy") retries once on its own with
  fresh pool state, then shows a `Notice` with Retry.
- Amounts are entered in ADA and converted to lovelace in code, never by the
  person. Shares are shown with 6 decimals, like ADA.
- While one of the person's transactions is pending, the actions that would
  spend the same UTxO are disabled, and a `Notice` (info, with a spinner)
  says what is waiting.
- Sample data says so: an info `Notice` at the top of the screen and a
  "Sample data" `Badge` on the card it affects.

## Wallet

- The wallet control sits in the page header (`actions`): "Connect wallet",
  or the short address and Disconnect.
- The picker lists every CIP-30 wallet found. With none, an `EmptyState`
  says which wallets work and that they must be on the dashboard's network.
- A wallet on the wrong network can't transact: its card shows a warning
  `Notice` naming the network to switch to.
- Disconnect forgets the wallet in the dashboard; revoking access is done in
  the wallet.

## Motion

- Things enter in 220ms on the system curve and leave in 150ms, faster,
  because what leaves shouldn't make anyone wait.
- Only opacity, scale and translate: nothing that moves layout.
- With reduced motion the state still changes, without the travel.

## Writing

- Sentence case everywhere, including buttons and titles.
- Buttons are verbs ("Deposit", "Redeem"), not "Submit".
- Say the unit and the network when it matters: "250 ADA on preprod".
