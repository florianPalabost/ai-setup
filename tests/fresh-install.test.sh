#!/usr/bin/env bash
# What a machine that has none of this yet needs from install, and what snapshot
# keeps so it stays installable. See tests/helpers.sh for the isolation.

# shellcheck source=tests/helpers.sh
source "$(dirname "${BASH_SOURCE[0]}")/helpers.sh"

snapshot_with_lock() {
  mkdir -p "$SANDBOX_HOME/.claude/plugins" "$SANDBOX_HOME/.claude/skills" "$SANDBOX_HOME/.agents"
  printf '{}' >"$SANDBOX_HOME/.claude/plugins/known_marketplaces.json"
  printf '%s' "$1" >"$SANDBOX_HOME/.agents/.skill-lock.json"
  in_sandbox bash "$REPO_COPY/snapshot.sh" >"$SANDBOX/out" 2>&1
}

test_plugins_built_into_claude_are_left_alone() {
  # Arrange
  new_repo_copy
  # shellcheck disable=SC2016  # the fake expands these when it runs
  printf '#!/bin/sh\necho "claude $*" >>"$FAKE_SANDBOX/claude-calls.log"\ncase "$*" in *--json*) echo %s ;; esac\n' \
    "'[{\"id\":\"verbs@builtin\",\"scope\":\"user\",\"enabled\":true}]'" >"$SANDBOX/bin/claude"

  # Act
  install_function update_plugins
  snapshot_with_lock '{"skills":{}}'

  # Assert
  assert_contains "$SANDBOX/claude-calls.log" "plugin marketplace update"
  assert_lacks "$SANDBOX/claude-calls.log" "verbs@builtin"
  assert_lacks "$SANDBOX/out" "verbs@builtin"
}

test_case "plugins built into Claude are left alone" test_plugins_built_into_claude_are_left_alone
finish
