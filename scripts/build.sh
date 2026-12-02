#!/usr/bin/env bash
# Builds the app for capture with the Invarn CLI and sets the step output apk (its path), empty when nothing was built.
# The app's own build failing (exit 1) fails the step, and so does a build the CLI refuses (exit 2, for example a
# variant that cannot be captured), with the CLI's reason. Only an iOS checkout (refused: platform) stays green.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=SCRIPTDIR/lib.sh
. "$here/lib.sh"

dir="$(work_dir)"

if [ "$(uname -s)" = Linux ] && [ -n "${GITHUB_ACTIONS:-}" ]; then
  # Room on a hosted runner: the build, the emulator's system image and the emulator share one machine.
  free_gb="$(df --output=avail -BG / | tail -1 | tr -dc '0-9')"
  if [ -n "$free_gb" ] && [ "$free_gb" -lt 20 ]; then
    echo "Making disk room (${free_gb} GB free)"
    sudo rm -rf /usr/share/dotnet /opt/ghc /usr/local/.ghcup /opt/hostedtoolcache/CodeQL /usr/local/share/boost /usr/share/swift || true
  fi
  # A 7 GB runner fits the Gradle build with extra swap and capped Gradle and Kotlin heaps (below).
  if [ ! -e /mnt/invarn-swap ]; then
    { sudo fallocate -l 5G /mnt/invarn-swap && sudo chmod 600 /mnt/invarn-swap && sudo mkswap /mnt/invarn-swap > /dev/null && sudo swapon /mnt/invarn-swap; } || echo "No extra swap"
  fi
fi
# The heap caps go in the Gradle home's own gradle.properties, only when it has none: one already there is kept.
gradle_home="${GRADLE_USER_HOME:-$HOME/.gradle}"
if [ ! -e "$gradle_home/gradle.properties" ]; then
  mkdir -p "$gradle_home"
  printf '%s\n' 'org.gradle.jvmargs=-Dfile.encoding=UTF-8 -XX:+UseG1GC -Xmx4g' 'kotlin.daemon.jvmargs=-Xmx2g' > "$gradle_home/gradle.properties"
fi

args=(capture build --project "$INVARN_PROJECT" --out "$dir/app")
if [ -n "${INVARN_MODULE:-}" ]; then args+=(--module "$INVARN_MODULE"); fi
if [ -n "${INVARN_VARIANT:-}" ]; then args+=(--variant "$INVARN_VARIANT"); fi
if [ -n "${INVARN_DIR:-}" ]; then args+=(--dir "$INVARN_DIR"); fi

set +e
invarn "${args[@]}" | tee "$dir/build.log"
code=${PIPESTATUS[0]}
set -e

# On the runner, the Gradle and Kotlin daemons leave their memory to the emulator.
if [ "$(uname -s)" = Linux ] && [ -n "${GITHUB_ACTIONS:-}" ]; then
  pkill -U "$(id -u)" -f 'org.gradle.launcher.daemon' || true
  pkill -U "$(id -u)" -f 'KotlinCompileDaemon' || true
fi

case "$code" in
  0)
    set_output apk "$dir/app/app-capture.apk"
    ;;
  2)
    if grep -q '^refused: platform:' "$dir/build.log"; then
      echo "This is an iOS project. This action replays Android apps only, so nothing ran."
      exit 0
    fi
    reason="$(grep -m1 '^refused: ' "$dir/build.log" | sed 's/^refused: //' || true)"
    echo "::error title=Invarn replay::The app was not built for capture: ${reason:-the reason is in the log above}"
    exit 2
    ;;
  *)
    echo "::error title=Invarn replay::The app's build failed (exit code $code)."
    exit "$code"
    ;;
esac
