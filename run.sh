#!/usr/bin/env bash
# АвтоПоток в контейнере — обёртка над docker compose.
#   ./run.sh up        скачать свежий код, собрать и запустить (лёгкий образ: Дром работает, Авито/Авто.ру — нет)
#   ./run.sh up-full   то же с Chromium (Авито и Авто.ру), образ ~1.5 ГБ, сборка долгая
#   ./run.sh logs      логи (Ctrl+C — выйти); ./run.sh logs drom — только Дром
#   ./run.sh status    состояние контейнера и статистика базы
#   ./run.sh sh        зайти внутрь контейнера
#   ./run.sh down      остановить и удалить контейнер (данные в томе сохраняются)
#   ./run.sh reset     остановить и УДАЛИТЬ базу (том) — объявления будут собираться заново
#   ./run.sh branch    показать, с какой ветки запускаетесь, и что в ней есть
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(pwd)"

case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) WIN=1 ;;
  *)                    WIN=0 ;;
esac

say()  { printf '\033[1;36m%s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m%s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m%s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

env_get() {
  [ -f .env ] || return 0
  grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '\r' || true
}

# Ветка, с которой запускаемся: скрипт обновляет именно её, а не main. Нужно, чтобы
# не забыть, что в работе нестабильная ветка, и не путать её с main.
BRANCH_HINT=""
if [ -d .git ] && command -v git >/dev/null 2>&1; then
  BRANCH_HINT="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
  [ "$BRANCH_HINT" = "HEAD" ] && BRANCH_HINT=""
fi

# Команда branch только читает git, Docker для неё не нужен.
need_docker() {
  command -v docker >/dev/null 2>&1 || die "Docker не найден. Установите Docker Desktop: https://www.docker.com/products/docker-desktop/
После установки запустите Docker Desktop и откройте терминал заново."
  docker info >/dev/null 2>&1 || die "Docker установлен, но не отвечает. Запустите Docker Desktop и дождитесь, пока значок перестанет крутиться."
  COMPOSE=(docker compose)
  ${COMPOSE[@]} version >/dev/null 2>&1 || {
    command -v docker-compose >/dev/null 2>&1 && COMPOSE=(docker-compose) || die "Не найден docker compose (ни плагин, ни docker-compose)."
  }
}

CMD="${1:-up}"

PORT="${AVTOPOTOK_PORT:-$(env_get PORT)}"; PORT="${PORT:-3000}"
# Куда складывать базу на хосте (по умолчанию — папка data рядом с проектом)
DATA_DIR="${AVTOPOTOK_DATA:-./data}"
mkdir -p "$DATA_DIR" 2>/dev/null || true

# .env при необходимости создаём: контейнер читает его через env_file.
# Команда branch ничего не запускает — файлы не трогаем.
if [ "$CMD" != "branch" ] && [ ! -f .env ]; then
  cp .env.example .env
  ok "Создан .env из .env.example (можно поправить настройки и перезапустить: ./run.sh down && ./run.sh up)."
fi

[ "$CMD" = "branch" ] || need_docker

# Свежий код из GitHub. Если это не git-клон (скачали zip) или сети нет — просто продолжаем
# с тем, что есть: обновление не должно мешать запуску.
git_pull() {
  if [ ! -d .git ]; then
    warn "Это не git-клон — обновление пропущено, запускаю текущую версию."
    return 0
  fi
  command -v git >/dev/null 2>&1 || { warn "git не найден — обновление пропущено."; return 0; }
  BRANCH="${BRANCH_HINT:-main}"
  [ "$BRANCH" = "HEAD" ] && BRANCH=main
  say "Скачиваю свежий код (ветка $BRANCH)…"
  if ! git fetch --quiet origin 2>/dev/null; then
    warn "Не удалось связаться с GitHub — запускаю текущую версию."
    return 0
  fi
  if ! git diff --quiet 2>/dev/null || ! git diff --cached --quiet 2>/dev/null; then
    warn "В проекте есть свои правки файлов — не трогаю их, запускаю как есть."
    warn "(чтобы обновиться, сохраните правки: git stash  →  ./run.sh up  →  git stash pop)"
    return 0
  fi
  if git merge --ff-only --quiet "origin/$BRANCH" 2>/dev/null; then
    ok "Код обновлён: $(git log -1 --format='%h %s')"
  else
    warn "Ветка разошлась с GitHub — обновление пропущено, запускаю текущую версию."
  fi
}

# Xray нужен для бесплатных российских выходов; бинарник в git не хранится (45 МБ).
# ВАЖНО: в образ идёт Linux-бинарник, даже если вы на Windows — поэтому качаем его явно.
ensure_xray() {
  if [ -f vendor/xray/xray ]; then
    return 0
  fi
  if ! grep -qE '^VPN_SUBSCRIPTIONS=..*' .env 2>/dev/null; then
    warn "VPN_SUBSCRIPTIONS не задан — Xray не нужен, пропускаю."
    return 0
  fi
  say "Скачиваю Xray для образа (Linux-бинарник, один раз, ~45 МБ)…"
  mkdir -p vendor/xray tmp/exp/vpn
  curl -fsSL -o tmp/exp/vpn/xray-linux.zip \
    "https://github.com/XTLS/Xray-core/releases/latest/download/Xray-linux-64.zip" \
    || { warn "Xray не скачался: бесплатные VPN-выходы работать не будут, остальное — да."; return 1; }
  if command -v unzip >/dev/null 2>&1; then
    unzip -o -q tmp/exp/vpn/xray-linux.zip -d vendor/xray xray geoip.dat geosite.dat \
      || unzip -o -q tmp/exp/vpn/xray-linux.zip -d vendor/xray
  elif [ "$WIN" = 1 ] && command -v powershell >/dev/null 2>&1; then
    powershell -NoProfile -Command "Expand-Archive -Force -Path 'tmp/exp/vpn/xray-linux.zip' -DestinationPath 'vendor/xray'" >/dev/null 2>&1
  else
    warn "Нет unzip — распакуйте tmp/exp/vpn/xray-linux.zip в vendor/xray вручную."
    return 1
  fi
  chmod +x vendor/xray/xray 2>/dev/null || true
  [ -f vendor/xray/xray ] && ok "Xray (Linux) в vendor/xray/xray" \
    || warn "Xray не найден после распаковки — VPN-выходы в контейнере не заработают."
}

wait_ready() {
  printf 'Жду, пока контейнер поднимется'
  local url="http://127.0.0.1:$PORT/api/stats"
  for _ in $(seq 1 90); do
    if curl -fsS -m 2 "$url" >/dev/null 2>&1; then
      printf '\n'; ok "Готово: http://127.0.0.1:$PORT"; return 0
    fi
    printf '.'; sleep 2
  done
  printf '\n'
  warn "Пока не ответил. Смотрите логи: ./run.sh logs"
  return 1
}

# Сборка с обратной связью: печатаем этапы и время, чтобы не казалось, что всё зависло.
# Строки Docker'а идут потоком; шаги npm ci / playwright install chromium подсвечиваем.
build_with_progress() {
  STARTED="$(date +%s)"
  LOG=".run/build.log"
  mkdir -p .run
  if [ "$CMD" = "up-full" ]; then
    say "Сборка образа с Chromium: первая 5–15 минут (скачивается браузер ~150 МБ)."
  else
    say "Сборка образа: первая 2–5 минут."
  fi
  echo "  Этапы показываю ниже; полный вывод пишется в $LOG. Ctrl+C ничего не ломает."
  echo
  set +e
  "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" build 2>&1 | tee "$LOG" | while IFS= read -r line; do
    case "$line" in
      *"npm ci"*|*"npm install"*)       printf '  [зависимости] %.110s\n' "$line" ;;
      *"playwright install"*)           printf '  [Chromium] %.110s\n' "$line" ;;
      *"better-sqlite3"*)               printf '  [SQLite] %.110s\n' "$line" ;;
      *"vite build"*|*"npm run build"*) printf '  [фронтенд] %.110s\n' "$line" ;;
      *"Pulling"*|*"Downloading"*|*"Extracting"*) printf '  [слои] %.110s\n' "$line" ;;
      *"ERROR"*|*"error"*|*"failed"*)   printf '  \033[1;31m%.160s\033[0m\n' "$line" ;;
      "")                               : ;;
      *)                                printf '  %.110s\n' "$line" ;;
    esac
  done
  BUILD_CODE=${PIPESTATUS[0]}
  set -e
  ELAPSED=$(( $(date +%s) - STARTED ))
  if [ "${BUILD_CODE:-1}" != "0" ]; then
    warn "Сборка не удалась за ${ELAPSED} с. Полный вывод: $LOG"
    return 1
  fi
  ok "Образ собран за ${ELAPSED} с. Запускаю контейнер…"
  if ! "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" up -d --remove-orphans; then
    warn "Контейнер не поднялся. Смотрите: ./run.sh logs"
    return 1
  fi
  if ! wait_ready; then
    warn "Контейнер поднялся, но приложение не ответило за 3 минуты. Последние строки:"
    "${COMPOSE[@]}" "${COMPOSE_FILES[@]}" logs --tail=20 avtopotok 2>/dev/null || true
    return 1
  fi
  ok "Готово: http://localhost:$PORT"
}

case "$CMD" in
  up|up-full)
    # ./run.sh up всегда скачивает свежий код: это и есть «обновиться и запуститься».
    git_pull || true
    if [ "$CMD" = "up-full" ]; then
      say "АвтоПоток в Docker → образ с Chromium (Авито и Авто.ру)"
      COMPOSE_FILES=(-f docker-compose.yml -f docker-compose.browser.yml)
      export AVTOPOTOK_DOCKERFILE=browser.Dockerfile
      export AVTOPOTOK_TAG=browser
    else
      say "АвтоПоток в Docker → лёгкий образ"
      COMPOSE_FILES=(-f docker-compose.yml)
      export AVTOPOTOK_DOCKERFILE=Dockerfile
      export AVTOPOTOK_TAG=slim
    fi
    ensure_xray
    build_with_progress
    if [ -n "$BRANCH_HINT" ] && [ "$BRANCH_HINT" != "main" ]; then
      say "Запущена ветка $BRANCH_HINT (не main). Коммит: $(git log -1 --format='%h %s' 2>/dev/null || echo '—')"
    fi
    if [ "$WIN" = 1 ] && command -v powershell >/dev/null 2>&1; then
      powershell -NoProfile -Command "Start-Process 'http://127.0.0.1:$PORT'" >/dev/null 2>&1 || true
    fi
    ;;
  logs)
    # ./run.sh logs drom — только один источник, без чужого вывода
    case "${2:-}" in
      drom|avito|autoru|demo)
        exec "${COMPOSE[@]}" -f docker-compose.yml logs -f --tail=200 avtopotok | grep --line-buffered -E "\[${2}\]|\[vpn\]|\[proxy\]"
        ;;
    esac
    exec "${COMPOSE[@]}" -f docker-compose.yml logs -f --tail=80
    ;;
  branch)
    # Что именно вы запускаете: ветка, коммит и есть ли расхождение с GitHub.
    if [ ! -d .git ]; then
      warn "Это не git-клон (скачан zip) — ветки нет, запускается то, что в папке."
      exit 0
    fi
    BRANCH="${BRANCH_HINT:-main}"
    say "Ветка: $BRANCH"
    git log -1 --format='Коммит: %h %s (%cr)' || true
    if git fetch --quiet origin 2>/dev/null; then
      if git rev-parse --verify --quiet "origin/$BRANCH" >/dev/null; then
        BEHIND="$(git rev-list --count "HEAD..origin/$BRANCH" 2>/dev/null || echo 0)"
        AHEAD="$(git rev-list --count "origin/$BRANCH..HEAD" 2>/dev/null || echo 0)"
        echo "  не забрано из GitHub: $BEHIND, не отправлено в GitHub: $AHEAD"
      else
        warn "Ветки $BRANCH нет на GitHub — запускается только локальная копия."
      fi
    else
      warn "GitHub недоступен — проверить обновления не удалось."
    fi
    echo "  переключиться на main:        git checkout main && ./run.sh up"
    echo "  вернуться на эту ветку:       git checkout $BRANCH && ./run.sh up"
    echo "  обновить эту ветку до свежей: git fetch && git merge --ff-only origin/$BRANCH && ./run.sh up"
    ;;
  status)
    "${COMPOSE[@]}" -f docker-compose.yml ps || true
    STATS="$(curl -fsS -m 3 "http://127.0.0.1:$PORT/api/stats" 2>/dev/null || true)"
    if [ -n "$STATS" ]; then
      echo "$STATS" | node -e "
        let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);
        console.log('Объявлений: активных '+j.active+' из '+j.total);
        for (const [k,v] of Object.entries(j.bySource||{})) console.log('  '+k.padEnd(8)+v.active+' / '+v.total);});" 2>/dev/null || echo "$STATS"
    else
      warn "API на порту $PORT не отвечает. Если контейнер только что создан — подождите старта (до минуты)."
    fi
    ;;
  sh)
    exec "${COMPOSE[@]}" -f docker-compose.yml exec avtopotok sh
    ;;
  down)
    for files in "-f docker-compose.yml -f docker-compose.browser.yml" "-f docker-compose.yml"; do
      "${COMPOSE[@]}" $files down --remove-orphans >/dev/null 2>&1 || true
    done
    ok "Контейнер остановлен. База осталась в папке $DATA_DIR."
    ;;
  reset)
    for files in "-f docker-compose.yml -f docker-compose.browser.yml" "-f docker-compose.yml"; do
      "${COMPOSE[@]}" $files down --remove-orphans --volumes >/dev/null 2>&1 || true
    done
    rm -f "$DATA_DIR"/avtopotok.db "$DATA_DIR"/avtopotok.db-wal "$DATA_DIR"/avtopotok.db-shm
    ok "Контейнер остановлен, база в $DATA_DIR удалена. Следующий запуск начнёт собирать с нуля."
    ;;
  *)
    die "Использование: ./run.sh [up|up-full|logs|status|sh|down|reset]"
    ;;
esac
