#!/usr/bin/env bash
# АвтоПоток — запуск и обслуживание.
#   ./start.sh            production: сборка (если нужно) + сервер на http://127.0.0.1:3000
#   ./start.sh dev        режим разработки: сервер :3001 + Vite :5173 (горячая перезагрузка)
#   ./start.sh install    поставить всё нужное: зависимости, Chromium, Xray (для VPN-выходов)
#   ./start.sh stop       остановить (то же, что ./stop.sh)
#   ./start.sh status     показать, запущен ли, и статистику
set -euo pipefail

# Всегда работаем из папки скрипта — можно вызывать откуда угодно
cd "$(dirname "$0")"
ROOT="$(pwd)"
RUN="$ROOT/.run"
LOG="$RUN/server.log"
PIDFILE="$RUN/server.pid"
mkdir -p "$RUN"

# --- Windows (Git Bash / MINGW) или Linux/macOS ---------------------------------
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) WIN=1 ;;
  *)                    WIN=0 ;;
esac

say()  { printf '\033[1;36m%s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m%s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m%s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

# Значение из .env (последнее вхождение), без CR в конце строки
env_get() {
  [ -f .env ] || return 0
  grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '\r' || true
}

pid_alive() {
  [ -f "$PIDFILE" ] || return 1
  local pid; pid="$(cat "$PIDFILE" 2>/dev/null || true)"
  [ -n "$pid" ] || return 1
  if [ "$WIN" = 1 ]; then
    tasklist //FI "PID eq $pid" //NH 2>/dev/null | grep -q "$pid"
  else
    kill -0 "$pid" 2>/dev/null
  fi
}

port_busy() {
  local port="$1"
  if [ "$WIN" = 1 ]; then
    netstat -ano 2>/dev/null | grep -E "LISTENING" | grep -qE "[:.]$port[[:space:]]"
  else
    (command -v ss >/dev/null && ss -ltn 2>/dev/null | grep -qE "[:.]$port[[:space:]]") \
      || (command -v lsof >/dev/null && lsof -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1)
  fi
}

chromium_ok() {
  node -e "
    try { const p = require('playwright').chromium.executablePath();
          process.exit(require('fs').existsSync(p) ? 0 : 1); }
    catch { process.exit(1); }" >/dev/null 2>&1
}

# Скачивает бинарник Xray в vendor/xray (нужен для бесплатных российских выходов).
install_xray() {
  if [ -x vendor/xray/xray ] || [ -f vendor/xray/xray.exe ]; then
    ok "Xray уже на месте."
    return 0
  fi
  say "Скачиваю Xray (нужен для бесплатных российских VPN-выходов)…"
  mkdir -p vendor/xray tmp/exp/vpn
  if [ "$WIN" = 1 ]; then
    ASSET="Xray-windows-64.zip"
  elif [ "$(uname -s)" = "Darwin" ]; then
    ASSET="Xray-macos-64.zip"
  else
    ASSET="Xray-linux-64.zip"
  fi
  curl -fsSL -o tmp/exp/vpn/xray.zip "https://github.com/XTLS/Xray-core/releases/latest/download/$ASSET" \
    || { warn "Не удалось скачать Xray."; return 1; }
  if [ "$WIN" = 1 ] && command -v powershell >/dev/null 2>&1; then
    powershell -NoProfile -Command "Expand-Archive -Force -Path 'tmp/exp/vpn/xray.zip' -DestinationPath 'vendor/xray'" >/dev/null 2>&1 \
      || { warn "Не удалось распаковать Xray."; return 1; }
  else
    unzip -o -q tmp/exp/vpn/xray.zip -d vendor/xray xray geoip.dat geosite.dat 2>/dev/null \
      || unzip -o -q tmp/exp/vpn/xray.zip -d vendor/xray \
      || { warn "Не удалось распаковать Xray."; return 1; }
  fi
  chmod +x vendor/xray/xray 2>/dev/null || true
  if [ -x vendor/xray/xray ] || [ -f vendor/xray/xray.exe ]; then
    ok "Xray установлен в vendor/xray."
  else
    warn "Xray не найден после распаковки."
  fi
}

# --- stop / status/... передаём соответствующему скрипту ----------------------------
case "${1:-}" in
  stop)   exec bash "$ROOT/stop.sh" ;;
  status) exec bash "$ROOT/status.sh" ;;
esac

MODE="${1:-prod}"
[ "$MODE" = "prod" ] || [ "$MODE" = "dev" ] || [ "$MODE" = "install" ] || [ "$MODE" = "xray" ] \
  || die "Использование: ./start.sh [prod|dev|install|xray|stop|status]"

say "АвтоПоток → $MODE"

# Режим xray: только бинарник Xray, без Node и зависимостей (используется контейнерной сборкой)
if [ "$MODE" = "xray" ]; then
  mkdir -p "$ROOT/.run"
  install_xray
  exit $?
fi

# --- Проверки окружения --------------------------------------------------------
command -v node >/dev/null 2>&1 || die "Node.js не найден. Установите Node.js 20+ (https://nodejs.org) и откройте терминал заново."
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || die "Нужен Node.js 20 или новее, у вас $(node -v)."
command -v npm >/dev/null 2>&1 || die "npm не найден рядом с Node.js."

# Зависимости (нужны во всех режимах)
if [ ! -d node_modules ]; then
  say "node_modules нет — ставлю зависимости (npm ci, 1–2 минуты)…"
  npm ci || npm install
fi

# Файл настроек
if [ ! -f .env ]; then
  cp .env.example .env
  ok "Создан .env из .env.example (настройки по умолчанию подходят для локального запуска)."
fi

# --- Режим install -------------------------------------------------------------
if [ "$MODE" = "install" ]; then
  say "Ставлю Chromium для Авито и Авто.ру (около 150 МБ, один раз)…"
  npx playwright install chromium || warn "Chromium не установился — Авито и Авто.ру работать не будут."

  install_xray
  ok "Установка завершена. Дальше: ./start.sh"
  exit 0
fi

# Уже запущен?
if pid_alive; then
  warn "Уже запущен (PID $(cat "$PIDFILE")). Сначала ./stop.sh"
  exit 0
fi

# --- Порт и подготовка ---------------------------------------------------------
# PORT из окружения имеет приоритет над .env только в prod; в dev порты фиксированы
# самим проектом: сервер 3001, Vite 5173 (см. package.json и vite.config.ts).
if [ "$MODE" = "dev" ]; then
  URL="http://127.0.0.1:5173"
  PORT_CHECK=5173
  START_ARGS=(npm run dev)
else
  PORT="${PORT:-$(env_get PORT)}"; PORT="${PORT:-3000}"
  URL="http://127.0.0.1:$PORT"
  PORT_CHECK="$PORT"
  if [ ! -f dist/index.html ]; then
    say "Собранного клиента нет — собираю (npm run build)…"
    npm run build
  fi
  START_ARGS=(env NODE_ENV=production PORT="$PORT" node node_modules/tsx/dist/cli.mjs server/index.ts)
fi

if port_busy "$PORT_CHECK"; then
  die "Порт $PORT_CHECK уже занят другим процессом. Освободите его или укажите другой PORT в .env"
fi

# Подсказки о необязательных компонентах — не мешают запуску
if ! chromium_ok; then
  warn "Chromium для браузерного режима не установлен: Авито и Авто.ру будут недоступны."
  warn "Поставить: ./start.sh install"
fi
if [ ! -x vendor/xray/xray ] && [ ! -f vendor/xray/xray.exe ] && [ -n "$(env_get VPN_SUBSCRIPTIONS)" ]; then
  warn "Xray не установлен, бесплатные VPN-выходы работать не будут. Поставить: ./start.sh install"
fi

# --- Запуск в фоне -------------------------------------------------------------
: > "$LOG"
say "Запускаю, лог: .run/server.log"
set +e
nohup "${START_ARGS[@]}" >>"$LOG" 2>&1 &
echo $! > "$PIDFILE"
set -e

# Ждём, пока поднимется (до 120 секунд: первая инициализация БД и прокси бывает долгой)
printf 'Жду готовности'
for _ in $(seq 1 120); do
  if curl -fsS -m 2 "http://127.0.0.1:$PORT_CHECK/api/stats" >/dev/null 2>&1; then
    printf '\n'
    ok "Готово: $URL"
    if [ "$WIN" = 1 ] && command -v powershell >/dev/null 2>&1; then
      powershell -NoProfile -Command "Start-Process '$URL'" >/dev/null 2>&1 || true
    fi
    exit 0
  fi
  if ! pid_alive; then
    printf '\n'
    die "Процесс завершился при старте. Последние строки .run/server.log:
$(tail -n 20 "$LOG")"
  fi
  printf '.'
  sleep 1
done
printf '\n'
warn "За 120 секунд сервер не ответил. Проверьте .run/server.log:"
tail -n 20 "$LOG"
exit 1
