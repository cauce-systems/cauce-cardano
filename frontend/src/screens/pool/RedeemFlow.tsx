import { useState, type FormEvent } from "react";
import {
  formatAda,
  formatShares,
  maxRedeemable,
  payableLovelace,
  parseShares,
  payoutForRedeem,
  sharesInputValue,
  withContentionRetry,
  type PoolAdapter,
  type PoolState,
  type Submitted,
} from "../../pool";
import { AmountInput, Button, ConfirmModal, FormField, Modal } from "../../ui";
import type { Cip30Api } from "../../wallet/cip30";

// Pick how many shares, then a ConfirmModal: burning shares can't be undone.
export function RedeemFlow({
  open,
  onOpenChange,
  adapter,
  wallet,
  pool,
  held,
  network,
  refresh,
  onSubmitted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  adapter: PoolAdapter;
  wallet: Cip30Api;
  pool: PoolState;
  held: bigint;
  network: string;
  refresh: () => Promise<unknown>;
  onSubmitted: (tx: Submitted, shares: bigint) => void;
}) {
  const [text, setText] = useState("");
  const [fieldError, setFieldError] = useState<string>();
  const [confirming, setConfirming] = useState<bigint>();

  const max = maxRedeemable(pool, held);
  const parsed = parseShares(text);
  const estimate = parsed.ok ? payoutForRedeem(pool, parsed.value) : 0n;

  const close = () => {
    setText("");
    setFieldError(undefined);
    onOpenChange(false);
  };

  const review = (e: FormEvent) => {
    e.preventDefault();
    if (!parsed.ok) return setFieldError(parsed.error);
    if (parsed.value > held) return setFieldError(`You hold ${formatShares(held, 6)}. Enter at most that`);
    if (parsed.value >= pool.shares)
      return setFieldError(`The last share in the pool can't be redeemed. Enter at most ${formatShares(max, 6)}`);
    if (parsed.value > max)
      return setFieldError(
        `Only ${formatAda(payableLovelace(pool))} can be paid on Cardano now. Enter at most ${formatShares(max, 6)}`,
      );
    setFieldError(undefined);
    onOpenChange(false);
    setConfirming(parsed.value);
  };

  return (
    <>
      <Modal
        open={open}
        onOpenChange={(next) => (next ? onOpenChange(true) : close())}
        title="Redeem shares"
        description={`Shares are burned and you receive their value in ADA on ${network}.`}
        footer={
          <>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" form="redeem-form">
              Redeem
            </Button>
          </>
        }
      >
        <form id="redeem-form" noValidate onSubmit={review} className="grid gap-4">
          <FormField
            label="Shares"
            htmlFor="redeem-shares"
            error={fieldError}
            hint={parsed.ok ? `You receive about ${formatAda(estimate)}.` : `You hold ${formatShares(held)}.`}
            labelExtra={
              <Button
                type="button"
                variant="link"
                disabled={max <= 0n}
                onClick={() => {
                  setText(sharesInputValue(max));
                  setFieldError(undefined);
                }}
              >
                Max
              </Button>
            }
          >
            <AmountInput
              id="redeem-shares"
              unit="shares"
              placeholder="120"
              autoComplete="off"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (fieldError) setFieldError(undefined);
              }}
            />
          </FormField>
        </form>
      </Modal>

      <ConfirmModal
        open={confirming !== undefined}
        onOpenChange={(next) => {
          if (!next) setConfirming(undefined);
        }}
        title={`Redeem ${confirming !== undefined ? formatShares(confirming, 6) : ""}?`}
        description={
          confirming !== undefined &&
          `You receive about ${formatAda(payoutForRedeem(pool, confirming))} on ${network}. The shares are burned, so this can't be undone.`
        }
        confirmLabel="Redeem"
        onConfirm={async () => {
          const shares = confirming!;
          const tx = await withContentionRetry(() => adapter.redeem(shares, wallet), refresh);
          setText("");
          onSubmitted(tx, shares);
        }}
      />
    </>
  );
}
