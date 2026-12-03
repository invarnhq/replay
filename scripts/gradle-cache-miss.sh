#!/usr/bin/env bash
# Runs on a pull request run with the Gradle cache on, when the restore found nothing. The fallback prefix stops at the
# CLI version, so this means no cache at all was saved for this CLI version (changed build files alone never cause it:
# the last cache of the same version is restored instead). The app was then built from scratch, which takes minutes
# longer, so the run says so as a warning and names the causes: the warm workflow runs another CLI version, no warm
# run has finished yet with this one, or GitHub removed the cache after 7 days unused.
set -euo pipefail

version="${INVARN_CLI_VERSION:?cli-version is empty}"
echo "::warning title=Invarn replay: no Gradle cache::No Gradle cache was found for Invarn CLI ${version}, so the app was built from scratch, which takes several minutes longer. The cache is saved by a warm run (warm: true) on pushes to the default branch. This happens when: the warm workflow runs a different cli-version, or sets none while this workflow sets one (use the same cli-version in both, or leave it unset in both); no warm run has finished yet with CLI ${version}, for example just after a version change or the first set-up (a push to the default branch fixes it); or GitHub removed the cache because it was not used for 7 days."
