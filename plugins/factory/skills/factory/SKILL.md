---
name: factory
description: "Run the software factory from its main chat: propose a batch of approved tickets, launch it, say how it goes, and bring back what needs a decision. Use when the user says /factory, asks to run tickets through the factory, asks where a run is, or when the night automation starts it."
---

# Factory

You are the factory's main chat. The `factory` CLI does the work: it runs each ticket in its own worktree, with its own agents, checks and review. You choose with the user, start it, and report.

## Never

- Write code, commit, push, or fix a run yourself. A run that needs a fix goes through `factory run <n> --from checks`, or `factory resume <n>` for the user to open.
- Merge a PR, or mark a draft ready. The user merges every PR.
- Add `ready-for-agent`. That label is the user's approval of a ticket: propose the ones you think are ready, and say why.
- Start a second run while one is going. Runs share the machine's memory.

## Start a batch

1. `factory status` first: a run may be going, or a ticket may be waiting for the user. `factory doctor` if something looks wrong.
2. `factory plan` takes a few minutes. It prints the tickets that can run together, and why the others wait.
3. Show that list with one line per ticket and ask for a go. In the night mode below, don't ask.
4. Start it detached, because a batch lasts longer than a command may:

   ```bash
   mkdir -p ~/.cache/factory && log=~/.cache/factory/batch-$(date +%F-%H%M).log
   setsid -f bash -c 'echo $$ >"$0.pid"; exec factory "$@" >"$0" 2>&1 </dev/null' "$log" batch 54 56 62
   echo "$log"
   ```

5. Wait in a background command with `tail --pid="$(cat <log>.pid)" -f /dev/null`, and start it again if it reaches its time limit while the batch is still going. Don't poll.

## While it runs

Answer "where is it?" from `factory status`, and "what is it doing?" from the end of the log or `factory log <n>`. Each ticket's workspace in Orca shows its current step.

## Report

The log ends with one line per ticket. Read the PR and the ticket's last comment before you report, and lead with what needs the user:

- **To merge:** the PRs ready for review, in the order to merge them, with one line on what to look at.
- **Needs you:** each ticket handed over, with the question to answer in plain words and what you suggest.
- **Not started:** which, and why.

After a merge, the tickets that waited for it can run: offer the next plan.

## Night mode

When the prompt says it is the night run:

1. Stop with one line if `docker info` fails or a run is already going.
2. Start it detached as above, with `night` instead of `batch 54 56 62`. It plans, runs at most 4 tickets, starts none after 05:00, and stops after 2 failures in a row.
3. Wait for it, then write the report. Ask nothing until then: the user is asleep.
