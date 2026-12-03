# Shared by the step scripts. Sourced, never run.
# shellcheck shell=bash

# The Invarn CLI at the pinned version. The token reaches it as INVARN_TOKEN from the step's env, never as an argument.
invarn() {
  npx -y "@invarn/cli@${INVARN_CLI_VERSION:?cli-version is empty}" "$@"
}

# One step output (name=value), when the step has an output file.
set_output() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    printf '%s=%s\n' "$1" "$2" >> "$GITHUB_OUTPUT"
  fi
}

# A folder for this run's own files, outside the checkout.
work_dir() {
  local dir="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/invarn-replay"
  mkdir -p "$dir"
  printf '%s\n' "$dir"
}

# A step output of several lines (name, then the lines on stdin), when the step has an output file.
set_output_lines() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    local eof="INVARN_EOF_$RANDOM$RANDOM"
    { printf '%s<<%s\n' "$1" "$eof"; cat; printf '%s\n' "$eof"; } >> "$GITHUB_OUTPUT"
  else
    cat > /dev/null
  fi
}
