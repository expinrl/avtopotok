#!/usr/bin/env bash
# Сохраняем ответы для разбора: Авито через живой прокси, Авто.ру с cookie jar, Яндекс Авто.
cd /home/user/avtopotok/tmp/exp || exit 1
UA_DESK='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
P=http://193.124.33.31:2052

curl -sS -L --max-time 40 -x "$P" -A "$UA_DESK" -H 'Accept-Language: ru-RU,ru;q=0.9' \
  -H 'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' \
  -o avito200.html -w 'avito: %{http_code} %{size_download}\n' 'https://www.avito.ru/transport/legkovye_avtomobili'

# Авто.ру с cookie jar, без -L, чтобы увидеть цепочку
rm -f ar.jar
curl -sS --max-time 40 -x "$P" -A "$UA_DESK" -H 'Accept-Language: ru-RU,ru;q=0.9' \
  -H 'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' \
  -c ar.jar -b ar.jar -D ar.hdr -o ar.body -w 'autoru: %{http_code} %{redirect_url} %{size_download}\n' 'https://auto.ru/rossiya/cars/all/'
for i in 1 2 3 4 5; do
  loc=$(grep -i '^location:' ar.hdr | tail -n 1 | tr -d '\r' | awk '{print $2}')
  [ -z "$loc" ] && break
  case "$loc" in http*) url="$loc";; *) url="https://auto.ru$loc";; esac
  curl -sS --max-time 40 -x "$P" -A "$UA_DESK" -H 'Accept-Language: ru-RU,ru;q=0.9' \
    -H 'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' \
    -c ar.jar -b ar.jar -D ar.hdr -o ar.body -w "  hop$i: %{http_code} %{size_download} $url\n" "$url"
done
echo '--- cookie jar ---'; cat ar.jar | grep -v '^#' | awk '{print $6"="substr($7,1,40)}'
echo '--- avito200: заголовок и маркеры ---'
grep -o '<title>[^<]*</title>' avito200.html | head -n 2
for m in 'data-marker="item"' 'data-marker=.item' 'item-title' 'item-price' 'firewall' 'Доступ ограничен' 'showcaptcha' 'geetest' 'hcaptcha' 'mfe-state' 'window.__initialData__' 'avito.ru/items' 'data-item-id'; do
  printf '%s: %s\n' "$m" "$(grep -c "$m" avito200.html)"
done
head -c 600 avito200.html; echo
date -u +%H:%M:%S
