# Global agent instructions

## Communication

- Don't say I'm right without checking if I'm really right, don't suck up to me.

## Skills

- When a task matches an installed skill I haven't invoked, name it in one line and offer it before doing the work by hand. Typical matches: next-session brief → `/handoff`; several tickets or stacked PRs → `/implement-spec`; filing issues → `/to-tickets`, `/triage`; wrong or empty data → `/diagnosing-bugs`; PR body → `/pr`.

## Code

- Use proper const for error codes.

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
- After `/implement` finishes (commits plus the `matt-code-review` fixes), push the branch and open a PR with `gh pr create`, its body written with `/pr`. For a child ticket, the PR's base is the parent feature branch, not `main`.
  - Fix every known issue before opening the PR; its body lists only what needs my decision.
  - Fill `/pr`'s Evidence with a before/after run: the new tests red on the old code, green on the new. For a UI change, add before/after screenshots from the Orca browser.
  - Done means `gh pr checks --watch` is green; fix any red check before reporting.
