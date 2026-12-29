#!/bin/zsh
set -eu
setopt pipefail
umask 077
cd "${0:A:h}"
app="${1:-/Applications/Manmu Studio.app}"
exe="$app/Contents/MacOS/Manmu Studio"
report="Manmu-Check-$(/bin/date +%Y%m%d-%H%M%S)-$$.txt"
version=$(/usr/bin/sw_vers -productVersion)
cpu=$(/usr/bin/uname -m)
translated=$(/usr/sbin/sysctl -in sysctl.proc_translated 2>/dev/null || true)

run_checks() {
  print "Manmu Studio | macOS $version | $cpu | Rosetta: ${translated:-0}"
  if [[ ! -x "$exe" ]]; then
    print '未找到应用，请先将 Manmu Studio.app 安装到「应用程序」。'
    return 1
  fi
  print '正在临时工作区内自测，请等待两个测试窗口自动关闭。'
  ELECTRON_RUN_AS_NODE=1 MANMU_TEST_EXECUTABLE="$exe" MANMU_REQUIRE_SPEECH=1 \
    "$exe" "$PWD/verify.mjs" || return 1
  if [[ "$version" == 12.* && "$cpu" == x86_64 && "$translated" != 1 ]]; then
    print 'PASS: Intel Mac / macOS 12 Monterey'
  else
    print '本机自测通过。此环境不是 Intel Mac / macOS 12，不能作为目标机验收。'
  fi
}

if run_checks 2>&1 | /usr/bin/tee "$report"; then
  print "自测报告：$PWD/$report"
else
  print 'FAIL: 自测未通过。' | /usr/bin/tee -a "$report"
  print "请查看报告：$PWD/$report"
  exit 1
fi
