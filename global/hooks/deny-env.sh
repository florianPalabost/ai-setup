#!/usr/bin/env bash
# PreToolUse hook: refuses a call that names a .env or .env.* file, in any
# folder, except .env.example. The deny rules in settings.json cover @-mentions,
# symlinks and searches of a whole folder; this covers what they can't: every
# .env.* outside the current folder, and Bash commands.
# Exit 2 refuses the call and shows stderr to Claude; exit 0 lets it through.

input="$(cat)"
[[ "$input" == *.env* ]] || exit 0

read -r -d '' program <<'PY'
import json, re, sys

REFUSED = 2
MESSAGE = (
    "Refused: this names a .env file ({}), and those hold secrets. "
    "Read .env.example for the keys. To use a value, pass it as an environment variable "
    "(KEY=value command), or ask the user to do the step that needs the file."
)

SHELLS = {"bash", "sh", "zsh", "dash", "ksh"}
INTERPRETER = re.compile(r"^(python|node|deno|bun|tsx|ruby|php|perl)[\d.]*$")
# Words in front of the program that runs.
PREFIXES = {"sudo", "env", "command", "builtin", "exec", "time", "nohup", "timeout", "xargs", "rtk", "proxy",
            "if", "then", "elif", "else", "while", "until", "do", "!", "{"}
# They print the name or facts about the file, never what is in it.
NAME_ONLY = {"ls", "test", "[", "[[", "stat", "echo", "printf", "find"}
GIT_NAME_ONLY = {"check-ignore", "ls-files", "status"}
# Their first argument is a pattern or a script, unless an option gives it.
PATTERN_FIRST = {"grep", "egrep", "fgrep", "rg", "ag", "ack", "sed", "awk", "gawk", "jq", "yq"}
PATTERN_OPTIONS = {"-e", "--regexp", "--expression"}
PATTERN_FILE_OPTION = re.compile(r"^(-[a-zA-Z]*f|--file|--from-file)$")
FILE_FILTER_OPTIONS = {"-g", "--glob", "--iglob", "--include"}
SEARCH_VALUE_OPTIONS = {"-A", "-B", "-C", "-m", "-t", "-T", "--type", "--max-count"}
# Options whose value is text or a file to leave out, not a file to open.
TEXT_OPTION = re.compile(r"^--(message|title|body|notes|description|grep|jq|exclude|exclude-dir|ignore)(=|$)")
GIT_TEXT_OPTION = re.compile(r"^-([a-zA-Z]*m|S|G)$")
GH_TEXT_OPTION = re.compile(r"^-[tbnq]$")

ENV_NAME = re.compile(r"^\.env(?![\w-])\S*$")
QUOTED_ENV_PATH = re.compile(r"""(['"`])(?:[^'"`\s]*[/\\])?(\.env(?![\w-])[^'"`\s]*)\1""")


class Refusal(Exception):
    pass


def is_env_name(name):
    return bool(ENV_NAME.match(name)) and name != ".env.example"


def check_path(text):
    """Refuses a path, or a word that holds one: FILE=.env, @.env, HEAD:.env, {.env,x}."""
    for piece in re.split(r"[=:@,]", text):
        if is_env_name(re.split(r"[/\\]", piece)[-1].lstrip("{(")):
            raise Refusal(text)


def check_code(text):
    for match in QUOTED_ENV_PATH.finditer(text):
        if is_env_name(match[2]):
            raise Refusal(match[2])


class Shell:
    """Reads a command line the way a shell splits it, and checks each simple
    command, those inside $(...), backticks and <(...) included."""

    def __init__(self, source):
        self.source, self.at = source, 0

    def peek(self, size=1):
        return self.source[self.at:self.at + size]

    def until(self, end):
        """The text up to end, which is consumed."""
        stop = self.source.find(end, self.at)
        stop = len(self.source) if stop < 0 else stop
        text = self.source[self.at:stop]
        self.at = stop + len(end)
        return text

    def substitution(self):
        """Consumes a $(...) or `...` at the cursor; None if there is none."""
        if self.peek(2) == "$(":
            self.at += 2
            self.run(")")
        elif self.peek() == "`":
            self.at += 1
            Shell(self.until("`")).run()
        else:
            return None
        return "$"

    def expanded(self, end=None):
        """Text in double quotes up to end, or an unquoted heredoc's body."""
        text = ""
        while self.at < len(self.source):
            if self.peek() == end:
                self.at += 1
                break
            if self.peek() == "\\":
                text += self.peek(2)[1:] if self.peek(2)[1:] in ('"', "\\", "$", "`") else self.peek(2)
                self.at += 2
                continue
            inner = self.substitution()
            if inner is None:
                inner = self.peek()
                self.at += 1
            text += inner
        return text

    def heredoc(self, delimiter, quoted):
        lines = []
        while self.at < len(self.source):
            line = self.until("\n")
            if line.strip("\t") == delimiter:
                break
            lines.append(line)
        body = "\n".join(lines)
        if not quoted:
            Shell(body).expanded()
        return body

    def word(self):
        """The word at the cursor, and whether any of it was quoted."""
        text, quoted = "", False
        while self.at < len(self.source):
            char = self.peek()
            inner = self.substitution()
            if inner is not None:
                text += inner
                continue
            if char.isspace() or char in ";&|()<>":
                break
            self.at += 1
            if char == "'":
                text, quoted = text + self.until("'"), True
            elif char == '"':
                text, quoted = text + self.expanded('"'), True
            elif char == "\\":
                text += self.peek().replace("\n", "")
                quoted = True
                self.at += 1
            else:
                text += char
        return text, quoted

    def run(self, end=None):
        words, inputs, pending, commands, line_start = [], [], [], [], 0

        def finish():
            if words:
                commands.append((list(words), list(inputs)))
            words.clear()
            inputs.clear()

        while self.at < len(self.source):
            char = self.peek()
            if char == end:
                self.at += 1
                break
            if char == "\n":
                self.at += 1
                finish()
                # `cat <<EOF | python3`: a body may reach any command of its line.
                bodies = [self.heredoc(delimiter, quoted) for delimiter, quoted in pending]
                for _, command_inputs in commands[line_start:]:
                    command_inputs.extend(bodies)
                pending.clear()
                line_start = len(commands)
            elif char.isspace():
                self.at += 1
            elif char == "#":
                self.until("\n")
                self.at -= 1
            elif char in "<>":
                self.redirect(inputs, pending)
            elif self.peek(2) == "&>":
                self.at += 1
            elif char in ";&|()":
                self.at += 1
                finish()
            else:
                words.append(self.word()[0])
        finish()
        feeds_xargs = any("xargs" in command_words for command_words, _ in commands)
        for command_words, command_inputs in commands:
            check_command(command_words, command_inputs, feeds_xargs)

    def redirect(self, inputs, pending):
        if self.peek(2) in ("<(", ">("):
            self.at += 2
            self.run(")")
            return
        operator = re.match(r"<<<|<<-?|[<>]+[&|]?", self.source[self.at:])[0]
        self.at += len(operator)
        while self.peek() in (" ", "\t"):
            self.at += 1
        target, quoted = self.word()
        if operator == "<<<":
            inputs.append(target)
        elif operator.startswith("<<"):
            pending.append((target, quoted))
        else:
            check_path(target)


def program_and_arguments(words):
    for index, word in enumerate(words):
        if word in PREFIXES or word.startswith("-") or re.match(r"^(\w+=|[\d.]+[smhd]?$)", word):
            check_path(word)
            continue
        check_path(word)
        return re.split(r"[/\\]", word)[-1], words[index + 1:]
    return "", []


def check_command(words, inputs, feeds_xargs):
    program, arguments = program_and_arguments(words)
    subcommand = ""
    if program == "git":
        rest = iter(arguments)
        for word in rest:
            if word in ("-C", "-c"):
                next(rest, None)
            elif not word.startswith("-"):
                subcommand = word
                break

    runs_others = feeds_xargs or any(word in ("-exec", "-execdir", "-ok", "-okdir") for word in arguments)
    if (program in NAME_ONLY or subcommand in GIT_NAME_ONLY) and not runs_others:
        return

    if program in PATTERN_FIRST or subcommand == "grep":
        check_search(arguments[arguments.index("grep") + 1:] if subcommand else arguments)
        return

    names = [re.split(r"[/\\]", word)[-1] for word in words]
    shell = any(name in SHELLS for name in names) or program in ("eval", "ssh")
    interpreter = any(INTERPRETER.match(name) for name in names)
    for text in inputs + arguments:
        if shell:
            Shell(text).run()
        if interpreter:
            check_code(text)

    rest = iter(arguments)
    for word in rest:
        option = TEXT_OPTION.match(word)
        if option:
            if option[2] != "=":
                next(rest, None)
        elif (program == "git" and GIT_TEXT_OPTION.match(word)) or (program == "gh" and GH_TEXT_OPTION.match(word)):
            next(rest, None)
        else:
            check_path(word)


def check_search(arguments):
    pattern_given = any(word in PATTERN_OPTIONS or PATTERN_FILE_OPTION.match(word) for word in arguments)
    rest = iter(arguments)
    for word in rest:
        option = TEXT_OPTION.match(word)
        if word in PATTERN_OPTIONS or word in SEARCH_VALUE_OPTIONS or (option and option[2] != "="):
            next(rest, None)
        elif word in FILE_FILTER_OPTIONS:
            check_path(next(rest, ""))
        elif option:
            continue
        elif word.startswith("-") or pattern_given:
            check_path(word)
        else:
            pattern_given = True


tool_input = json.load(sys.stdin).get("tool_input", {})
try:
    for key in ("file_path", "path", "glob"):
        check_path(tool_input.get(key) or "")
    Shell(tool_input.get("command") or "").run()
except Refusal as refusal:
    print(MESSAGE.format(refusal), file=sys.stderr)
    sys.exit(REFUSED)
PY

# Windows puts a Store stub named python3 on PATH, which only fails.
for python in python3 python; do
  if "$python" -c '' >/dev/null 2>&1; then
    printf '%s' "$input" | PYTHONUTF8=1 "$python" -c "$program"
    exit
  fi
done
echo "deny-env.sh needs Python 3: .env files named in commands aren't checked" >&2
exit 1
