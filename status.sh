#!/usr/bin/env bash
# АвтоПоток — состояние: запущен ли сервер, статистика по базе, свежесть лога.
set -uo pipefail
cd "$(dirname "$0")"
ROOT="$(pwd)"
RUN="$ROOT/.run"
PIDFILE="$RUN/server.pid"
LOG="$RUN/server.log"

case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) WIN=1 ;;
  *)                    WIN=0 ;;
esac

env_get() {
  [ -f .env ] || return 0
  grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '\r' || true
}

PORT="${PORT:-$(env_get PORT)}"; PORT="${PORT:-3000}"

alive=0
if [ -f "$PIDFILE" ]; then
  PID="$(cat "$PIDFILE" 2>/dev/null || true)"
  if [ -n "${PID:-}" ]; then
    if [ "$WIN" = 1 ]; then
      tasklist //FI "PID eq $PID" //NH 2>/dev/null | grep -q "$PID" && alive=1
    else
      kill -0 "$PID" 2>/dev/null && alive=1
    fi
  fi
fi

if [ "$alive" = 1 ]; then
  echo "Сервер:   запущен (PID $PID), http://127.0.0.1:$PORT"
else
  echo "Сервер:   не запущен (нет живого процесса из .run/server.pid)"
fi

STATS="$(curl -fsS -m 3 "http://127.0.0.1:$PORT/api/stats" 2>/dev/null || true)"
if [ -n "$STATS" ]; then
  echo "API:      отвечает"
  if command -v node >/dev/null 2>&1; then
    echo "$STATS" | node -e "
      let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
        try{
          const j=JSON.parse(s);
          console.log('Объявлений: активных '+j.active+' из '+j.total);
          for (const [k,v] of Object.entries(j.bySource||{})) console.log('  '+k.padEnd(8)+v.active+' активных / '+v.total);
        }catch(e){ console.log('  (не удалось разобрать ответ /api/stats)'); }
      });"
  fi
else
  echo "API:      не отвечает на порту $PORT"
fi

if [ -f "$LOG" ]; then
  echo "Лог:      $LOG ($(wc -l < "$LOG" | tr -d ' ') строк)"
  echo "--- последние 5 строк ---"
  tail -n 5 "$LOG"
fi
