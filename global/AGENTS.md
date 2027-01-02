# Global agent instructions

## Communication

- Don't say I'm right without checking if I'm really right, don't suck up to me.

## Skills

- When a task matches an installed skill I haven't invoked, name it in one line and offer it before doing the work by hand. Typical matches: next-session brief → `/handoff`; several tickets or stacked PRs → `/implement-spec`; filing issues → `/to-tickets`, `/triage`; wrong or empty data → `/diagnosing-bugs`; PR body → `/pr`.

## Code

- Use proper const for error codes.
- Read env keys from `.env.example`, and pass a value to a command as an environment variable (`KEY=value command`); `.env` files are mine to open. Search folders with `git grep` or `rg`, which skip them, rather than `grep -r`.

### Laravel

- Define & use an action for each controller.
- Use a backed enum for any column or parameter with a fixed set of values (type, status): cast it on the model, validate it with the enum rule, and compare against its cases instead of string literals.

### React

- For TSX React pages (even with Inertia), always split huge files into small components.

## Testing

- Follow the AAA pattern (Arrange, Act, Assert) for tests.

## Git

- Each commit is focused on a single responsibility (atomic) and follows the conventional commits format (`type: description`).
- Don't mention co-authored-by Claude (or any other AI reference) in commits or PR descriptions.
- During `/implement`, before `matt-code-review`, prove the change in the real app (the repo's `run-app` skill when it has one): one live call per new external dependency, and Orca before/after screenshots for a UI change. Tests against faked responses are not that proof.
- After `/implement` finishes (commits plus the `matt-code-review` fixes), push the branch and open a PR with `gh pr create`, its body written with `/pr`. For a child ticket, the PR's base is the parent feature branch, not `main`.
  - Fix every known issue before opening the PR; its body lists only what needs my decision.
  - Fill `/pr`'s Evidence with that proof, plus the new tests red on the old code and green on the new.
  - Done means the independent review below is settled and `gh pr checks --watch` is green; fix any red check before reporting. A review check that passed without reviewing (rate-limited, skipped) counts as not run: say so.
- Before calling any PR ready, get an independent review: a fresh agent that wrote none of its code runs `/matt-code-review` on it against its base and posts the report as a PR comment. Fix or answer each finding. CodeRabbit's review comes on top of this one.
