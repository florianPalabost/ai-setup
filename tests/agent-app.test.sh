#!/usr/bin/env bash
# Choosing the app agents run in: Herdr or Orca. See tests/helpers.sh for the isolation.

# shellcheck source=tests/helpers.sh
source "$(dirname "${BASH_SOURCE[0]}")/helpers.sh"

test_no_choice_installs_herdr_as_before() {
  # Arrange
  new_repo_copy
  herdr_with_window

  # Act
  install
  local code=$?

  # Assert
  assert_eq 0 "$code" "exit code"
  assert_contains "$OUT" "app: herdr"
  assert_eq "$REPO_COPY/herdr/mods/git" "$(readlink "$HERDR/mods/git")" "git mod link"
}

test_orca_skips_herdr_and_saves_the_choice() {
  # Arrange
  new_repo_copy
  herdr_with_window

  # Act
  install --app orca
  local code=$?

  # Assert
  assert_eq 0 "$code" "exit code"
  assert_contains "$OUT" "Herdr: skipped, orca is the chosen app"
  assert_no_file "$HERDR/mods/git"
  assert_eq "orca" "$(cat "$SANDBOX_HOME/.claude/.ai-setup-app")" "saved choice"
}

test_orca_skips_the_herdr_skills() {
  # Arrange
  new_repo_copy

  # Act
  install --app orca

  # Assert
  assert_contains "$OUT" "herdr-core skipped: herdr isn't the chosen app"
  assert_contains "$OUT" "herdr-automations skipped: herdr isn't the chosen app"
  assert_lacks "$SANDBOX/npx-calls.log" "herdr-core"
}

test_a_saved_choice_is_kept_without_the_flag() {
  # Arrange
  new_repo_copy
  herdr_with_window
  install --app orca

  # Act
  install
  local code=$?

  # Assert
  assert_eq 0 "$code" "exit code"
  assert_contains "$OUT" "app: orca (saved choice"
  assert_no_file "$HERDR/mods/git"
}

test_the_flag_switches_back_to_herdr() {
  # Arrange
  new_repo_copy
  herdr_with_window
  install --app orca

  # Act
  install --app herdr

  # Assert
  assert_eq "herdr" "$(cat "$SANDBOX_HOME/.claude/.ai-setup-app")" "saved choice"
  assert_eq "$REPO_COPY/herdr/mods/git" "$(readlink "$HERDR/mods/git")" "git mod link"
}

test_answering_on_a_terminal_picks_the_app() {
  # Arrange
  new_repo_copy
  herdr_with_window

  # Act
  install_on_a_terminal "Which app do you run agents in?" 2 "Numbers to tick or untick" ""

  # Assert
  assert_contains "$OUT" "app: orca"
  assert_eq "orca" "$(cat "$SANDBOX_HOME/.claude/.ai-setup-app")" "saved choice"
  assert_no_file "$HERDR/mods/git"
}

test_enter_on_a_terminal_keeps_herdr() {
  # Arrange
  new_repo_copy
  herdr_with_window

  # Act
  install_on_a_terminal "Which app do you run agents in?" "" "Numbers to tick or untick" ""

  # Assert
  assert_eq "herdr" "$(cat "$SANDBOX_HOME/.claude/.ai-setup-app")" "saved choice"
  assert_eq "$REPO_COPY/herdr/mods/git" "$(readlink "$HERDR/mods/git")" "git mod link"
}

test_an_unknown_app_is_refused() {
  # Arrange
  new_repo_copy

  # Act
  install --app tmux
  local code=$?

  # Assert
  assert_eq 1 "$code" "exit code"
  assert_contains "$OUT" "--app takes one of: herdr orca"
  assert_no_file "$SANDBOX_HOME/.claude/.ai-setup-app"
}

test_dry_run_does_not_save_the_choice() {
  # Arrange
  new_repo_copy

  # Act
  install --dry-run --app orca

  # Assert
  assert_contains "$OUT" "app: orca"
  assert_no_file "$SANDBOX_HOME/.claude/.ai-setup-app"
}

run_all() {
  test_case "no choice installs herdr as before" test_no_choice_installs_herdr_as_before
  test_case "orca skips herdr and saves the choice" test_orca_skips_herdr_and_saves_the_choice
  test_case "orca skips the herdr skills" test_orca_skips_the_herdr_skills
  test_case "a saved choice is kept without the flag" test_a_saved_choice_is_kept_without_the_flag
  test_case "the flag switches back to herdr" test_the_flag_switches_back_to_herdr
  test_case "answering on a terminal picks the app" test_answering_on_a_terminal_picks_the_app
  test_case "enter on a terminal keeps herdr" test_enter_on_a_terminal_keeps_herdr
  test_case "an unknown app is refused" test_an_unknown_app_is_refused
  test_case "dry run does not save the choice" test_dry_run_does_not_save_the_choice
}

run_all
finish
