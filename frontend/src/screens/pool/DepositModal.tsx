import { useState, type FormEvent } from "react";
import {
  formatAda,
  formatShares,
  parseAda,
  PoolBusyError,
  sharesForDeposit,
  withContentionRetry,
  type PoolAdapter,
  type PoolState,
  type Submitted,
} from "../../pool";
import { AmountInput, Button, DisplayableError, FormField, Modal, Notice } from "../../ui";
import type { Cip30Api } from "../../wallet/cip30";

const GENERIC = "That didn't go through. Try again in a moment.";

// Enter an amount in ADA, see the shares it buys, deposit. A deposit can be
// undone by redeeming, so it doesn't ask for confirmation (DESIGN.md).
export function DepositModal({
  open,
  onOpenChange,
  adapter,
  wallet,
  pool,
  network,
  refresh,
  onSubmitted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  adapter: PoolAdapter;
  wallet: Cip30Api;
  pool: PoolState;
  network: string;
  refresh: () => Promise<unknown>;
  onSubmitted: (tx: Submitted, lovelace: bigint) => void;
}) {
  const [text, setText] = useState("");
  const [fieldError, setFieldError] = useState<string>();
  const [failure, setFailure] = useState<{ message: string; busy: boolean }>();
  const [building, setBuilding] = useState(false);

  const parsed = parseAda(text);
  const estimate = parsed.ok ? sharesForDeposit(pool, parsed.value) : 0n;

  const change = (next: boolean) => {
    if (building) return;
    if (!next) {
      setText("");
      setFieldError(undefined);
      setFailure(undefined);
    }
    onOpenChange(next);
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!parsed.ok) return setFieldError(parsed.error);
    if (estimate <= 0n) return setFieldError("Deposit more: this amount buys less than one share");
    setFieldError(undefined);
    setFailure(undefined);
    setBuilding(true);
    try {
      const tx = await withContentionRetry(() => adapter.deposit(parsed.value, wallet), refresh);
      setBuilding(false);
      onSubmitted(tx, parsed.value);
      setText("");
      onOpenChange(false);
    } catch (err) {
      setBuilding(false);
      setFailure({
        busy: err instanceof PoolBusyError,
        message: err instanceof DisplayableError && err.message ? err.message : GENERIC,
      });
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={change}
      title="Deposit to the pool"
      description={`You get shares worth what you deposit, in ADA on ${network}. Redeem them any time the pool has the ADA on Cardano.`}
      footer={
        <>
          <Button type="button" variant="outline" disabled={building} onClick={() => change(false)}>
            Cancel
          </Button>
          <Button type="submit" form="deposit-form" loading={building} loadingText="Building">
            Deposit
          </Button>
        </>
      }
    >
      <form id="deposit-form" noValidate onSubmit={submit} className="grid gap-4">
        <FormField
          label="Amount"
          htmlFor="deposit-amount"
          error={fieldError}
          hint={parsed.ok && estimate > 0n ? `You get about ${formatShares(estimate, estimate < 10_000n ? 6 : 2)}.` : "Your wallet asks you to sign."}
        >
          <AmountInput
            id="deposit-amount"
            unit="ADA"
            placeholder="250"
            autoComplete="off"
            value={text}
            disabled={building}
            onChange={(e) => {
              setText(e.target.value);
              if (fieldError) setFieldError(undefined);
            }}
          />
        </FormField>
        {failure && (
          <Notice
            tone="error"
            title={failure.busy ? "The pool is busy" : "Deposit failed"}
            action={
              failure.busy ? (
                <Button type="button" variant="link" onClick={() => submit()}>
                  Retry
                </Button>
              ) : undefined
            }
          >
            {failure.busy
              ? "Another transaction used the pool first, and again on the automatic retry. Nothing left your wallet."
              : failure.message}
          </Notice>
        )}
        <dl className="m-0 grid grid-cols-2 gap-3 text-small">
          <div>
            <dt className="text-ink-mid">Pool value</dt>
            <dd className="m-0 mt-0.5 font-semibold tabular-nums">{formatAda(pool.cardanoLovelace + pool.outsideLovelace)}</dd>
          </div>
          <div>
            <dt className="text-ink-mid">Shares in circulation</dt>
            <dd className="m-0 mt-0.5 font-semibold tabular-nums">{formatShares(pool.shares, 0)}</dd>
          </div>
        </dl>
      </form>
    </Modal>
  );
}
