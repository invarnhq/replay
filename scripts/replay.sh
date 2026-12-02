#!/usr/bin/env bash
# Replays what Invarn selects for this pull request on the booted emulator, with the app built for capture.
# The Invarn CLI's exit code: 0 passed, 1 failed (fails the step), 2 nothing was judged (for example the device was not
# ready): the step stays green, and the "Invarn replay" check on the pull request says why.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=SCRIPTDIR/lib.sh
. "$here/lib.sh"

set +e
invarn capture replay --pull-request --project "$INVARN_PROJECT" --app "${INVARN_APK:?no app to replay}"
code=$?
set -e

case "$code" in
  0)
    set_output result passed
    ;;
  1)
    set_output result failed
    echo "::error title=Invarn replay::A flow failed. The \"Invarn replay\" check on the pull request lists it."
    exit 1
    ;;
  2)
    set_output result neutral
    echo "::notice title=Invarn replay::Nothing was judged, so the job stays green. The \"Invarn replay\" check on the pull request says why."
    ;;
  *)
    echo "::error title=Invarn replay::The Invarn CLI stopped with exit code $code."
    exit "$code"
    ;;
esac
