#!/bin/bash

finish_console() {
  local result=$?
  trap - EXIT
  [[ -n "${runtime_tail_pid:-}" ]] && kill "$runtime_tail_pid" 2>/dev/null || true
  [[ -n "${console_owner_pid:-}" ]] && kill "$console_owner_pid" 2>/dev/null || true
  if [[ "$result" -ne 0 ]]; then
    echo
    echo "Development launcher failed (exit code $result). See the output above."
    echo "Press Enter to close..."
    read -r _ || true
  fi
  exit "$result"
}
trap finish_console EXIT
trap 'exit 130' INT TERM
trap 'exit 0' USR1
trap 'exit 1' USR2
set -e
SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
cd "$SCRIPT_DIR"
source "$SCRIPT_DIR/scripts/macos-dev-environment.sh"
LOG_DIR="$HOME/Library/Logs/Codex Hub"
OLD_LOG_DIR="$HOME/Library/Logs/Codex Quota Direct"
if [[ -d "$OLD_LOG_DIR" && ! -L "$OLD_LOG_DIR" && ! -e "$LOG_DIR" && ! -L "$LOG_DIR" ]]; then
  mv -n "$OLD_LOG_DIR" "$LOG_DIR"
fi
mkdir -p "$LOG_DIR"
umask 077
RUNTIME_LOG="$LOG_DIR/hub.log"
touch "$RUNTIME_LOG"
node "$SCRIPT_DIR/scripts/macos-dev-console-owner.mjs" "$LOG_DIR" &
console_owner_pid=$!
echo "Starting Codex Hub development version..."
echo "面板日志保存在 $RUNTIME_LOG，关闭终端只会停止显示日志。"
tail -n 0 -F "$RUNTIME_LOG" &
runtime_tail_pid=$!
nohup /bin/bash "$SCRIPT_DIR/scripts/start-injector-macos.sh" >>"$RUNTIME_LOG" 2>&1 < /dev/null &
launcher_pid=$!
set +e
wait "$launcher_pid"
result=$?
set -e
if [[ "$result" -ne 0 ]]; then
  tail -n 12 "$RUNTIME_LOG"
  exit "$result"
fi
echo "已完成面板交接。"
