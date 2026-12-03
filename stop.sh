#!/usr/bin/env bash
# АвтоПоток — остановка. Гасит всё дерево процессов сервера (npm → tsx/concurrently → node → vite)
# и оставшиеся процессы Xray этого проекта.
set -uo pipefail
cd "$(dirname "$0")"
ROOT="$(pwd)"
RUN="$ROOT/.run"
PIDFILE="$RUN/server.pid"

case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) WIN=1 ;;
  *)                    WIN=0 ;;
esac

say()  { printf '\033[1;36m%s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m%s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m%s\033[0m\n' "$*"; }

env_get() {
  [ -f .env ] || return 0
  grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '\r' || true
}

PORT="${PORT:-$(env_get PORT)}"; PORT="${PORT:-3000}"
STOPPED=0

# 1. Дерево процессов из pid-файла
if [ -f "$PIDFILE" ]; then
  PID="$(cat "$PIDFILE" 2>/dev/null || true)"
  if [ -n "${PID:-}" ]; then
    if [ "$WIN" = 1 ]; then
      # //T — с дочерними, //F — принудительно
      taskkill //F //T //PID "$PID" >/dev/null 2>&1 && STOPPED=1
    else
      # все потомки: npm → concurrently → tsx/vite
      CHILDREN="$(pgrep -P "$PID" 2>/dev/null | tr '\n' ' ' || true)"
      for c in $CHILDREN; do
        pkill -TERM -P "$c" 2>/dev/null || true
        kill -TERM "$c" 2>/dev/null || true
      done
      kill -TERM "$PID" 2>/dev/null || true
      for _ in $(seq 1 10); do kill -0 "$PID" 2>/dev/null || break; sleep 0.5; done
      kill -KILL "$PID" 2>/dev/null || true
      for c in $CHILDREN; do kill -KILL "$c" 2>/dev/null || true; done
      STOPPED=1
    fi
  fi
  rm -f "$PIDFILE"
fi

# 2. Кто-то ещё держит порты проекта (запуск не через start.sh, потерянный pid-файл,
#    режим dev: сервер 3001 + Vite 5173)
for p in "$PORT" 3001 5173; do
  if [ "$WIN" = 1 ] && command -v powershell >/dev/null 2>&1; then
    powershell -NoProfile -Command "
      Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique |
        ForEach-Object { if (\$_ -and \$_ -ne 0) { Stop-Process -Id \$_ -Force -ErrorAction SilentlyContinue } }
    " >/dev/null 2>&1 && STOPPED=1
  elif [ "$WIN" = 0 ]; then
    if command -v lsof >/dev/null 2>&1; then
      for pid in $(lsof -tiTCP:"$p" -sTCP:LISTEN 2>/dev/null); do
        kill -TERM "$pid" 2>/dev/null && STOPPED=1
      done
    fi
  fi
done

# 3. Оставшиеся процессы этого проекта (если pid-файла нет вообще)
if [ "$WIN" = 0 ]; then
  for pat in "$ROOT/node_modules/.bin/tsx" "$ROOT/node_modules/.bin/vite" "$ROOT/node_modules/.bin/concurrently"; do
    if pgrep -f "$pat" >/dev/null 2>&1; then
      pkill -TERM -f "$pat" 2>/dev/null && STOPPED=1
    fi
  done
elif command -v powershell >/dev/null 2>&1; then
  powershell -NoProfile -Command "
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object { \$_.CommandLine -like '*avtopotok*' -and \$_.CommandLine -like '*node_modules*' } |
      ForEach-Object { Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }
  " >/dev/null 2>&1
fi

# 4. Оставшиеся процессы Xray этого проекта (если сервер убили жёстко)
if [ "$WIN" = 1 ] && command -v powershell >/dev/null 2>&1; then
  powershell -NoProfile -Command "
    Get-CimInstance Win32_Process -Filter \"Name='xray.exe'\" -ErrorAction SilentlyContinue |
      Where-Object { \$_.CommandLine -like '*avtopotok*' } |
      ForEach-Object { Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }
  " >/dev/null 2>&1
else
  pkill -f "$ROOT/vendor/xray/xray" 2>/dev/null || true
fi

sleep 1
if [ "$STOPPED" = 1 ]; then
  ok "АвтоПоток остановлен."
else
  warn "Запущенного сервера не нашёл. Всё уже стоит."
fi
exit 0
