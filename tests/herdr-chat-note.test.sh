#!/usr/bin/env bash
# herdr-chat's installer appends its sub-agents note to CLAUDE.md; install takes it
# out again, because global/HERDR.md carries it. See tests/helpers.sh for the isolation.
# shellcheck disable=SC2119  # install takes install.sh's options, and these tests pass none

# shellcheck source=tests/helpers.sh
source "$(dirname "${BASH_SOURCE[0]}")/helpers.sh"

test_herdr_chats_block_is_taken_out_of_claude_md() {
  # Arrange
  new_repo_copy
  mkdir -p "$SANDBOX_HOME/.claude"
  printf '@AGENTS.md\n\n@RTK.md\n\n<!-- herdr-chat:subagents begin -->\n## Sub-agents in Herdr\nbody\n<!-- herdr-chat:subagents end -->\n' >"$SANDBOX_HOME/.claude/CLAUDE.md"

  # Act
  install_function strip_herdr_chat_block

  # Assert
  assert_eq "$(printf '@AGENTS.md\n\n@RTK.md')" "$(cat "$SANDBOX_HOME/.claude/CLAUDE.md")" "CLAUDE.md"
}

test_case "herdr-chat's block is taken out of CLAUDE.md" test_herdr_chats_block_is_taken_out_of_claude_md
finish
