import { DisplayableError } from "../ui/ConfirmModal";

// Errors a PoolAdapter throws. All are DisplayableErrors: their message is
// written for the person and shown as is (DESIGN.md › ConfirmModal).

// The pool UTxO was spent by someone else between reading it and submitting.
// Retry once with fresh state (withContentionRetry), then show a Notice.
export class PoolBusyError extends DisplayableError {
  constructor(message = "The pool is busy with another transaction. Try again in a moment.") {
    super(message);
    this.name = "PoolBusyError";
  }
}

// The validator would reject the transaction. The message says why and how to
// fix it ("This deposit is too small to mint a share.").
export class PoolRuleError extends DisplayableError {
  constructor(message: string) {
    super(message);
    this.name = "PoolRuleError";
  }
}

// The wallet refused: the person declined to sign, or it failed.
export class WalletError extends DisplayableError {
  constructor(message = "The wallet didn't sign the transaction.") {
    super(message);
    this.name = "WalletError";
  }
}
