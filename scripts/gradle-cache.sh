#!/usr/bin/env bash
# Works out the Gradle cache for the build: the step outputs key, restore-key (the fallback prefix), path (the Gradle
# home's folders, one per line) and save (true only on a warm run outside a pull request).
# The key holds the runner's OS, the Invarn CLI version (an app built by another version is built differently, so its
# cache is never used) and a hash of the Gradle wrapper and build files in the build's directory. The fallback prefix
# stops at the CLI version: a changed build file still starts from the last cache of the same CLI version.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=SCRIPTDIR/lib.sh
. "$here/lib.sh"

build_dir="${INVARN_DIR:-.}"
if [ ! -d "$build_dir" ]; then
  echo "::error title=Invarn replay::The dir input \"$build_dir\" is not a folder in the checkout."
  exit 1
fi

sha256() {
  if command -v sha256sum > /dev/null 2>&1; then sha256sum; else shasum -a 256; fi
}

# The wrapper properties, every *.gradle* file (build.gradle, build.gradle.kts, settings.gradle.kts, ...) and the
# version catalogue, outside build output and Gradle's own folders, in a fixed order.
build_files() {
  (
    cd "$build_dir"
    find . \( -name build -o -name .gradle -o -name .git -o -name node_modules \) -prune -o -type f \
      \( -name '*.gradle*' -o -path ./gradle/wrapper/gradle-wrapper.properties -o -path ./gradle/libs.versions.toml \) \
      -print | LC_ALL=C sort
  )
}

files="$(build_files)"
if [ -n "$files" ]; then
  hash="$(cd "$build_dir" && while IFS= read -r f; do printf '%s  %s\n' "$(sha256 < "$f" | cut -c1-64)" "$f"; done <<< "$files" | sha256 | cut -c1-64)"
else
  hash=none
fi

prefix="invarn-gradle-${RUNNER_OS:-$(uname -s)}-${INVARN_CLI_VERSION:?cli-version is empty}-"
key="${prefix}${hash}"
gradle_home="${GRADLE_USER_HOME:-$HOME/.gradle}"

set_output key "$key"
set_output restore-key "$prefix"
set_output_lines path << EOF
$gradle_home/caches/modules-2
!$gradle_home/caches/modules-2/*.lock
!$gradle_home/caches/modules-2/gc.properties
$gradle_home/caches/transforms-*
$gradle_home/caches/jars-*
$gradle_home/caches/build-cache-1
$gradle_home/wrapper/dists
EOF

count="$(printf '%s' "$files" | grep -c . || true)"
echo "Gradle cache key: $key (from $count build files in ${build_dir})"

save=false
if [ "${INVARN_WARM:-false}" = true ]; then
  event="${GITHUB_EVENT_NAME:-}"
  branch="${GITHUB_REF_NAME:-}"
  default="${INVARN_DEFAULT_BRANCH:-}"
  case "$event" in
    pull_request | pull_request_target)
      echo "::warning title=Invarn replay::A warm run on a pull request does not save the Gradle cache: run it on pushes to the default branch instead."
      ;;
    *)
      save=true
      if [ -n "$default" ] && [ "$branch" != "$default" ]; then
        echo "::notice title=Invarn replay::Warm run on ${branch:-this ref}, not on the default branch ${default}: the Gradle cache it saves is used only by runs on ${branch:-this ref} and pull requests into it. Run it on ${default} to speed up pull requests into ${default}."
      else
        echo "Warm run on ${branch:-the default branch}: the Gradle cache is saved after the build, and pull requests into it start from it."
      fi
      ;;
  esac
  if [ "$save" = true ]; then
    echo "This Gradle cache is saved for Invarn CLI ${INVARN_CLI_VERSION}: pull request workflows use it only when they run the same cli-version (or when both workflows leave cli-version unset)."
  fi
fi
set_output save "$save"
