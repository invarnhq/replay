#!/usr/bin/env bash
# Boots one Android emulator with no window, drawn in software (a hosted runner has no graphics card), and waits for
# its boot to complete. It first waits for the emulator's download (emulator-download.sh), started before the build.
# The replay lets a just-booted emulator settle before the app starts; nothing waits for that here.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

API=34
DEVICE=pixel_8
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [ -z "$SDK" ] || [ ! -x "$SDK/cmdline-tools/latest/bin/sdkmanager" ]; then
  echo "::error title=Invarn replay::No Android SDK on this runner (ANDROID_HOME). Run this action on ubuntu-latest."
  exit 1
fi
if [ ! -e /dev/kvm ]; then
  echo "::error title=Invarn replay::This runner has no KVM, so it cannot run an Android emulator. Run this action on ubuntu-latest."
  exit 1
fi

# Let the emulator use KVM.
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules > /dev/null
sudo udevadm control --reload-rules
sudo udevadm trigger --name-match=kvm

export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
mkdir -p "$ANDROID_AVD_HOME"
IMG="system-images;android-${API};google_apis;x86_64"
log="${RUNNER_TEMP:-/tmp}/invarn-replay/emulator.log"
mkdir -p "$(dirname "$log")"

# The system image, the emulator and platform-tools: downloaded while the app built, or here when that never started.
"$here/emulator-download.sh" wait
echo no | "$SDK/cmdline-tools/latest/bin/avdmanager" create avd -n invarn -k "$IMG" -d "$DEVICE" --force > /dev/null
nohup "$SDK/emulator/emulator" -avd invarn -no-window -no-audio -no-boot-anim -no-snapshot \
  -gpu swiftshader_indirect -memory 3072 > "$log" 2>&1 &

adb="$SDK/platform-tools/adb"
if ! timeout 180 "$adb" wait-for-device; then
  echo "::error title=Invarn replay::The emulator did not come up within 3 minutes."
  tail -40 "$log" || true
  exit 1
fi
booted() { [ "$("$adb" shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = "1" ]; }
for _ in $(seq 1 240); do
  if booted; then break; fi
  sleep 2
done
if ! booted; then
  echo "::error title=Invarn replay::The emulator did not finish booting within 8 minutes."
  tail -40 "$log" || true
  exit 1
fi
"$adb" devices
