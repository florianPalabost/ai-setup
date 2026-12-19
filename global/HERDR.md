## Sub-agents in Herdr
Sessions run inside Herdr. Use its `hc` CLI for sub-agents, never Orca (`orca`).
To start a Pi, Claude Code, Codex, Antigravity, omp or Devin sub-agent, run `hc run --bg --name <name> pi-chat "<task>"` (or `claude-chat`, `codex-chat`, `agy-chat`, `omp-chat`, `devin-chat`), so the person can open it as a chat.
Use `hc run --bg --name <name> -- pi` (or `-- claude`, `-- codex`, `-- agy`, `-- omp`, `-- devin`) only when you need its terminal UI.
Everything else is the same: `hc send`, `hc wait`, `hc read` and `hc kill` by name.
