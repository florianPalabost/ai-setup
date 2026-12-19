#!/usr/bin/env bash
# The sub-agent instructions Claude gets depend on the app it runs in: the
# SessionStart hook's output and how install links and merges it.
# See tests/helpers.sh for the isolation.
# shellcheck disable=SC2119  # install takes install.sh's options, and these tests pass none

# shellcheck source=tests/helpers.sh
source "$(dirname "${BASH_SOURCE[0]}")/helpers.sh"

# The hook as install links it, run with only the variables given.
run_hook() {
  OUT="$SANDBOX/out"
  in_sandbox env "$@" bash "$REPO/global/hooks/agent-context.sh" >"$OUT" 2>&1
  HOOK_STATUS=$?
}

test_orca_gets_the_orca_instructions() {
  # Arrange
  local env_var="CLAUDE_CODE_ENTRYPOINT=orca"

  # Act
  run_hook "$env_var"

  # Assert
  assert_eq 0 "$HOOK_STATUS" "exit status"
  assert_contains "$OUT" "## Sub-agents in Orca"
  assert_lacks "$OUT" "hc run"
}

test_an_orca_session_id_is_enough() {
  # Arrange
  local env_var="ORCA_AGENT_SESSION_ID=abc"

  # Act
  run_hook "$env_var"

  # Assert
  assert_contains "$OUT" "## Sub-agents in Orca"
}

test_herdr_gets_the_herdr_instructions() {
  # Arrange
  local env_var="HERDR_ENV=1"

  # Act
  run_hook "$env_var"

  # Assert
  assert_eq 0 "$HOOK_STATUS" "exit status"
  assert_contains "$OUT" "hc run --bg --name <name> pi-chat"
  assert_lacks "$OUT" "orca agent launch"
}

test_plain_claude_code_gets_nothing() {
  # Arrange
  local env_var="CLAUDE_CODE_ENTRYPOINT=cli"

  # Act
  run_hook "$env_var"

  # Assert
  assert_eq 0 "$HOOK_STATUS" "exit status"
  assert_eq "" "$(cat "$OUT")" "output"
}

test_a_missing_instructions_file_does_not_fail_the_session() {
  # Arrange
  local dir="$SANDBOX/claude"
  mkdir -p "$dir/hooks"
  cp "$REPO/global/hooks/agent-context.sh" "$dir/hooks/"

  # Act
  in_sandbox env HERDR_ENV=1 bash "$dir/hooks/agent-context.sh" >"$SANDBOX/out" 2>&1
  local status=$?

  # Assert
  assert_eq 0 "$status" "exit status"
  assert_eq "" "$(cat "$SANDBOX/out")" "output"
}

test_install_links_the_instructions_and_the_hook() {
  # Arrange
  new_repo_copy

  # Act
  install_function link_global

  # Assert
  local file
  for file in ORCA.md HERDR.md hooks/agent-context.sh; do
    assert_eq "$REPO_COPY/global/$file" "$(readlink "$SANDBOX_HOME/.claude/$file")" "link $file"
  done
}

test_the_linked_hook_finds_the_linked_instructions() {
  # Arrange
  new_repo_copy
  install_function link_global

  # Act
  in_sandbox env HERDR_ENV=1 bash "$SANDBOX_HOME/.claude/hooks/agent-context.sh" >"$SANDBOX/out" 2>&1

  # Assert
  assert_contains "$SANDBOX/out" "## Sub-agents in Herdr"
}

test_settings_merge_adds_the_hook_beside_existing_ones() {
  # Arrange
  new_repo_copy
  mkdir -p "$SANDBOX_HOME/.claude"
  printf '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"orca-own-hook"}]}]}}' >"$SANDBOX_HOME/.claude/settings.json"

  # Act
  install_function merge_settings
  install_function merge_settings

  # Assert
  local commands
  commands="$(python3 -c 'import json,sys; print([h["command"] for g in json.load(open(sys.argv[1]))["hooks"]["SessionStart"] for h in g["hooks"]])' "$SANDBOX_HOME/.claude/settings.json")"
  assert_eq "['orca-own-hook', '\"\${CLAUDE_CONFIG_DIR:-\$HOME/.claude}/hooks/agent-context.sh\"']" "$commands" "SessionStart commands"
}

test_case "Orca gets the Orca instructions" test_orca_gets_the_orca_instructions
test_case "an Orca session id is enough" test_an_orca_session_id_is_enough
test_case "Herdr gets the Herdr instructions" test_herdr_gets_the_herdr_instructions
test_case "plain Claude Code gets nothing" test_plain_claude_code_gets_nothing
test_case "a missing instructions file does not fail the session" test_a_missing_instructions_file_does_not_fail_the_session
test_case "install links the instructions and the hook" test_install_links_the_instructions_and_the_hook
test_case "the linked hook finds the linked instructions" test_the_linked_hook_finds_the_linked_instructions
test_case "settings merge adds the hook beside existing ones" test_settings_merge_adds_the_hook_beside_existing_ones
finish
