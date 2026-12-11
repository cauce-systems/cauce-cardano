---
name: spec-first
description: Use before changing anything in on-chain/ (a validator, minting policy, datum, redeemer or transaction shape), and when a PR's code and spec/ disagree.
---

# Spec first

`spec/` is the statement of intent that validator code is reviewed against.
Its conventions are in `spec/README.md`, and `spec/settlement.md` shows the shape.
This skill covers how we use it under time pressure.

## Steps

1. **Find the spec.** Settlement lives in `spec/settlement.md` and the pool and
   share token in `spec/pool.md`. A new validator gets a new file, listed in
   `spec/README.md`.
2. **Write the change before the code.** Update every affected section:
   actors, assets, parameters, datum, redeemers, transactions (inputs, outputs,
   mint, required signers, validity range) and invariants.
3. **Number the invariants and name a test after each one.** For example,
   `INV-3: a tab claim never pays more than the deposit` maps to the Aiken
   test `inv_3_claim_never_exceeds_deposit`. An invariant without a test is a
   wish.
4. **Call out what we chose not to protect.** The MVP trusts the relayer's
   report of the Base payment. Write that down as an assumption, not as a
   guarantee.
5. **Same PR.** The spec change ships with the code change. If you find code and
   spec disagreeing, say so in the PR. Don't silently pick one.

## Checks every validator spec answers

- Who must sign, and what stops anyone else from triggering each redeemer?
- Can one transaction satisfy two script inputs with one output (double
  satisfaction)?
- What happens at, before and after each deadline?
- Can the datum or value grow without bound, or be left below min-UTxO?
- How does rounding go, and in whose favor?
