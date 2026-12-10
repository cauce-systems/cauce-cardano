---
name: work-an-issue
description: Use when picking up a GitHub issue in this repo to implement it ("take #12", "work on the pool issue"), or when opening the PR that closes one. Covers scope, branch, test-first, review and the PR.
---

# Work an issue

An issue's **Done when** list is its scope. Build exactly that, prove each item
with a test or a command, and close it with one PR.

## Steps

1. **Read it.** `gh issue view <n>`. If a Done-when item is unclear, ask in the
   issue before coding. If you find extra work, open a new issue instead of
   stretching this one.
2. **Claim it.** `gh issue edit <n> --add-assignee @me`.
3. **Branch.** `git switch -c <n>-<short-slug>` from an up-to-date `main`. If you
   are already mid-way on another issue, use a worktree:
   `git worktree add ../cauce-<n> -b <n>-<short-slug>`.
4. **Spec first if it touches `on-chain/`.** Run the `spec-first` skill before
   writing validator code.
5. **Test first.** One failing test per Done-when item: Aiken `test` blocks in
   `on-chain/`, vitest elsewhere. Watch it fail, then implement until it passes.
6. **Run the whole thing.** `just build && just test` from the root must pass.
7. **Cardano specifics come from the `cardano-dev-skills` plugin**
   (`write-validator`, `build-transaction`, `debug-transaction`,
   `setup-devnet`), not from memory: the tooling changes fast.
8. **Code review by a fresh agent.** Whoever wrote the code doesn't review
   it. Launch a subagent with the Agent tool, `subagent_type:
   "general-purpose"`. Never use `"fork"`, because a fork inherits the author's
   context. Give it the issue number, the spec files involved and the branch,
   and ask it to run `/code-review` on `git diff main...HEAD`. For
   validators, it also runs `review-contract`. Fix each finding, or say in
   the PR why it stays.
9. **Open the PR.**
   - Title: the issue title.
   - Body: what changed, how you tested it (the exact commands), the review
     findings and what happened to each, and `Closes #<n>`.
   - A **Decisions to approve** section: at most five, in plain language for
     someone who doesn't know Cardano. For each one, say what we chose, what
     we gave up, and who loses money or time if it's wrong. Leave out what a
     reviewer can check in the code.
   - Tick the Done-when boxes the PR satisfies.
10. **Decisions review, then self-merge.** The human who owns the issue reads
    the Decisions section and approves it or asks for changes. A change goes
    back to step 5. Once it's approved and CI is green, the owner merges:
    `gh pr merge <n> --merge --delete-branch`. Nobody waits for a cross
    review.

## Rules

- One issue, one PR. Unrelated fixes go in their own PR.
- Stacked PRs: before merging the parent with `--delete-branch`, retarget the
  child to `main` (`gh pr edit <child> --base main`). Deleting the base branch
  closes the child PR, and a closed PR can't be retargeted.
- Keep script names and parameter shapes in `blueprint/plutus.json` stable;
  other tracks bind to them.
- Secrets live in gitignored `.env` files only. `.env.example` lists the keys
  with empty values.
