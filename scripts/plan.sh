#!/usr/bin/env bash
# Asks Invarn what this pull request replays, and sets the step outputs replay=true|false and build=true|false (the
# app is built: to replay it, or for a warm run, which only builds to fill the Gradle cache and never asks for a plan).
# Nothing to replay, an all-iOS plan, or a pull request without the token (forks get no secrets): replay=false, and the
# job stays green; Invarn posts the "Invarn replay" check neutral when nothing runs. A plan Invarn refuses (an unknown
# project, a token it does not accept) or an answer that cannot be read fails the step with the reason.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=SCRIPTDIR/lib.sh
. "$here/lib.sh"

if [ -z "${INVARN_TOKEN:-}" ]; then
  echo "::warning title=Invarn replay::No Invarn token, so nothing was replayed. Add the INVARN_TOKEN secret to the repository. Pull requests from forks get no secrets."
  set_output replay false
  set_output build false
  exit 0
fi
if ! [[ "${INVARN_PROJECT:-}" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "::error title=Invarn replay::The project input is the repository's owner/name, for example acme/login (\"${INVARN_PROJECT:-}\" given)."
  exit 1
fi

if [ "${INVARN_WARM:-false}" = true ]; then
  echo "Warm run: the app is built to fill the Gradle cache. Invarn is not asked for a plan, and nothing is replayed."
  set_output replay false
  set_output build true
  exit 0
fi

dir="$(work_dir)"
set +e
# the CLI's own replay=true|false line is not wanted: this script writes the step's outputs
GITHUB_OUTPUT='' invarn capture replay --pull-request --plan-only --project "$INVARN_PROJECT" --json > "$dir/plan.json"
code=$?
set -e
if [ "$code" -ne 0 ] && [ "$code" -ne 2 ]; then
  echo "::error title=Invarn replay::The Invarn CLI stopped with exit code $code before it answered."
  exit "$code"
fi

node "$here/read-plan.mjs" "$dir/plan.json" "$code" "$dir/plan.decided"
replay="$(sed -n 's/^replay=//p' "$dir/plan.decided")"
set_output replay "${replay:-false}"
set_output build "${replay:-false}"
if grep -qx 'fail=true' "$dir/plan.decided"; then
  exit 1
fi

# every flow to replay was recorded on iOS: Invarn is asked again for iOS, which posts the check neutral
if grep -qx 'ios=true' "$dir/plan.decided"; then
  GITHUB_OUTPUT='' invarn capture replay --pull-request --plan-only --project "$INVARN_PROJECT" --platform ios || true
fi
