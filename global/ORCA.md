## Sub-agents in Orca
Sessions run inside Orca. Use its `orca` CLI (`$ORCA_CLI_COMMAND`) for sub-agents, never Herdr (`hc`). For the full guide, run `orca skills get orca-cli` once per session.
- To start a Claude Code sub-agent the person can open as a chat, use the current workspace: `orca agent launch --agent claude --worktree active --model <sonnet|opus|haiku> --prompt '<task>' --json`. To give it a separate checkout instead, use `orca worktree create --name <name> --parent-worktree active --agent claude --prompt '<task>' --json`.
- Pick the cheapest model that fits: Sonnet or Haiku for mechanical work, Opus only for hard reasoning.
- Follow it up with `orca agent read <id>`, `orca agent send <id> '<text>'` and `orca agent wait <requestId>`. List agents with `orca agent list --json`.
- To check a UI, use Orca's built-in browser (see the orca-cli guide) rather than starting a separate one.
- If Orca isn't available, fall back to the built-in Agent tool with a `model` override.
