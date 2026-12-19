# shellcheck shell=bash disable=SC1010  # `herdr-app do` is its subcommand, not the keyword
# Own mods are linked from herdr/mods/. What differs from herdr's shipped files
# is kept as patches in herdr/patches/ and built into real files here, from
# whatever the installed herdr ships (docs/adr/0002). A build checks its patch
# against the shipped file first, so a patch that no longer applies changes nothing.
# Install builds what's missing. Update also rebuilds what another herdr version built.

HERDR_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
# herdr-app must ask the window of the home this script writes to.
export HERDR_APP_HOME="$HERDR_HOME"

HERDR_SRC="$REPO_DIR/herdr"
# Icons of linked mods, copied as real files: herdr refuses an svg path that a link
# leads out of its home. "<folder in herdr/mods/> <folder in the herdr home>"
HERDR_MOD_ICONS=("git-graph/icons git-graph-icons")
# Mods copied rather than linked: herdr doesn't reload a linked folder whose
# files change. A re-run replaces a copy that differs.
HERDR_COPIED_MODS=(automations)
# "<shipped mod> <clone> <patch in herdr/patches/>"
HERDR_MOD_CLONES=("sheet-tabs sheet-tabs-git sheet-tabs.patch" "sheet-side sheet-side-git sheet-side.patch" "sheet-pane sheet-pane-git sheet-pane.patch" "menu menu-git menu.patch" "new-menu new-menu-git new-menu.patch" "files files-git files.patch")
HERDR_LAYOUT_SHIPPED=main
HERDR_LAYOUT=main-git
HERDR_LAYOUT_EDIT="$HERDR_SRC/patches/main-layout.json"
HERDR_CHANGES_PATCH="$HERDR_SRC/patches/changes.patch"
HERDR_CHANGES_JS="$HERDR_SRC/mods/git/changes.js"
HERDR_CHANGES_LINK="$HERDR_HOME/mods/git"
HERDR_VERSION_MARK="herdr-version:"
HERDR_PATCH_MARK="herdr-patch:"
HERDR_BUILT_FROM=".built-from"
HERDR_INSTALLER_SH="https://releases.herdr.dev/app/install.sh"
HERDR_INSTALLER_PS1="https://releases.herdr.dev/app/install.ps1"
HERDR_LATEST_JSON="https://releases.herdr.dev/app/latest.json"
# First answers took under a second, so these are only reached when something's wrong.
HERDR_WINDOW_WAIT_SECS="${HERDR_WINDOW_WAIT_SECS:-60}"
HERDR_STATUS_CALL_SECS="${HERDR_STATUS_CALL_SECS:-10}"
# Same code as timeout(1).
HERDR_STATUS_STUCK=124
HERDR_PANEL_WANTED=0
HERDR_LAYOUT_REBUILT=0
# What the leftover check offers to remove. These can't be read from the repo's
# history: the prototypes were only ever on prototype/* branches. When a mod or
# clone leaves the lists above, add it here.
HERDR_DROPPED_MODS=(proto-git proto-graph-community proto-pr-pane proto-prs-panel tabs-proto
  tabs-git spaces-git agents-git pane-git workspace-chrome-git workspace-status-git)
HERDR_DROPPED_LAYOUTS=(main-proto)
HERDR_DROPPED_KEYS=("ctrl-alt-a tabs-git.show-automations")

# The version of the binary on disk, which an update can replace under an open window.
herdr_version() {
  herdr-app --version | awk '{print $NF}'
}

# The version the shipped files came from. herdr rewrites them on each start and
# records that start's version, so this holds while an older window stays open
# over a newer binary, and with no window at all.
herdr_shipped_version() {
  local version
  version="$(py3 - "$HERDR_HOME/update-notes.json" <<'PY'
import json, sys

try:
    print(json.load(open(sys.argv[1]))["last_run"])
except (OSError, ValueError, KeyError, TypeError):
    print("")
PY
)"
  printf '%s\n' "${version:-$(herdr_version)}"
}

# The version a build should come from: the open window's, as its shipped files
# are what a build reads and mod.clone records it. With none open, the binary's,
# which is what the next window will be and write.
herdr_running_version() {
  if herdr_status; then
    herdr_shipped_version
  else
    herdr_version
  fi
}

# Whether this is Linux or WSL (uname says Linux for both) with nowhere to show a window.
herdr_has_no_display() {
  [[ "$(uname -s)" == Linux && -z "${DISPLAY:-}" && -z "${WAYLAND_DISPLAY:-}" ]]
}

# The layout herdr is showing, "main" if it hasn't recorded one.
herdr_shown_layout() {
  py3 - "$HERDR_HOME/shared.json" <<'PY'
import json, sys
from pathlib import Path

shared = Path(sys.argv[1])
try:
    print(json.loads(shared.read_text()).get("layout") or "main")
except (OSError, ValueError):
    print("main")
PY
}

# The layout the open window reports showing. Unlike shared.json, it can't lag.
herdr_window_layout() {
  herdr-app status | py3 -c 'import json, sys; print(json.load(sys.stdin).get("layout"))'
}

# Write to $3 the file $1 with the patch $2 applied. If it doesn't apply, return
# 1 and leave $3 alone. $1 and $3 can be the same file. The patch names the file
# by $1's name.
patched_copy() {
  local src="$1" patch="$2" dst="$3" dir name status=0
  dir="$(mktemp -d)"
  name="$(basename "$src")"
  cp "$src" "$dir/$name"
  # No fuzz: a patch fails exactly where an upstream change touches our edits.
  # A hunk that only inserts needs context lines, or patch places it by line number.
  if patch -s -f -F0 -p1 -d "$dir" -i "$patch" >/dev/null 2>&1; then
    cp "$dir/$name" "$dst"
  else
    status=1
  fi
  rm -rf "$dir"
  return "$status"
}

# Whether the patch $2 applies to the file $1. Writes nothing.
patch_applies() {
  local out status=0
  out="$(mktemp)"
  patched_copy "$1" "$2" "$out" || status=1
  rm -f "$out"
  return "$status"
}

# Make the mod folder $3 the mod folder $1 with the patch $2 applied, which names
# each file it changes by its path in the mod. If it doesn't apply, return 1 and
# leave $3 alone. $1 and $3 can be the same folder.
patched_mod() {
  local src="$1" patch="$2" dst="$3" dir status=0
  dir="$(mktemp -d)"
  cp -R "$src/." "$dir"
  if patch -s -f -F0 -p1 -d "$dir" -i "$patch" >/dev/null 2>&1; then
    mkdir -p "$dst"
    cp -R "$dir/." "$dst"
  else
    status=1
  fi
  rm -rf "$dir"
  return "$status"
}

# Whether the patch $2 applies to the mod folder $1. Writes nothing.
mod_patch_applies() {
  local out status=0
  out="$(mktemp -d)"
  patched_mod "$1" "$2" "$out" || status=1
  rm -rf "$out"
  return "$status"
}

# Whether the file $1 already has the patch $2. Writes nothing.
patch_applied() {
  patch -s -f -F0 -p1 -R --dry-run -d "$(dirname "$1")" -i "$2" >/dev/null 2>&1
}

# The layout is edited as JSON because herdr may reorder its keys, which a text patch can't follow.
edited_layout() {
  py3 - "$@" <<'PY'
import json, sys
from pathlib import Path

EXIT_EDIT_DOES_NOT_APPLY = 1

src, edit, dst = map(Path, sys.argv[1:4])
chosen = set(sys.argv[4].split()) if len(sys.argv) > 4 else set()
layout = json.loads(src.read_text())
spec = json.loads(edit.read_text())

CONDITIONS = ("feature", "unless")

def wanted(entry):
    return entry.get("feature") in (None, *chosen) and entry.get("unless") not in chosen

def without_condition(entry):
    return {key: value for key, value in entry.items() if key not in CONDITIONS}

def mod_swaps():
    return {id: change for id, change in spec["blocks"].items() if wanted(change)}

def children_to_add():
    added = {}
    for container, entries in spec.get("add", {}).items():
        kept = [without_condition(entry) for entry in entries if wanted(entry)]
        if kept:
            added[container] = kept
    return added

def block_wraps():
    return {id: wrap for id, wrap in spec.get("wrap", {}).items() if wanted(wrap)}

swaps = mod_swaps()
added = children_to_add()
wraps = block_wraps()
SIZE_KEYS = ("size", "min", "max")
ids = set()
seen = set()

def swap_mod(node):
    change = swaps.get(node.get("id"))
    if not change:
        return
    content = node.get("content", {})
    if change.get("pane_header"):
        content = content.get("pane", {}).get("header", {}).get("content", {})
    if content.get("mod") != change["from"]:
        sys.exit(EXIT_EDIT_DOES_NOT_APPLY)
    content["mod"] = change["to"]
    seen.add(node["id"])

def wrapped(node):
    wrap = wraps[node["id"]]
    container = {key: value for key, value in without_condition(wrap).items() if key != "after"}
    container.update({key: node.pop(key) for key in SIZE_KEYS if key in node})
    container["children"] = [node, *wrap.get("after", [])]
    seen.add(node["id"])
    return container

def wrap_children(node):
    if "children" in node:
        node["children"] = [wrapped(child) if child.get("id") in wraps else child for child in node["children"]]

def add_children(node):
    if node.get("id") in added:
        node["children"] = node.get("children", []) + added[node["id"]]
        seen.add(node["id"])

def visit(node):
    ids.add(node.get("id"))
    swap_mod(node)
    for child in node.get("children", []):
        visit(child)
    wrap_children(node)
    add_children(node)

def node_ids(node):
    return {node["id"]} | {id for child in node.get("children", []) for id in node_ids(child)}

visit(layout)
new_nodes = [node for nodes in added.values() for node in nodes] + [{"id": wrap["id"], "children": wrap.get("after", [])} for wrap in wraps.values()]
new_ids = {id for node in new_nodes for id in node_ids(node)}
if seen != set(swaps) | set(added) | set(wraps) or ids & new_ids:
    sys.exit(EXIT_EDIT_DOES_NOT_APPLY)
dst.write_text(json.dumps(layout, indent=2) + "\n")
PY
}

layout_edit_applies() {
  local out status=0
  out="$(mktemp)"
  edited_layout "$1" "$2" "$out" "${3:-}" 2>/dev/null || status=1
  rm -f "$out"
  return "$status"
}

# Warn that the patch $1 can't build $2, whose last good build is at $3.
warn_build_failed() {
  local patch="$1" what="$2" last_good="$3"
  warn "${patch#"$REPO_DIR"/} no longer applies to herdr $(herdr_shipped_version): $what not built"
  if [[ -e "$last_good" ]]; then
    warn "keeping the last good $what"
  else
    warn "no earlier $what: staying on the current layout, with the mods installed but unused"
  fi
}

herdr_copied_mod() {
  in_list "$1" "${HERDR_COPIED_MODS[@]}"
}

link_herdr_mods() {
  local name
  while IFS= read -r name; do
    if herdr_copied_mod "$name"; then
      copy_herdr_mod "$name"
    else
      link "$HERDR_SRC/mods/$name" "$HERDR_HOME/mods/$name"
    fi
  done < <(herdr_mods wanted)
}

copy_herdr_mod() {
  local src="$HERDR_SRC/mods/$1" dst="$HERDR_HOME/mods/$1"
  if [[ -d "$dst" && ! -L "$dst" ]] && diff -r "$src" "$dst" >/dev/null 2>&1; then
    return 0
  fi
  run rm -rf "$dst"
  run mkdir -p "$HERDR_HOME/mods"
  run cp -R "$src" "$dst"
  ((DRY_RUN)) || info "copied $dst"
}

install_herdr_keys() {
  local keys="$HERDR_HOME/keys.json" line wanted=()
  while IFS= read -r line; do
    wanted+=("$line")
  done < <(herdr_keys wanted)
  ((${#wanted[@]})) || return 0
  if [[ ! -f "$keys" ]]; then
    info "$keys not found: start herdr once, then re-run install to bind its keys"
    return 0
  fi
  while IFS= read -r line; do
    case "$line" in
      bind$'\t'*) info "${line#bind$'\t'}" ;;
      taken$'\t'*) warn "${line#taken$'\t'}" ;;
    esac
  done < <(HERDR_DROPPED_KEYS_LINES="$(printf '%s\n' ${HERDR_DROPPED_KEYS[@]+"${HERDR_DROPPED_KEYS[@]}"})" \
    py3 - "$keys" "$BACKUP_DIR" "$DRY_RUN" "${wanted[@]}" <<'PY'
import json, os, shutil, sys
from pathlib import Path

keys, backup_dir, dry_run, wanted = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3] == "1", sys.argv[4:]
dropped = set(filter(None, os.environ["HERDR_DROPPED_KEYS_LINES"].split("\n")))
bindings = json.loads(keys.read_text())
section = bindings.setdefault("global", {})
added = []
for spec in wanted:
    key, command = spec.split(" ", 1)
    bound = section.get(key)
    if bound == command:
        continue
    # A binding this repo dropped is ours to move.
    if bound is not None and f"{key} {bound}" not in dropped:
        print(f"taken\t{key} is bound to {bound}, not {command}: left as it is")
        continue
    section[key] = command
    added.append(f"{key} -> {command}")
for binding in added:
    print(f"bind\t{'[dry-run] would bind' if dry_run else 'bound'} {binding} in {keys}")
if added and not dry_run:
    backup_dir.mkdir(parents=True, exist_ok=True)
    if not (backup_dir / "keys.json").exists():
        shutil.copy2(keys, backup_dir / "keys.json")
    keys.write_text(json.dumps(bindings, indent=2) + "\n")
PY
  )
}

remove_herdr_keys() {
  py3 - "$HERDR_HOME/keys.json" "$BACKUP_DIR" "$1" <<'PY'
import json, shutil, sys
from pathlib import Path

keys, backup_dir, entries = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
bindings = json.loads(keys.read_text())
section = bindings.get("global", {})
for line in entries.splitlines():
    key, command = line.split("\t", 1)[1].split(" ", 1)
    if section.get(key) == command:
        del section[key]
backup_dir.mkdir(parents=True, exist_ok=True)
if not (backup_dir / "keys.json").exists():
    shutil.copy2(keys, backup_dir / "keys.json")
keys.write_text(json.dumps(bindings, indent=2) + "\n")
PY
}

copy_herdr_mod_icons() {
  local spec src dst wanted
  wanted="$(herdr_mods wanted)"
  for spec in "${HERDR_MOD_ICONS[@]}"; do
    read -r src dst <<<"$spec"
    grep -qxF "${src%%/*}" <<<"$wanted" || continue
    if diff -r "$HERDR_SRC/mods/$src" "$HERDR_HOME/$dst" >/dev/null 2>&1; then
      continue
    fi
    run rm -rf "${HERDR_HOME:?}/$dst"
    run mkdir -p "$HERDR_HOME"
    run cp -R "$HERDR_SRC/mods/$src" "$HERDR_HOME/$dst"
    info "copied $HERDR_HOME/$dst"
  done
}

# Generate the Changes code in herdr/mods/git/ from the shipped changes mod. Its
# second line records the herdr version it came from.
build_changes() {
  local shipped="$HERDR_HOME/mods/changes/main.js" patched version
  if [[ ! -f "$shipped" ]]; then
    warn "$shipped not found: start herdr once, then re-run install"
    return 1
  fi
  patched="$(mktemp)"
  if ! patched_copy "$shipped" "$HERDR_CHANGES_PATCH" "$patched"; then
    rm -f "$patched"
    warn_build_failed "$HERDR_CHANGES_PATCH" "Changes code" "$HERDR_CHANGES_JS"
    return 1
  fi
  version="$(herdr_shipped_version)"
  if ((DRY_RUN)); then
    info "[dry-run] would generate $HERDR_CHANGES_JS from herdr $version"
  else
    {
      printf '// Generated by install.sh from herdr'\''s changes mod and herdr/patches/changes.patch. Do not edit.\n'
      printf '// %s %s\n' "$HERDR_VERSION_MARK" "$version"
      printf '// %s %s\n' "$HERDR_PATCH_MARK" "$(patch_hash "$HERDR_CHANGES_PATCH")"
      cat "$patched"
    } >"$HERDR_CHANGES_JS.tmp"
    mv "$HERDR_CHANGES_JS.tmp" "$HERDR_CHANGES_JS"
    # An open window reloads a linked mod when the link changes, not when a file
    # behind it does. Before the first link there is nothing to reload.
    if [[ -L "$HERDR_CHANGES_LINK" ]]; then
      touch -h "$HERDR_CHANGES_LINK"
    fi
    info "generated $HERDR_CHANGES_JS from herdr $version"
  fi
  rm -f "$patched"
}

# Put a clone set aside by backup back at $1, discarding whatever is there.
restore_backup() {
  rm -rf "$1"
  if [[ -e "$BACKUP_DIR/${1#"$HOME"/}" ]]; then
    mv "$BACKUP_DIR/${1#"$HOME"/}" "$1"
  fi
}

# Build the clone $2 of the shipped mod $1, patched with herdr/patches/$3. If
# anything fails, a clone already there stays as it was.
build_mod_clone() {
  local shipped="$1" clone="$2" patch="$HERDR_SRC/patches/$3" check_output clone_output
  local source="$HERDR_HOME/mods/$shipped" dir="$HERDR_HOME/mods/$clone"
  if [[ ! -f "$source/main.js" ]]; then
    warn "$source/main.js not found: start herdr once, then re-run install"
    return 1
  fi
  if ! mod_patch_applies "$source" "$patch"; then
    warn_build_failed "$patch" "$clone" "$dir"
    return 1
  fi
  backup "$dir"
  if ((DRY_RUN)); then
    run herdr-app do mod.clone "{\"name\":\"$shipped\",\"as\":\"$clone\"}"
    info "[dry-run] would apply ${patch#"$REPO_DIR"/} to $dir"
    return 0
  fi
  if ! clone_output="$(herdr-app do mod.clone "{\"name\":\"$shipped\",\"as\":\"$clone\"}" 2>&1)"; then
    restore_backup "$dir"
    warn "herdr could not clone $shipped as $clone: $(herdr_error "$clone_output")"
    return 1
  fi
  if ! patched_mod "$dir" "$patch" "$dir"; then
    restore_backup "$dir"
    warn_build_failed "$patch" "$clone" "$dir"
    return 1
  fi
  if ! check_output="$(herdr-app check "$dir" 2>&1)"; then
    restore_backup "$dir"
    warn "$clone does not load in herdr $(herdr_shipped_version) with ${patch#"$REPO_DIR"/}: not built"
    warn "$check_output"
    return 1
  fi
  patch_hash "$patch" >"$dir/$HERDR_BUILT_FROM"
  info "built $clone from $shipped"
}

# Show the layout $1, reading its clicks from disk. The window only reads them
# when it switches to a layout, and until then the next click overwrites the file
# with what it holds in memory.
show_layout_afresh() {
  herdr-app do layout.switch "{\"name\":\"$HERDR_LAYOUT_SHIPPED\"}" >/dev/null || true
  herdr-app do layout.switch "{\"name\":\"$1\"}" >/dev/null || true
}

# Build the layout clone. layout.clone also shows it, so when the edit fails, go
# back to the layout that was showing. If anything fails, a clone already there
# stays as it was. layout.clone drops the clicks made on a layout of that name, so
# they're put back and read again.
herdr_layout_rebuilt() {
  ((HERDR_LAYOUT_REBUILT))
}

# Save $1, a JSON object, as the layout's options in herdr's settings.json, or
# remove them if it's empty. Prints the ones it replaces, if any.
swap_layout_options() {
  py3 - "$HERDR_HOME/settings.json" "$HERDR_LAYOUT" "$1" "$BACKUP_DIR" <<'PY'
import json, shutil, sys
from pathlib import Path

path, layout, wanted, backup_dir = Path(sys.argv[1]), sys.argv[2], sys.argv[3], Path(sys.argv[4])
settings = json.loads(path.read_text()) if path.exists() else {}
layouts = settings.get("layouts") or {}
replaced = layouts.pop(layout, None)
if wanted:
    layouts[layout] = json.loads(wanted)
if replaced is None and not wanted:
    sys.exit(0)
if path.exists():
    kept = backup_dir / "herdr-settings.json"
    if not kept.exists():
        backup_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, kept)
settings["layouts"] = layouts
path.write_text(json.dumps(settings, indent=2, ensure_ascii=False) + "\n")
if replaced is not None:
    print(json.dumps(replaced))
PY
}

# The reason in $1, what a failed `herdr-app do` printed: the error of its JSON
# answer, or the text as it is.
herdr_error() {
  py3 - "$1" <<'PY'
import json, sys

try:
    print(json.loads(sys.argv[1])["error"])
except (ValueError, KeyError, TypeError):
    print(sys.argv[1])
PY
}

# herdr refuses to clone to a name with saved options, and main-git gets main's
# when it's first cloned, or its own from Settings > Look.
clone_shipped_layout() {
  local options output code=0
  if ! options="$(swap_layout_options "")"; then
    warn "could not read $HERDR_HOME/settings.json"
    return 1
  fi
  output="$(herdr-app do layout.clone "$1" 2>&1)" || code=$?
  if [[ -n "$options" ]] && ! swap_layout_options "$options" >/dev/null; then
    warn "could not put back $HERDR_LAYOUT's options: they are in $BACKUP_DIR/herdr-settings.json"
  fi
  if ((code != 0)); then
    warn "herdr could not clone $HERDR_LAYOUT_SHIPPED as $HERDR_LAYOUT: $(herdr_error "$output")"
  fi
  return "$code"
}

build_layout() {
  local shipped="$HERDR_HOME/layouts/$HERDR_LAYOUT_SHIPPED.json" file="$HERDR_HOME/layouts/$HERDR_LAYOUT.json" before
  local clicks="$HERDR_HOME/layouts/.state/$HERDR_LAYOUT.json" saved_clicks=""
  local args="{\"name\":\"$HERDR_LAYOUT_SHIPPED\",\"as\":\"$HERDR_LAYOUT\"}"
  if [[ ! -f "$shipped" ]]; then
    warn "$shipped not found: start herdr once, then re-run install"
    return 1
  fi
  if ! layout_edit_applies "$shipped" "$HERDR_LAYOUT_EDIT" "$(herdr_layout_features)"; then
    warn_build_failed "$HERDR_LAYOUT_EDIT" "$HERDR_LAYOUT" "$file"
    return 1
  fi
  backup "$file"
  if ((DRY_RUN)); then
    run herdr-app do layout.clone "$args"
    info "[dry-run] would apply ${HERDR_LAYOUT_EDIT#"$REPO_DIR"/} to $file"
    return 0
  fi
  before="$(herdr_shown_layout)"
  if [[ -f "$clicks" ]]; then
    saved_clicks="$(mktemp)"
    cp -p "$clicks" "$saved_clicks"
  fi
  if ! clone_shipped_layout "$args"; then
    restore_backup "$file"
    rm -f "$saved_clicks"
    return 1
  fi
  if [[ -n "$saved_clicks" ]]; then
    cp -p "$saved_clicks" "$clicks"
    rm -f "$saved_clicks"
  fi
  if ! edited_layout "$file" "$HERDR_LAYOUT_EDIT" "$file" "$(herdr_layout_features)" 2>/dev/null; then
    restore_backup "$file"
    show_layout_afresh "$before"
    warn_build_failed "$HERDR_LAYOUT_EDIT" "$HERDR_LAYOUT" "$file"
    return 1
  fi
  if [[ -n "$saved_clicks" ]]; then
    show_layout_afresh "$HERDR_LAYOUT"
  fi
  patch_hash "$HERDR_LAYOUT_EDIT" "$(herdr_layout_features)" >"$(layout_built_from)"
  HERDR_LAYOUT_REBUILT=1
  info "built $HERDR_LAYOUT from $HERDR_LAYOUT_SHIPPED"
}

# The version the clone's JSON file $1 records, empty if it records none.
cloned_from_version() {
  py3 - "$1" <<'PY'
import json, sys

try:
    print(json.load(open(sys.argv[1]))["cloned_from"]["version"])
except (OSError, ValueError, KeyError, TypeError):
    print("")
PY
}

# Whether this is an update and $2, the version the build $1 came from, isn't the
# running herdr's. Says so, which is what a dry run reports.
outdated() {
  local what="$1" recorded="$2" running
  ((UPDATE)) || return 1
  running="$(herdr_running_version)"
  [[ "$recorded" != "$running" ]] || return 1
  info "$what came from herdr ${recorded:-of unknown version}, running $running"
}

patch_hash() {
  py3 - "$1" "${2:-}" <<'PY'
import hashlib, sys

print(hashlib.sha256(open(sys.argv[1], "rb").read() + sys.argv[2].encode()).hexdigest())
PY
}

layout_built_from() {
  printf '%s/layouts/.%s%s' "$HERDR_HOME" "$HERDR_LAYOUT" "$HERDR_BUILT_FROM"
}

patch_changed() {
  local what="$1" recorded="$2" patch="$3" extra="${4:-}"
  [[ "$recorded" != "$(patch_hash "$patch" "$extra")" ]] || return 1
  info "$what was built from another ${patch#"$REPO_DIR"/}${extra:+ or other features}"
}

changes_outdated() {
  [[ -f "$HERDR_CHANGES_JS" ]] || return 1
  outdated "Changes code" "$(sed -n "s|^// $HERDR_VERSION_MARK ||p" "$HERDR_CHANGES_JS")" ||
    patch_changed "Changes code" "$(sed -n "s|^// $HERDR_PATCH_MARK ||p" "$HERDR_CHANGES_JS")" "$HERDR_CHANGES_PATCH"
}

mod_clone_outdated() {
  local dir="$HERDR_HOME/mods/$1"
  [[ -d "$dir" ]] || return 1
  outdated "$1" "$(cloned_from_version "$dir/mod.json")" ||
    patch_changed "$1" "$(cat "$dir/$HERDR_BUILT_FROM" 2>/dev/null)" "$HERDR_SRC/patches/$2"
}

layout_outdated() {
  [[ -f "$HERDR_HOME/layouts/$HERDR_LAYOUT.json" ]] || return 1
  outdated "$HERDR_LAYOUT" "$(cloned_from_version "$HERDR_HOME/layouts/$HERDR_LAYOUT.json")" ||
    patch_changed "$HERDR_LAYOUT" "$(cat "$(layout_built_from)" 2>/dev/null)" "$HERDR_LAYOUT_EDIT" "$(herdr_layout_features)"
}

# Print, in the format of stale_entries, what the repo no longer lists and is
# still on this machine:
#   herdr-mod     dropped mod or clone, or a link into this repo whose target is gone
#   herdr-layout  dropped layout clone
#   herdr-key     dropped binding still in keys.json, as "<key> <command>"
# Mods and keys of features not chosen count as dropped, mods only while linked
# into this repo or, for HERDR_COPIED_MODS, copied there.
# Only those named above qualify, so mods and layouts of the user's own never do,
# and neither does anything installed.json records as shipped, nor a key the
# user bound to another command.
herdr_stale_entries() {
  local unchosen_mods unchosen_keys=() line wanted_keys
  load_herdr_choice
  unchosen_mods="$(comm -23 <(herdr_mods all | sort) <(herdr_mods wanted | sort) | tr '\n' ' ')"
  wanted_keys="$(herdr_keys wanted)"
  while IFS= read -r line; do
    grep -qxF "$line" <<<"$wanted_keys" || unchosen_keys+=("$line")
  done < <(herdr_keys all)
  py3 - "$HERDR_HOME" "$REPO_DIR" "${HERDR_DROPPED_MODS[*]}" "${HERDR_DROPPED_LAYOUTS[*]}" "$unchosen_mods" "${HERDR_COPIED_MODS[*]}" \
    ${HERDR_DROPPED_KEYS[@]+"${HERDR_DROPPED_KEYS[@]}"} ${unchosen_keys[@]+"${unchosen_keys[@]}"} <<'PY'
import json, os, sys
from pathlib import Path

home, repo, mods, layouts = Path(sys.argv[1]), sys.argv[2], sys.argv[3].split(), sys.argv[4].split()
unchosen_mods = sys.argv[5].split()
copied_mods = sys.argv[6].split()
dropped_keys = sys.argv[7:]

try:
    shipped = set(json.loads((home / "installed.json").read_text()))
except (OSError, ValueError):
    shipped = set()

for name in mods:
    path = home / "mods" / name
    if name not in shipped and (path.exists() or path.is_symlink()):
        print(f"herdr-mod\t{path}")

for name in unchosen_mods:
    path = home / "mods" / name
    linked = path.is_symlink() and os.readlink(path).startswith(repo + "/")
    copied = name in copied_mods and path.is_dir() and not path.is_symlink() and name not in shipped
    if linked or copied:
        print(f"herdr-mod\t{path}")

for path in sorted((home / "mods").glob("*")):
    dangling = path.is_symlink() and not path.exists()
    if dangling and path.name not in mods and os.readlink(path).startswith(repo + "/"):
        print(f"herdr-mod\t{path}")

for name in layouts:
    path = home / "layouts" / f"{name}.json"
    if f"layout:{name}" not in shipped and path.exists():
        print(f"herdr-layout\t{path}")

try:
    bound = json.loads((home / "keys.json").read_text()).get("global", {})
except (OSError, ValueError):
    bound = {}
for spec in dropped_keys:
    key, command = spec.split(" ", 1)
    if bound.get(key) == command:
        print(f"herdr-key\t{spec}")
PY
}

# The name of the showing layout, if the stale_entries lines $1 list it.
herdr_dropped_layout_showing() {
  local shown
  if herdr-app status >/dev/null 2>&1; then
    shown="$(herdr_window_layout)"
  else
    shown="$(herdr_shown_layout)"
  fi
  if grep -qxF "$(printf 'herdr-layout\t%s' "$HERDR_HOME/layouts/$shown.json")" <<<"$1"; then
    printf '%s' "$shown"
  fi
}

# Show a layout that stays if the one showing is about to be removed. Returns 1
# if that didn't happen: the mods and layout it uses must then stay too.
herdr_leave_dropped_layout() {
  local shown target="$HERDR_LAYOUT_SHIPPED"
  shown="$(herdr_dropped_layout_showing "$1")"
  [[ -n "$shown" ]] || return 0
  if ! herdr-app status >/dev/null 2>&1; then
    warn "$shown is showing and herdr isn't open: keeping the herdr files. Open it and re-run install"
    return 1
  fi
  if [[ -f "$HERDR_HOME/layouts/$HERDR_LAYOUT.json" ]]; then
    target="$HERDR_LAYOUT"
  fi
  if ! herdr-app do layout.switch "{\"name\":\"$target\"}" >/dev/null; then
    warn "herdr could not switch away from $shown: keeping the herdr files"
    return 1
  fi
  # layout.switch answers ok even when it didn't switch, so ask what's showing.
  shown="$(herdr_window_layout)"
  if [[ "$shown" != "$target" ]]; then
    warn "herdr still shows $shown, not $target: keeping the herdr files"
    return 1
  fi
  info "switched herdr to $target"
}

# Whether everything the layout depends on is there, built from the right herdr.
herdr_all_built() {
  local spec _shipped clone patch
  [[ -f "$HERDR_HOME/layouts/$HERDR_LAYOUT.json" ]] || return 1
  if herdr_chosen git; then
    [[ -f "$HERDR_CHANGES_JS" ]] || return 1
    changes_outdated >/dev/null && return 1
  fi
  layout_outdated >/dev/null && return 1
  for spec in "${HERDR_MOD_CLONES[@]}"; do
    read -r _shipped clone patch <<<"$spec"
    [[ -d "$HERDR_HOME/mods/$clone" ]] || return 1
    mod_clone_outdated "$clone" "$patch" >/dev/null && return 1
  done
  return 0
}

# Run herdr's official installer for this platform.
run_herdr_installer() {
  local script status=0
  if is_windows; then
    powershell -c "irm $HERDR_INSTALLER_PS1 | iex" </dev/null
    return
  fi
  require curl "herdr installer" || return 1
  # Not piped into sh: a download cut short must not run as half a script.
  script="$(mktemp)"
  if curl -fsSL -o "$script" "$HERDR_INSTALLER_SH"; then
    sh "$script" </dev/null || status=$?
  else
    status=$?
  fi
  rm -f "$script"
  return "$status"
}

# The latest herdr release, read from the manifest its installer reads. Empty if
# unreachable. Read with sed as the installer does: the manifest is flat enough.
herdr_latest_version() {
  command -v curl >/dev/null 2>&1 || return 0
  curl -fsSL "$HERDR_LATEST_JSON" 2>/dev/null | tr -d '\n ' | sed -n 's/^{"version":"\([^"]*\)".*/\1/p'
}

# Move herdr to its latest release, unless it's there already. An open window keeps
# running the old one, and the builds follow it (see outdated): they move to the
# new release on the first update after the window restarts.
update_herdr_app() {
  local current latest
  current="$(herdr_version)"
  latest="$(herdr_latest_version)"
  if [[ -z "$latest" ]]; then
    warn "could not look up herdr's latest release, keeping $current"
    return 0
  fi
  if [[ "$latest" == "$current" ]]; then
    info "herdr $current is the latest"
    return 0
  fi
  if ((DRY_RUN)); then
    info "[dry-run] would update herdr $current to $latest"
    return 0
  fi
  if run_herdr_installer; then
    info "updated herdr $current to $(herdr_version): restart its window to run it"
  else
    warn "could not update herdr, keeping $current"
  fi
}

# "<library herdr opens> <apt packages>"
HERDR_LIBRARIES=(
  "libxkbcommon.so.0 libxkbcommon0"
  "libxkbcommon-x11.so.0 libxkbcommon-x11-0"
  "libvulkan.so.1 libvulkan1 mesa-vulkan-drivers"
)

# A desktop has these; a fresh WSL or server install may not.
install_herdr_libraries() {
  [[ "$(uname -s)" == Linux ]] || return 0
  local known spec library packages missing=()
  # Debian leaves /sbin off a user's PATH.
  known="$(PATH="$PATH:/usr/sbin:/sbin" ldconfig -p 2>/dev/null)" || return 0
  for spec in "${HERDR_LIBRARIES[@]}"; do
    read -r library packages <<<"$spec"
    # shellcheck disable=SC2206  # a list of package names
    grep -qF "$library " <<<"$known" || missing+=($packages)
  done
  if ((${#missing[@]})); then
    apt_install_or_remind "the herdr window" "${missing[@]}"
  fi
}

# Make herdr-app available to the rest of the run, installing it if it's missing,
# and on update moving it to its latest release. Returns 1 if installing fails.
# The installer's folders may not be on this shell's PATH.
install_herdr_app() {
  PATH="$PATH:$HOME/.local/bin"
  if [[ -n "${LOCALAPPDATA:-}" ]] && command -v cygpath >/dev/null 2>&1; then
    PATH="$PATH:$(cygpath -u "$LOCALAPPDATA")/Programs/herdr-app"
  fi
  if command -v herdr-app >/dev/null 2>&1; then
    ((UPDATE)) && update_herdr_app
    return 0
  fi
  if ((DRY_RUN)); then
    if is_windows; then
      info "[dry-run] would install herdr from $HERDR_INSTALLER_PS1"
    else
      info "[dry-run] would install herdr from $HERDR_INSTALLER_SH"
    fi
    return 0
  fi
  if run_herdr_installer && command -v herdr-app >/dev/null 2>&1; then
    info "installed herdr $(herdr_version)"
    return 0
  fi
  warn "could not install herdr: skipping the herdr step"
  return 1
}

GH_APT_URL="https://cli.github.com/packages"
GH_APT_KEYRING="/etc/apt/keyrings/githubcli-archive-keyring.gpg"
GH_APT_LIST="/etc/apt/sources.list.d/github-cli.list"

# Whether gh has the `label` command `factory init` uses. Ubuntu 22.04's doesn't.
gh_is_recent() {
  local state code=0
  state="$(mktemp -d)"
  XDG_STATE_HOME="$state" gh label --help >/dev/null 2>&1 || code=$?
  rm -rf "$state"
  return "$code"
}

# GitHub's own apt repository, as Ubuntu 22.04's gh dates from 2022.
add_gh_apt_repository() {
  if ((DRY_RUN)); then
    info "[dry-run] would add $GH_APT_URL to apt"
    return 0
  fi
  require curl "GitHub's apt repository" || return 1
  local dir status=0
  dir="$(mktemp -d)"
  printf 'deb [arch=%s signed-by=%s] %s stable main\n' "$(dpkg --print-architecture)" "$GH_APT_KEYRING" "$GH_APT_URL" >"$dir/list"
  {
    curl -fsSL -o "$dir/keyring" "$GH_APT_URL/${GH_APT_KEYRING##*/}" &&
      sudo -n install -D -m 644 "$dir/keyring" "$GH_APT_KEYRING" &&
      sudo -n install -D -m 644 "$dir/list" "$GH_APT_LIST"
  } </dev/null || status=$?
  rm -rf "$dir"
  return "$status"
}

# Install gh with the first tool that can do it without a prompt. A machine with
# none still gets the panel: its PR sections say how to fix it.
install_gh() {
  if command -v gh >/dev/null 2>&1; then
    gh_is_recent && return 0
    if ! apt_needs_no_password; then
      warn "this gh is too old for \`factory init\`: install a newer one from https://cli.github.com"
      return 0
    fi
  fi
  local status=0
  if command -v brew >/dev/null 2>&1; then
    run brew install gh </dev/null || status=$?
  elif command -v winget >/dev/null 2>&1; then
    run winget install --id GitHub.cli --exact --silent --accept-package-agreements --accept-source-agreements </dev/null || status=$?
  elif apt_needs_no_password; then
    add_gh_apt_repository || warn "could not add GitHub's apt repository: installing the distribution's gh"
    apt_install gh || status=$?
  else
    info "gh not installed: no way to install it here without a prompt"
    return 0
  fi
  if ((status != 0)); then
    warn "could not install gh"
  fi
}

# Whether the files herdr ships, which everything is built from, are there.
herdr_shipped_present() {
  local spec shipped _clone _patch
  [[ -f "$HERDR_HOME/mods/changes/main.js" && -f "$HERDR_HOME/layouts/$HERDR_LAYOUT_SHIPPED.json" ]] || return 1
  for spec in "${HERDR_MOD_CLONES[@]}"; do
    read -r shipped _clone _patch <<<"$spec"
    [[ -f "$HERDR_HOME/mods/$shipped/main.js" ]] || return 1
  done
}

# Ask the window for its status. Returns 0 if it answers, or the failure's code:
# HERDR_STATUS_STUCK if it didn't answer in time. status blocks while the app
# starts, and macOS has no `timeout` command.
herdr_status() {
  local pid checks=0 max_checks=$((HERDR_STATUS_CALL_SECS * 10))
  herdr-app status >/dev/null 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if ((checks >= max_checks)); then
      kill "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
      return "$HERDR_STATUS_STUCK"
    fi
    checks=$((checks + 1))
    sleep 0.1
  done
  wait "$pid"
}

# Make sure a window is answering, starting one unless one is already there but
# slow. Returns 1 if none answers in time. Starts nothing on a dry run.
herdr_window_ready() {
  local code=0 window_log="" deadline window_pid=""
  herdr_status || code=$?
  if ((code == 0)); then
    return 0
  fi
  if ((DRY_RUN)); then
    info "[dry-run] would start herdr and poll herdr-app status for up to ${HERDR_WINDOW_WAIT_SECS}s"
    return 0
  fi
  if ((code != HERDR_STATUS_STUCK)); then
    window_log="$(mktemp)"
    info "starting herdr"
    nohup herdr-app >"$window_log" 2>&1 </dev/null &
    window_pid=$!
  fi
  deadline=$((SECONDS + HERDR_WINDOW_WAIT_SECS))
  until herdr_status; do
    if [[ -n "$window_pid" ]] && ! kill -0 "$window_pid" 2>/dev/null; then
      if ! wait "$window_pid"; then
        warn "herdr stopped while starting: $(tail -n 1 "$window_log")"
        warn "its output is in $window_log"
        return 1
      fi
      window_pid=""
    fi
    if ((SECONDS >= deadline)); then
      warn "herdr didn't answer within ${HERDR_WINDOW_WAIT_SECS}s: open it and re-run install to finish the herdr panels"
      if [[ -n "$window_log" ]]; then
        warn "its output is in $window_log"
      fi
      return 1
    fi
    sleep 0.2
  done
  if [[ -n "$window_log" ]]; then
    rm -f "$window_log" || true
  fi
}

# What a dry run can say before herdr has shipped anything to check patches against.
preview_first_build() {
  local spec shipped clone patch
  info "[dry-run] herdr's shipped files aren't there yet, so the patches can't be checked"
  if herdr_chosen git; then
    info "[dry-run] would generate $HERDR_CHANGES_JS"
  fi
  for spec in "${HERDR_MOD_CLONES[@]}"; do
    read -r shipped clone patch <<<"$spec"
    run herdr-app do mod.clone "{\"name\":\"$shipped\",\"as\":\"$clone\"}"
    info "[dry-run] would apply herdr/patches/$patch to $HERDR_HOME/mods/$clone"
  done
  run herdr-app do layout.clone "{\"name\":\"$HERDR_LAYOUT_SHIPPED\",\"as\":\"$HERDR_LAYOUT\"}"
  info "[dry-run] would apply ${HERDR_LAYOUT_EDIT#"$REPO_DIR"/} to $HERDR_HOME/layouts/$HERDR_LAYOUT.json"
  run herdr-app do layout.switch "{\"name\":\"$HERDR_LAYOUT\"}"
}

# The last thing a run says: the one step install can't do for the person. Only
# when this machine gets the panel, the only thing here that needs gh.
remind_gh_sign_in() {
  ((HERDR_PANEL_WANTED)) || return 0
  if ! command -v gh >/dev/null 2>&1; then
    if ((DRY_RUN)); then
      info "[dry-run] once gh is installed, run \`gh auth login\`"
    else
      warn "for the PR sections, install gh (https://cli.github.com), then run \`gh auth login\`"
    fi
  elif ! gh_signed_in; then
    warn "for the PR sections, run \`gh auth login\`"
  fi
}

# Any gh call records a device id in its state folder, and a dry run leaves the
# home alone, so that folder goes somewhere temporary for the check.
gh_signed_in() {
  ((DRY_RUN)) || { gh auth status >/dev/null 2>&1; return; }
  local state code
  state="$(mktemp -d)"
  XDG_STATE_HOME="$state" gh auth status >/dev/null 2>&1
  code=$?
  rm -rf "$state"
  return "$code"
}

# Build whatever is missing and, on an update, rebuild whatever an older herdr
# built, then show the layout. Stays on the current layout if a piece can't be
# built and has no earlier build; a piece with an earlier build keeps it.
install_herdr() {
  if ! agent_app_is herdr; then
    log "Herdr: skipped, $AGENT_APP is the chosen app (--app herdr to switch)"
    return 0
  fi
  if herdr_has_no_display; then
    log "Herdr: skipped, no DISPLAY or WAYLAND_DISPLAY"
    return 0
  fi
  log "Herdr ($HERDR_HOME)"
  install_herdr_libraries
  install_herdr_app || return 0
  require_python "herdr step" || return 0
  choose_herdr_features
  if herdr_chosen git; then
    HERDR_PANEL_WANTED=1
    install_gh
  fi

  link_herdr_mods
  copy_herdr_mod_icons
  sync_automations
  install_herdr_layout
  # herdr writes keys.json on its first launch, which the layout step may be.
  install_herdr_keys
  sync_herdr_chat
  sync_claude_usage
}

install_herdr_layout() {
  if ! herdr_wants_panel; then
    info "no panel chosen: the layout stays as it is"
    return 0
  fi
  require patch "herdr panels" || return 0

  local ready=1 spec shipped clone patch
  # Generating the Changes code needs herdr's files but no window.
  if herdr_chosen git && [[ ! -f "$HERDR_CHANGES_JS" && -f "$HERDR_HOME/mods/changes/main.js" ]] && command -v herdr-app >/dev/null 2>&1; then
    build_changes || ready=0
  fi
  if herdr_all_built && herdr_shipped_present && [[ "$(herdr_shown_layout)" == "$HERDR_LAYOUT" ]]; then
    info "$HERDR_LAYOUT is active"
    return 0
  fi

  # Everything below goes through the open window, and herdr writes its shipped
  # files on first launch: by the time status answers, they're there.
  herdr_window_ready || return 0
  if ((DRY_RUN)) && { ! command -v herdr-app >/dev/null 2>&1 || ! herdr_shipped_present; }; then
    preview_first_build
    return 0
  fi
  if herdr_chosen git && ((ready && !DRY_RUN)) && [[ ! -f "$HERDR_CHANGES_JS" ]]; then
    build_changes || ready=0
  fi

  # Shipped files are only this version's once its window has started, so this
  # waits for the window even though it doesn't go through it.
  if herdr_chosen git && changes_outdated; then
    build_changes || true
  fi
  for spec in "${HERDR_MOD_CLONES[@]}"; do
    read -r shipped clone patch <<<"$spec"
    if [[ ! -d "$HERDR_HOME/mods/$clone" ]] || mod_clone_outdated "$clone" "$patch"; then
      build_mod_clone "$shipped" "$clone" "$patch" || [[ -d "$HERDR_HOME/mods/$clone" ]] || ready=0
    fi
  done
  if ((!ready)); then
    return 0
  fi
  if [[ ! -f "$HERDR_HOME/layouts/$HERDR_LAYOUT.json" ]] || layout_outdated; then
    build_layout || [[ -f "$HERDR_HOME/layouts/$HERDR_LAYOUT.json" ]] || return 0
  fi
  if [[ "$(herdr_shown_layout)" != "$HERDR_LAYOUT" ]]; then
    run herdr-app do layout.switch "{\"name\":\"$HERDR_LAYOUT\"}"
  fi
  if ((DRY_RUN)); then
    return 0
  fi
  # layout.switch answers ok even when it didn't switch, so ask what's showing.
  local shown
  shown="$(herdr_window_layout)"
  if [[ "$shown" == "$HERDR_LAYOUT" ]]; then
    info "$HERDR_LAYOUT is active"
  else
    warn "herdr still shows $shown, not $HERDR_LAYOUT"
  fi
}
