#!/usr/bin/env bash
# Собирает свежие публичные прокси, оставляет только российские и живые.
# Использование: bash tmp/exp/find-proxies.sh [сколько потоков]
set -u
cd /home/user/avtopotok || exit 1
CONCURRENCY="${1:-150}"
DIR=tmp/exp/lists
mkdir -p "$DIR"
echo "[1/4] Загружаю списки…"
curl -sS -m 40 "https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&country=ru&protocol=http&proxy_format=ipport&format=text" -o "$DIR/ps-ru.txt"
curl -sS -m 40 "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/countries/RU/data.txt" -o "$DIR/proxifly-ru.txt"
for page in 1 2 3 4 5 6; do
  curl -sS -m 40 "https://proxylist.geonode.com/api/proxy-list?limit=500&page=$page&sort_by=lastChecked&sort_type=desc&country=RU&protocols=http,https" -o "$DIR/geonode-ru-$page.json"
done
curl -sS -m 40 "https://api.openproxylist.xyz/http.txt" -o "$DIR/openproxylist.txt"
python3 - <<'PY'
import glob, json, re
out = set()
for f in glob.glob('tmp/exp/lists/geonode-ru-*.json'):
    try:
        for item in json.load(open(f)).get('data', []):
            if 'http' in (item.get('protocols') or []):
                out.add(f"{item['ip']}:{item['port']}")
    except Exception:
        pass
for line in open('tmp/exp/lists/ps-ru.txt'):
    if re.match(r'^\d+\.\d+\.\d+\.\d+:\d+$', line.strip()):
        out.add(line.strip())
for line in open('tmp/exp/lists/proxifly-ru.txt'):
    m = re.match(r'^https?://(\d+\.\d+\.\d+\.\d+:\d+)$', line.strip())
    if m:
        out.add(m.group(1))
for line in open('tmp/exp/lists/openproxylist.txt'):
    if re.match(r'^\d+\.\d+\.\d+\.\d+:\d+$', line.strip()):
        out.add(line.strip())
open('tmp/exp/ru-candidates.txt', 'w').write('\n'.join(sorted(out)) + '\n')
print(f'    кандидатов: {len(out)}')
PY
echo "[2/4] Проверяю, какие отвечают с российским IP…"
SCAN_CONCURRENCY="$CONCURRENCY" node tmp/exp/scan-proxies.mjs tmp/exp/ru-candidates.txt tmp/exp/ru-clean.txt >/dev/null
grep ' RU$' tmp/exp/ru-clean.txt > tmp/exp/ru-clean-only.txt || true
echo "[3/4] Готово. Живые адреса (страна в конце строки):"
cat tmp/exp/ru-clean-only.txt
echo "[4/4] Проверяю, у каких из них открывается Авито (это долго, ~минуту на адрес)…"
awk '{print $1}' tmp/exp/ru-clean-only.txt > tmp/exp/ru-clean-addresses.txt
CHECK_CONCURRENCY="${CHECK_CONCURRENCY:-4}" npx tsx tmp/exp/proxy-browser-check.ts tmp/exp/ru-clean-addresses.txt avito | tail -n 3
echo
echo "Прокси, которые открывают Авито (их и вписывать в HTTPS_PROXY_LIST):"
cat tmp/exp/browser-ok-avito.txt 2>/dev/null || echo '   (таких нет — повторите запуск позже: публичные адреса быстро выгорают)'
echo
echo "Все живые российские адреса:"
cat tmp/exp/ru-clean-only.txt
echo
echo "Скопируйте их в HTTPS_PROXY_LIST в .env через запятую (с http://) и перезапустите сервер."
