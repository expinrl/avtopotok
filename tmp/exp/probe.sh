#!/usr/bin/env bash
# Проверка живых публичных прокси против Авито и Авто.ру (настольная и мобильная версии).
cd /home/user/avtopotok/tmp/exp || exit 1
UA_DESK='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
UA_MOB='Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'

probe() {
  local name="$1" proxy="$2" url="$3" ua="$4"
  local args=(-sS -L --max-time 30 -A "$ua" -H 'Accept-Language: ru-RU,ru;q=0.9' -H 'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8')
  if [ "$proxy" != "DIRECT" ]; then args+=(-x "$proxy"); fi
  local out
  out=$(curl "${args[@]}" -o body.tmp -w '%{http_code} %{url_effective} %{size_download}' "$url" 2>&1)
  local markers="(пусто)"
  if [ -s body.tmp ]; then
    markers="avito=$(grep -c 'data-marker="item"' body.tmp) autoru=$(grep -c 'ListingItemTitle' body.tmp) captcha=$(grep -ci 'captcha\|Вы не робот\|проблема с IP' body.tmp)"
  fi
  echo "$name | $proxy | $(echo "$out" | cut -c1-140) | $markers"
}

for p in http://193.124.33.31:2052 http://176.208.93.34:8989 http://45.135.95.185:3128 http://188.235.21.247:8080 http://77.50.183.34:8080; do
  probe avito-desk "$p" 'https://www.avito.ru/transport/legkovye_avtomobili' "$UA_DESK"
  probe avito-mob "$p" 'https://m.avito.ru/transport/legkovye_avtomobili' "$UA_MOB"
  probe autoru-desk "$p" 'https://auto.ru/rossiya/cars/all/' "$UA_DESK"
done
echo '--- напрямую из песочницы ---'
probe avito-desk DIRECT 'https://www.avito.ru/transport/legkovye_avtomobili' "$UA_DESK"
probe avito-mob DIRECT 'https://m.avito.ru/transport/legkovye_avtomobili' "$UA_MOB"
probe autoru-desk DIRECT 'https://auto.ru/rossiya/cars/all/' "$UA_DESK"
probe yandex-auto DIRECT 'https://auto.yandex.ru/' "$UA_DESK"
date -u +%H:%M:%S
