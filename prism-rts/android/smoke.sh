#!/usr/bin/env bash
# Runs only on a disposable GitHub-hosted Linux runner.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true ]]
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
export ANDROID_SERIAL=emulator-5554
export ANDROID_USER_HOME="$RUNNER_TEMP/android-user"
export ANDROID_EMULATOR_HOME="$ANDROID_USER_HOME"
export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
mkdir -p "$ANDROID_AVD_HOME"
image='system-images;android-35;default;x86_64'
sdkmanager "emulator" "$image" > "$RUNNER_TEMP/sdkmanager.log"
echo no | avdmanager create avd -n prism -k "$image" -p "$ANDROID_AVD_HOME/prism.avd"
test -f "$ANDROID_AVD_HOME/prism.avd/config.ini"
if [[ ! -f "$ANDROID_AVD_HOME/prism.ini" ]]; then
  printf 'avd.ini.encoding=UTF-8\npath=%s/prism.avd\ntarget=android-35\n' "$ANDROID_AVD_HOME" > "$ANDROID_AVD_HOME/prism.ini"
fi
emulator -list-avds | grep -Fx prism
adb start-server
emulator -avd prism -port 5554 -no-window -no-audio -no-snapshot -no-boot-anim \
  -gpu swiftshader -accel on -skin 1280x800 -camera-back none -camera-front none \
  > "$RUNNER_TEMP/emulator.log" 2>&1 &
pid=$!
finish() {
  if (( $? )); then
    tail -30 "$RUNNER_TEMP/emulator.log"
    timeout 6 adb logcat -d -s chromium AndroidRuntime ActivityTaskManager | tail -40 || true
  fi
  kill "$pid" 2>/dev/null || true
}
trap finish EXIT
deadline=$((SECONDS + 180))
while [[ "$(timeout 5 adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)" != 1 ]]; do
  kill -0 "$pid" && (( SECONDS < deadline )) || exit 1
  sleep 2
done
adb shell wm density 160
adb shell wm dismiss-keyguard
adb shell settings put secure immersive_mode_confirmations confirmed
apk=(android/out/*.apk)
package=$("$ANDROID_HOME/build-tools/35.0.0/aapt2" dump packagename "${apk[0]}")
adb install -r "${apk[0]}"
adb shell am start -W -n "$package/com.miruo.prismrts.MainActivity"

# Check WebView content, not just the Android splash screen or activity process.
python3 - <<'PY'
import re, subprocess, time, xml.etree.ElementTree as ET

def adb(*args):
    return subprocess.check_output(['adb', 'shell', *args], timeout=20)

def check(label, tap=False):
    for _ in range(5):
        time.sleep(2)
        adb('uiautomator', 'dump', '/data/local/tmp/window.xml')
        xml = adb('cat', '/data/local/tmp/window.xml').decode()
        if '<hierarchy' not in xml: continue
        tree = ET.fromstring(xml)
        for node in tree.iter('node'):
            if label not in node.get('text', '') + node.get('content-desc', ''): continue
            print('找到', label, node.get('bounds'))
            if tap:
                x, y, right, bottom = map(int, re.findall(r'-?\d+', node.get('bounds')))
                adb('input', 'tap', str((x + right) // 2), str((y + bottom) // 2))
            return
    print(xml[:2000])
    raise SystemExit('未找到控件 ' + label)

check('开始作战', True)
check('作战中')
check('数值实验室', True)
check('返回战场')
adb('input', 'keyevent', 'BACK')
check('已暂停')
PY
