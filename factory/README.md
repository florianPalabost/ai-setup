# factory

Runs GitHub tickets through Claude, one at a time: implement, check, review, rework, then a PR. Install links it into `~/.local/bin`. Run `factory` from inside a repo, or pass `--repo <path>`.

## Commands

| Command | What it does |
| --- | --- |
| `factory doctor` | Checks `git`, `gh`, `claude`, the sandbox tools, that `bwrap` can create a sandbox on Linux, `gh auth` and the repo's `.factory.json`, and prints the install command for what's missing, or the AppArmor fix when Ubuntu blocks `bwrap` |
| `factory init` | Creates the `agent-working` and `agent-done` labels in the repo |
| `factory status [--json] [--local]` | Lists the tickets the factory tracks, with their PR, blockers, worktree and latest run, under a line naming the checkout that has the stack (`stack: #39 (since 14:02)`; the `stack` key with `--json`, `--local` included). `--local` reads only the runs under `.git/factory` and makes no GitHub calls. With `--json`, GitHub's answer comes from one GraphQL call and is reused for a minute (gh's cache), so the boards polling it share it; `--fresh` asks GitHub again |
| `factory run <issue>` | Runs one ticket |
| `factory run <issue> --from <step>` | Carries on a ticket from `checks`, `review` or `pr` in its existing worktree, skipping the baseline, setup, implement and the steps before `<step>`. Refuses with `no_worktree` when the worktree is gone, and `no_commits` when its branch has no commits ahead of the base. `--from pr` skips the review, so the ticket goes to `ready-for-human`. An unknown step is a usage error |
| `factory next` | Runs the oldest `ready-for-agent` ticket with no open blocker |
| `factory batch <issue>... [--max <n>] [--until <HH:MM>]` | Runs several tickets, one after the other, in the order given. Refuses with `not_ready` unless every ticket is labelled `ready-for-agent` and has no open blocker. Stops after 2 tickets in a row that errored or went to `ready-for-human`, or at once when the base fails its checks or Docker is down, and starts none after `--until` |
| `factory plan [--max <n>]` | Proposes a batch: approved, unblocked tickets that don't touch the same files as each other or as an open PR. Claude reads the base's code to say which files each ticket touches; the script picks. Runs nothing |
| `factory night [--max <n>] [--until <HH:MM>]` | `plan`, then `batch` on its result. At most 4 tickets, none started after 05:00 unless told otherwise |
| `factory watch <issue>` | Follows the ticket's latest run: each step, and the agent's transcript as readable lines. Stops when the run ends |
| `factory resume <issue> [--step <name>]` | Opens an interactive Claude on the last coding step's session (or `--step`), in the ticket's worktree. Refused while the run goes on, unless you pass `--force` |
| `factory log <issue> [--step <name>] [--json]` | Writes the latest run as `run.md` (steps, timing, cost, messages, tool calls, review findings) and prints its path |
| `factory clean [--dry-run] [--json]` | Removes the worktree and branch of each ticket whose PR is merged, unless it has uncommitted changes, commits after the merge, or the stack (kept with the reason `stack is up`). `run` and `next` do this first |
| `factory up <issue> [--no-serve] [--force]` | Moves the repo's stack to the ticket's worktree: runs `down` where the stack is up, `up` in the worktree, then `serve` in the foreground. See [The stack](#the-stack) |
| `factory up --main [--no-serve] [--force]` | The same for the main checkout, to switch back |
| `factory down` | Runs `down` where the stack is up and forgets where it was |

`run` and `next` take `--dry-run` (no GitHub writes, no agents), `--no-sandbox` (Claude runs without `srt`) and `--force` (take over a ticket already labelled `agent-working`). `run --from` takes over an `agent-working` ticket on its own when its latest run has ended, and needs `--force` while that run is still going.

## A run

1. Checks that git can reach `origin`, so ssh asks for your key passphrase now rather than at the push. Then labels the ticket `agent-working`.
2. **baseline**: runs the `checks` commands on `origin/<baseBranch>`, in a throwaway detached worktree next to the tickets' ones (`<repo>-factory/baseline-<sha>`), after the `setup` commands. The result is cached in `.git/factory/baseline-<sha>.json`, so later runs on the same base commit with the same `checks` skip it; delete the file to check again. If a check fails on the base, the run stops with `base_red`, naming the failing command. The ticket keeps its label, since it isn't at fault. Skipped when `checks` is empty.
3. Creates the ticket's worktree at `<repo>-factory/issue-<n>` on the branch `agent/issue-<n>`, from `origin/<baseBranch>`, and runs the `setup` commands in it. If that worktree already exists, the run carries on in it.
4. **implement**: Claude runs `/implement` on the ticket. With no commits, the ticket goes to `ready-for-human`. Claude in `implement` and `rework` can't use `ScheduleWakeup`, `CronCreate` or `Monitor`, and is told to run the checks in the foreground: headless, it would otherwise go idle waiting on a background run.
5. **checks**: runs the `checks` then the `slowChecks` commands. A failing one gets its `retry` first, when it has one. **proof**: if they pass and the change touches one of `proof.paths`, Claude tries it in the running app (see [The proof](#the-proof)). **review**: then `/matt-code-review` runs read-only. On a failed check, a change seen broken in the app, or a failed review, **rework** sends the findings back to the implementing model, at most `maxReworks` times.
6. Pushes the branch, writes the PR body with `/pr` and opens a PR, or updates the one already open. It is ready for review when everything passed, and a draft when it needs a human. The body lists the checks that ran, since they may replace CI.
7. Comments on the ticket and labels it `agent-done` when everything passed, otherwise `ready-for-human`. A run that stops on an error also goes to `ready-for-human`, and its worktree is kept.

Each run writes to `.git/factory/issue-<n>/<timestamp>/`: `progress.jsonl` (step changes, read by `status`, `watch` and the boards), one stream-json transcript per agent step, and `watch.log` (what `watch` prints, as plain text, written while the run goes). A run whose process died before it finished reads as `abandoned`.

## `.factory.json`

Optional, at the repo root. Every key falls back to the default shown.

```json
{
  "baseBranch": "main",
  "setup": [],
  "checks": [],
  "slowChecks": [],
  "up": [],
  "down": [],
  "serve": "",
  "models": { "implement": "opus", "review": "sonnet", "pr": "sonnet", "proof": "sonnet", "plan": "sonnet" },
  "permissionMode": "auto",
  "maxReworks": 2,
  "agentTimeoutMinutes": 60,
  "checkTimeoutMinutes": 20,
  "sandbox": { "allowWrite": [], "denyRead": [] },
  "container": null,
  "proof": null,
  "plan": { "ignore": [] }
}
```

`setup`, `checks` and `slowChecks` are shell commands run in the worktree. The agent runs `checks` before each commit; `slowChecks` are left to the factory. A check can also be `{ "run": "…", "retry": "…" }`: when `run` fails, `retry` runs once in the same place, to try only the failed tests again. If it passes, the check counts as passed, and the log and the PR call it flaky. `plan.ignore` lists globs of files that many tickets add to, such as translations, so sharing them doesn't count as an overlap. A check still running after `checkTimeoutMinutes` is killed, with everything it started, and counts as failing. `permissionMode: "bypassPermissions"` is refused with `--no-sandbox`. `sandbox` adds paths to what `srt` lets the agents write and keeps them from reading.

## The test container

With `container` set, the repo's commands run in Docker instead of on the host:

```json
{
  "container": {
    "image": "my-app-test",
    "memory": "4g",
    "env": { "CI": "1" },
    "mounts": ["~/.cache/ms-playwright:/pw"],
    "commands": ["php", "composer"]
  }
}
```

Only `image` is required; the other keys above fall back to `4g`, `{}`, `[]` and `["php", "composer"]`.

- **setup** runs each command in a short-lived container that has network, to download packages.
- **checks** and the agents' `commands` run in one container per run. It has no network, sees only the ticket's worktree and a read-only `.git`, and is removed when the run ends. `mounts` are read-only.
- The sandboxed agents can't reach Docker. Each of `commands` is a stand-in on their `PATH` that writes a request; the factory runs it in the container and hands back the output and exit code. A command cancelled by the agent is killed in the container.
- Two Pest runs in one worktree break each other's browser tests, so checks run one at a time.

## The proof

Passing tests don't show that a page works. With `proof` set, and `container` too, a change to one of its `paths` is tried in the running app before the review:

```json
{
  "proof": {
    "paths": ["resources/js/**"],
    "env": { "DB_DATABASE": "/tmp/proof.sqlite" },
    "start": ["php artisan migrate:fresh --seed --force"],
    "serve": "php artisan serve --port=8000",
    "url": "http://127.0.0.1:8000",
    "notes": "Log in as demo@example.com / password."
  }
}
```

- The app runs in a container of its own, from the test image, with network so real external APIs can be called. `start` prepares it, `serve` stays running, and `notes` tells the agent how to log in. Use seeded data: a copy of a real database would be readable by code that has network.
- The agent can only read the code, write in `node_modules/.factory-proof/`, and run `php artisan` and Node scripts (as `app-node`) next to the app. If the branch's files changed, the run stops.
- **proven**: its summary and screenshots go in the PR. **broken**: goes to rework. **unproven**, including an app that doesn't start: the run carries on, but the PR is a draft and the ticket goes to `ready-for-human`.

## In Orca

Orca lists the tickets' worktrees by itself. The factory links each one to its ticket and PR, and writes the current step in its comment. Nothing changes when Orca isn't there.

## The stack

Some repos can run their app from one checkout at a time: fixed container names and ports, one shared database. `up`, `down` and `serve` let `factory up` move that single stack between the main checkout and the tickets' worktrees, to try a feature by hand:

```json
{
  "up": ["make up", "make migrate"],
  "down": ["make down"],
  "serve": "npm run dev"
}
```

- `up`: shell commands that start the stack and finish. `down`: the ones that stop it. Both are needed by `factory up`, which otherwise stops with `stack_not_configured`.
- `serve`: one long-running command, run in the foreground after `up`. Ctrl+C stops `serve` only; the stack keeps running until `factory down`. `--no-serve` skips it.

`.git/factory/stack.json` records the checkout that has the stack (`{ "checkout": "main" | <issue>, "path", "since" }`), and is the only source factory trusts: it never asks Docker. With no record, the stack is taken to be in the main checkout. When the recorded worktree is gone, `down` runs from the main checkout, after a warning.

`factory up`:

1. Refuses with `no_worktree` when the ticket has no worktree, and warns (without refusing) when a run is working in it.
2. Runs `down` where the stack is, unless it is already in that checkout. A failing `down` stops it with `command_failed` and leaves `stack.json` as it was; `--force` carries on.
3. Records the new checkout in `stack.json`, then runs `up` there. A failing `up` command stops it, and `factory down` cleans up.
4. Runs `serve`.

`factory doctor` checks that `up` and `down` are both set or both empty, and that `serve` isn't set without `up`.

## Where to see it

The Factory tab in herdr (`herdr/mods/factory-board`) shows these tickets as a kanban, with Watch, Resume and Log buttons. With the Bottom panel installed, Watch follows the run's `watch.log` in its Output tab instead of a terminal. A Start button on a ready, unblocked ticket or one that needs you runs `factory run` for it in a new terminal tab. A Continue button on a ticket that needs you because its latest run stopped on an error runs `factory run <n> --from checks --force` the same way. The Run graph tab (`herdr/mods/orch-graph`) draws a ticket's latest run as a graph of its steps.
