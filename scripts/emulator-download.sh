#!/usr/bin/env bash
# Downloads the Android emulator, its system image and platform-tools with the SDK's sdkmanager.
#   emulator-download.sh start   starts the download in the background, so it runs while the app builds
#   emulator-download.sh wait    waits for it to finish (runs it here when it was never started); exits 1 with the
#                                download's own reason when it failed
# Steps of a composite action are separate shells, so the background download is detached from the step that starts
# it and leaves its log and exit code in files the waiting step reads. It runs at low CPU and disk priority, with a
# small Java heap, so it does not starve the build on the runner.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=SCRIPTDIR/lib.sh
. "$here/lib.sh"

API=34
IMG="system-images;android-${API};google_apis;x86_64"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
sdkmanager="$SDK/cmdline-tools/latest/bin/sdkmanager"

dir="$(work_dir)"
log="$dir/emulator-download.log"
status="$dir/emulator-download.status"
pidfile="$dir/emulator-download.pid"

# The download itself: its output goes to the log, its exit code to the status file (written whole, then renamed).
download() {
  local code=0
  # sdkmanager is a Java program: a small heap leaves the runner's memory to the build
  export SDKMANAGER_OPTS="${SDKMANAGER_OPTS:--Xmx512m}"
  (yes || true) | "$sdkmanager" --install "$IMG" "emulator" "platform-tools" >> "$log" 2>&1 || code=$?
  printf '%s\n' "$code" > "$status.tmp"
  mv "$status.tmp" "$status"
  return "$code"
}

# The download's own reason for failing: its last Error line, else its last warning or exception, else its last line.
reason() {
  local line
  line="$(tr '\r' '\n' < "$log" | grep -E '^[[:space:]]*Error' | tail -1 || true)"
  if [ -z "$line" ]; then line="$(tr '\r' '\n' < "$log" | grep -E '^[[:space:]]*Warning|Exception|No space left' | tail -1 || true)"; fi
  if [ -z "$line" ]; then line="$(tr '\r' '\n' < "$log" | grep -v '^[[:space:]]*$' | tail -1 || true)"; fi
  printf '%s\n' "${line:-sdkmanager gave no reason}" | sed 's/^[[:space:]]*//'
}

fail() {
  echo "::error title=Invarn replay::The Android emulator could not be downloaded: $1"
  if [ -s "$log" ]; then
    echo "The download's last lines:"
    tr '\r' '\n' < "$log" | grep -v '^[[:space:]]*$' | tail -20 || true
  fi
  exit 1
}

case "${1:-}" in
  start)
    if [ ! -x "$sdkmanager" ]; then
      # nothing to start: the boot step says that the runner has no Android SDK
      exit 0
    fi
    rm -f "$status" "$status.tmp" "$pidfile"
    : > "$log"
    low=()
    if command -v ionice > /dev/null 2>&1; then low+=(ionice -c 2 -n 7); fi
    low+=(nice -n 19)
    detach=(nohup)
    if command -v setsid > /dev/null 2>&1; then detach=(setsid nohup); fi
    "${detach[@]}" "${low[@]}" bash "${BASH_SOURCE[0]}" run < /dev/null >> "$log" 2>&1 &
    printf '%s\n' "$!" > "$pidfile"
    echo "Downloading the Android emulator in the background while the app builds."
    ;;
  run)
    download || true
    ;;
  wait)
    if [ ! -e "$pidfile" ] && [ ! -e "$status" ]; then
      # never started: download here
      : > "$log"
      echo "Downloading the Android emulator."
      download || true
    else
      limit="${INVARN_DOWNLOAD_WAIT_S:-1200}"
      waited=0
      said=false
      while [ ! -e "$status" ]; do
        pid="$(cat "$pidfile" 2> /dev/null || true)"
        if [ -n "$pid" ] && ! kill -0 "$pid" 2> /dev/null && [ ! -e "$status" ]; then
          fail "the download stopped without an exit code (it may have run out of memory)."
        fi
        if [ "$waited" -ge "$limit" ]; then
          fail "it did not finish within $((limit / 60)) minutes."
        fi
        if [ "$said" = false ]; then
          echo "Waiting for the Android emulator download to finish."
          said=true
        fi
        sleep 1
        waited=$((waited + 1))
      done
      if [ "$said" = true ]; then echo "The download finished after a further ${waited} s."; fi
    fi
    code="$(cat "$status")"
    if [ "$code" != 0 ]; then
      fail "$(reason) (sdkmanager exit code $code)"
    fi
    echo "The Android emulator is downloaded."
    ;;
  *)
    echo "Usage: emulator-download.sh start|wait" >&2
    exit 64
    ;;
esac
