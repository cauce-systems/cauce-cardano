# CLAUDE.md

@AGENTS.md

## How we work

- Work comes from GitHub issues: milestones M0–M5, labels for track and
  priority. To take one, use the `work-an-issue` skill.
- Before changing anything in `on-chain/`, use the `spec-first` skill.
- Every PR gets a code review from an agent that didn't write it, and a
  decisions review from its owner, who then merges it. No cross reviews.
  Details are in `work-an-issue`.
- Before declaring the final commit, use the `pre-freeze` skill.
- Cardano specifics come from the `cardano-dev-skills` plugin, which is enabled in
  `.claude/settings.json`.
- Stack choices beyond the scaffold are in `docs/tech-decisions.md`.
