# shellcheck shell=bash

AGENT_APPS=(herdr orca)
AGENT_APP_LABELS=(
  "Herdr: installs herdr, its panels and the herdr skills"
  "Orca: skips everything herdr; Orca itself is installed from its own app"
)
AGENT_APP_DEFAULT=herdr
AGENT_APP_CHOICE_FILE="$CLAUDE_DIR/.ai-setup-app"
HERDR_ONLY_SKILLS=(herdr-core herdr-automations)
# Set by --app; empty means "ask, or keep the saved choice".
AGENT_APP_ASKED=""
AGENT_APP=""

is_agent_app() {
  in_list "$1" "${AGENT_APPS[@]}"
}

saved_agent_app() {
  local saved=""
  [[ -f "$AGENT_APP_CHOICE_FILE" ]] && saved="$(<"$AGENT_APP_CHOICE_FILE")"
  if is_agent_app "$saved"; then
    printf '%s' "$saved"
  else
    printf '%s' "$AGENT_APP_DEFAULT"
  fi
}

save_agent_app() {
  ((DRY_RUN)) && return 0
  mkdir -p "$(dirname "$AGENT_APP_CHOICE_FILE")"
  printf '%s\n' "$AGENT_APP" >"$AGENT_APP_CHOICE_FILE"
}

ask_agent_app() {
  local index reply
  AGENT_APP="$1"
  for index in "${!AGENT_APPS[@]}"; do
    printf '    %d %s\n' "$((index + 1))" "${AGENT_APP_LABELS[index]}"
  done
  read -r -p "    Which app do you run agents in? 1 or 2, Enter keeps $AGENT_APP: " reply || reply=""
  if [[ "$reply" =~ ^[0-9]+$ ]] && ((reply >= 1 && reply <= ${#AGENT_APPS[@]})); then
    AGENT_APP="${AGENT_APPS[reply - 1]}"
  elif [[ -n "$reply" ]]; then
    warn "no app $reply, keeping $AGENT_APP"
  fi
}

choose_agent_app() {
  log "Agent app"
  local saved
  saved="$(saved_agent_app)"
  if [[ -n "$AGENT_APP_ASKED" ]]; then
    AGENT_APP="$AGENT_APP_ASKED"
  elif ((DRY_RUN)) || [[ ! -t 0 ]]; then
    AGENT_APP="$saved"
    info "app: $AGENT_APP (saved choice; run install in a terminal or pass --app to change it)"
    return 0
  else
    ask_agent_app "$saved"
  fi
  save_agent_app
  info "app: $AGENT_APP"
  if [[ "$AGENT_APP" == orca ]] && ! command -v orca >/dev/null 2>&1; then
    warn "the orca CLI isn't on PATH: install the Orca app"
  fi
}

agent_app_is() {
  [[ "${AGENT_APP:-$(saved_agent_app)}" == "$1" ]]
}

skill_needs_herdr() {
  in_list "$1" "${HERDR_ONLY_SKILLS[@]}"
}
