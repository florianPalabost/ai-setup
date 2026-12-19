# Sub-agent instructions are loaded by a session hook, not written into CLAUDE.md

The same `~/.claude/CLAUDE.md` is read by Claude Code in Orca, in Herdr and on its own, and each app starts sub-agents differently (`orca agent launch …`, `hc run …`, the built-in Agent tool). Static text in `CLAUDE.md` tells every session the rules of one app, and herdr-chat's installer appended its Herdr block there on every run.

`global/ORCA.md` and `global/HERDR.md` hold the text. A `SessionStart` hook, `global/hooks/agent-context.sh`, prints the one that matches the environment (`CLAUDE_CODE_ENTRYPOINT=orca` or `ORCA_AGENT_SESSION_ID`; `HERDR_ENV=1`) and nothing otherwise. Claude Code adds a hook's stdout to the session's context. After herdr-chat's installer runs, install strips its block from `CLAUDE.md`.

## Considered Options

- **`@imports` in `CLAUDE.md`.** Rejected because they're static: both files would load everywhere.
- **Herdr's `--no-subagents` flag.** Rejected because it also skips the `claude-chat` templates `hc run` needs, not only the note.
- **Leave herdr-chat's block in `CLAUDE.md`.** Rejected because Orca sessions would then be told to use `hc`.

## Consequences

- If both Orca and Herdr variables are set, Orca wins.
- The hook never fails a session: it exits 0 and reads only local files.
- herdr-chat's block is removed after each run of its installer, so its text and ours can't both reach a session. A future change to its markers would leave the block in place until the strip is updated.
- Herdr's own skills are not env-gated; they stay loaded everywhere and trigger only on Herdr wording.
