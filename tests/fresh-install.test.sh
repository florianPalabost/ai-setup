#!/usr/bin/env bash
# What a machine that has none of this yet needs from install, and what snapshot
# keeps so it stays installable. See tests/helpers.sh for the isolation.
# shellcheck disable=SC2119  # install takes install.sh's options, and these tests pass none

# shellcheck source=tests/helpers.sh
source "$(dirname "${BASH_SOURCE[0]}")/helpers.sh"

test_a_pinned_skill_is_installed_from_its_tag() {
  # Arrange
  new_repo_copy
  printf 'skills  owner/repo  gone  v1.0.1\nskills  owner/repo  current\n' >"$REPO_COPY/manifests/skills.txt"

  # Act
  install_function install_skills

  # Assert
  assert_contains "$SANDBOX/npx-calls.log" "skills add owner/repo#v1.0.1 --global --yes --agent claude-code --skill gone"
  assert_contains "$SANDBOX/npx-calls.log" "skills add owner/repo --global --yes --agent claude-code --skill current"
}

snapshot_with_lock() {
  mkdir -p "$SANDBOX_HOME/.claude/plugins" "$SANDBOX_HOME/.claude/skills" "$SANDBOX_HOME/.agents"
  printf '{}' >"$SANDBOX_HOME/.claude/plugins/known_marketplaces.json"
  printf '%s' "$1" >"$SANDBOX_HOME/.agents/.skill-lock.json"
  in_sandbox bash "$REPO_COPY/snapshot.sh" >"$SANDBOX/out" 2>&1
}

test_snapshot_records_the_tag_a_skill_was_installed_from() {
  # Arrange
  new_repo_copy
  printf '# Format\n\nskills  owner/repo  other\n' >"$REPO_COPY/manifests/skills.txt"

  # Act
  snapshot_with_lock '{"skills":{"gone":{"source":"owner/repo","sourceType":"github","ref":"v2.0.0"}}}'

  # Assert
  assert_eq "skills owner/repo gone v2.0.0" "$(tail -n 1 "$REPO_COPY/manifests/skills.txt" | tr -s ' ')" "entry"
}

test_snapshot_keeps_a_pin_the_lock_does_not_know() {
  # Arrange
  new_repo_copy
  printf '# Format\n\nskills  owner/repo  gone  v1.0.1\n' >"$REPO_COPY/manifests/skills.txt"

  # Act
  snapshot_with_lock '{"skills":{"gone":{"source":"owner/repo","sourceType":"github"}}}'

  # Assert
  assert_eq "skills owner/repo gone v1.0.1" "$(tail -n 1 "$REPO_COPY/manifests/skills.txt" | tr -s ' ')" "entry"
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

test_warnings_are_repeated_at_the_end() {
  # Arrange
  new_repo_copy
  printf 'skills  owner/repo  gone\n' >"$REPO_COPY/manifests/skills.txt"
  touch "$SANDBOX/npx-fails"

  # Act
  FAKE_DISPLAY="" install
  local code=$?

  # Assert
  assert_eq 0 "$code" "exit code"
  sed -n '/Warnings from this run/,$p' "$OUT" >"$SANDBOX/summary"
  assert_contains "$SANDBOX/summary" "could not install skill gone from owner/repo"
}

test_npm_tools_go_to_the_npm_prefix_when_it_is_writable() {
  # Arrange
  new_repo_copy
  give_tools npm
  rm "$SANDBOX/bin/srt"
  mkdir -p "$SANDBOX/npm-prefix/lib/node_modules"

  # Act
  install_function install_factory_tools

  # Assert
  assert_contains "$SANDBOX/tool-calls.log" "npm install -g --prefix $SANDBOX/npm-prefix @anthropic-ai/sandbox-runtime"
}

test_npm_tools_go_to_the_home_when_the_npm_prefix_is_roots() {
  # Arrange
  new_repo_copy
  give_tools npm
  rm "$SANDBOX/bin/srt"
  mkdir -p "$SANDBOX/npm-prefix/lib/node_modules"
  chmod a-w "$SANDBOX/npm-prefix/lib/node_modules"

  # Act
  install_function install_factory_tools

  # Assert
  assert_contains "$SANDBOX/tool-calls.log" "npm install -g --prefix $SANDBOX_HOME/.local @anthropic-ai/sandbox-runtime"
}

test_missing_language_servers_are_installed() {
  # Arrange
  new_repo_copy
  give_tools npm
  rm "$SANDBOX/bin/intelephense" "$SANDBOX/bin/typescript-language-server"

  # Act
  install_function install_language_servers

  # Assert
  assert_contains "$SANDBOX/tool-calls.log" "npm install -g --prefix $SANDBOX/npm-prefix intelephense"
  assert_contains "$SANDBOX/tool-calls.log" "npm install -g --prefix $SANDBOX/npm-prefix typescript-language-server typescript"
  assert_contains "$OUT" "rust-analyzer skipped: no rustup here"
}

test_dry_run_looks_for_language_servers_without_writing_to_the_home() {
  # Arrange
  new_repo_copy
  give_tools npm
  rm "$SANDBOX/bin/intelephense"
  # shellcheck disable=SC2016  # the fake expands $HOME when it runs
  printf '#!/bin/sh\nmkdir -p "$HOME/.rustup"\nexit 1\n' | tee "$SANDBOX/bin/rustup" >"$SANDBOX/bin/rust-analyzer"
  chmod +x "$SANDBOX/bin/rustup" "$SANDBOX/bin/rust-analyzer"

  # Act
  install_function_dry_run install_language_servers

  # Assert
  assert_contains "$OUT" "[dry-run] npm install -g --prefix $SANDBOX/npm-prefix intelephense"
  assert_contains "$OUT" "[dry-run] rustup component add rust-analyzer"
  assert_eq "." "$(tree_state)" "home"
}

test_a_disabled_plugin_gets_no_language_server() {
  # Arrange
  new_repo_copy
  give_tools npm
  rm "$SANDBOX/bin/intelephense"
  printf 'php-lsp@claude-plugins-official  owner/repo  disabled\n' >"$REPO_COPY/manifests/plugins.txt"

  # Act
  install_function install_language_servers

  # Assert
  assert_no_file "$SANDBOX/tool-calls.log"
}

test_herdrs_missing_libraries_are_installed() {
  # Arrange
  new_repo_copy
  herdr_with_window
  give_tools apt-get sudo
  touch "$SANDBOX/no-herdr-libraries"

  # Act
  install

  # Assert
  assert_contains "$SANDBOX/tool-calls.log" "apt-get install -y libxkbcommon0 libxkbcommon-x11-0 libvulkan1 mesa-vulkan-drivers"
}

test_herdrs_missing_libraries_are_named_at_the_end_when_sudo_wants_a_password() {
  # Arrange
  new_repo_copy
  herdr_with_window
  give_tools apt-get sudo
  touch "$SANDBOX/no-herdr-libraries" "$SANDBOX/sudo-wants-password"

  # Act
  install

  # Assert
  assert_lacks "$SANDBOX/tool-calls.log" "apt-get install"
  assert_contains "$OUT" "sudo apt install libxkbcommon0 libxkbcommon-x11-0 libvulkan1 mesa-vulkan-drivers"
}

test_a_herdr_that_crashes_on_launch_is_reported() {
  # Arrange
  new_repo_copy
  mkdir -p "$HERDR"
  touch "$HERDR/fake-launch-crashes"

  # Act
  install
  local code=$?

  # Assert
  assert_eq 0 "$code" "exit code"
  assert_contains "$OUT" "herdr stopped while starting: libfake.so.0: cannot open shared object file"
  assert_lacks "$OUT" "didn't answer within"
}

test_keys_herdr_writes_on_first_launch_are_bound_in_the_same_run() {
  # Arrange
  new_repo_copy
  mkdir -p "$HERDR"
  touch "$HERDR/fake-launch-writes-keys"

  # Act
  install

  # Assert
  assert_contains "$HERDR/keys.json" "mod.open:quick-open"
}

test_an_outdated_gh_is_replaced_from_githubs_repository() {
  # Arrange
  new_repo_copy
  herdr_with_window
  give_tools apt-get sudo
  printf '#!/bin/sh\necho amd64\n' >"$SANDBOX/bin/dpkg"
  chmod +x "$SANDBOX/bin/dpkg"
  touch "$SANDBOX/gh-outdated"

  # Act
  install

  # Assert
  assert_contains "$SANDBOX/tool-calls.log" "https://cli.github.com/packages/githubcli-archive-keyring.gpg"
  assert_contains "$SANDBOX/tool-calls.log" "/etc/apt/sources.list.d/github-cli.list"
  assert_contains "$SANDBOX/tool-calls.log" "apt-get install -y gh"
}

test_an_outdated_gh_is_reported_when_it_cannot_be_replaced() {
  # Arrange
  new_repo_copy
  herdr_with_window
  touch "$SANDBOX/gh-outdated"

  # Act
  install

  # Assert
  assert_contains "$OUT" "this gh is too old"
}

test_case "a pinned skill is installed from its tag" test_a_pinned_skill_is_installed_from_its_tag
test_case "snapshot records the tag a skill was installed from" test_snapshot_records_the_tag_a_skill_was_installed_from
test_case "snapshot keeps a pin the lock does not know" test_snapshot_keeps_a_pin_the_lock_does_not_know
test_case "plugins built into Claude are left alone" test_plugins_built_into_claude_are_left_alone
test_case "warnings are repeated at the end" test_warnings_are_repeated_at_the_end
test_case "npm tools go to the npm prefix when it is writable" test_npm_tools_go_to_the_npm_prefix_when_it_is_writable
test_case "npm tools go to the home when the npm prefix is root's" test_npm_tools_go_to_the_home_when_the_npm_prefix_is_roots
test_case "missing language servers are installed" test_missing_language_servers_are_installed
test_case "a dry run looks for language servers without writing to the home" test_dry_run_looks_for_language_servers_without_writing_to_the_home
test_case "a disabled plugin gets no language server" test_a_disabled_plugin_gets_no_language_server
test_case "herdr's missing libraries are installed" test_herdrs_missing_libraries_are_installed
test_case "herdr's missing libraries are named at the end when sudo wants a password" test_herdrs_missing_libraries_are_named_at_the_end_when_sudo_wants_a_password
test_case "a herdr that crashes on launch is reported" test_a_herdr_that_crashes_on_launch_is_reported
test_case "keys herdr writes on first launch are bound in the same run" test_keys_herdr_writes_on_first_launch_are_bound_in_the_same_run
test_case "an outdated gh is replaced from GitHub's repository" test_an_outdated_gh_is_replaced_from_githubs_repository
test_case "an outdated gh is reported when it cannot be replaced" test_an_outdated_gh_is_reported_when_it_cannot_be_replaced
finish
