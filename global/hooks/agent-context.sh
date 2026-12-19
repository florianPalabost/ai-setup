#!/usr/bin/env bash
# SessionStart hook: prints the instructions of the app Claude runs in, which
# Claude Code adds to the session's context. Prints nothing anywhere else.
# Never fails a session: no network, and always exit 0.

context_dir="$(cd "$(dirname "$0")/.." 2>/dev/null && pwd)" || exit 0

if [[ "${CLAUDE_CODE_ENTRYPOINT:-}" == "orca" || -n "${ORCA_AGENT_SESSION_ID:-}" ]]; then
  cat "$context_dir/ORCA.md" 2>/dev/null
elif [[ "${HERDR_ENV:-}" == "1" ]]; then
  cat "$context_dir/HERDR.md" 2>/dev/null
fi
exit 0
