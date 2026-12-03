#!/usr/bin/env bash
# Runs on a pull request run with the Gradle cache on, when the restore found nothing: no cache for this CLI version,
# not even one saved for other build files (the fallback prefix stops at the CLI version). The app was then built from
# scratch, which takes minutes longer, so the run says so as a warning and names what to check.
set -euo pipefail

version="${INVARN_CLI_VERSION:?cli-version is empty}"
echo "::warning title=Invarn replay: no Gradle cache::No Gradle cache was found for Invarn CLI ${version} and these build files, so the app was built from scratch, which takes several minutes longer. The cache is saved by a warm run (warm: true) on pushes to the default branch. Check that a warm workflow exists, that it has run since the build files last changed, and that it uses the same cli-version as this workflow, ${version} (or that both leave cli-version unset, to use the action's default)."
