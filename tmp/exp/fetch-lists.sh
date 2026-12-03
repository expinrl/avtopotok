#!/usr/bin/env bash
# Скачиваем публичные списки прокси (только HTTP/HTTPS), приводим к виду ip:port.
cd /home/user/avtopotok/tmp/exp || exit 1
mkdir -p lists
fetch() { # name url
  local name="$1" url="$2"
  local code
  code=$(curl -sS -L --max-time 60 -A 'Mozilla/5.0' -o "lists/$name.raw" -w '%{http_code}' "$url" 2>/dev/null)
  printf '%-28s %s %s байт\n' "$name" "$code" "$(wc -c < "lists/$name.raw" 2>/dev/null || echo 0)"
}
fetch proxifly_all     'https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/all/data.txt'
fetch monosans_http    'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt'
fetch monosans_anon    'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies_anonymous/http.txt'
fetch speedx_http      'https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt'
fetch shifty_http      'https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/http.txt'
fetch clarketm         'https://raw.githubusercontent.com/clarketm/proxy-list/master/proxy-list-raw.txt'
fetch roosterkid       'https://raw.githubusercontent.com/roosterkid/openproxylist/main/HTTPS_RAW.txt'
fetch ercin_http       'https://raw.githubusercontent.com/ErcinDedeoglu/proxies/main/proxies/http.txt'
fetch zaeem_http       'https://raw.githubusercontent.com/Zaeem20/FREE_PROXIES_LIST/master/http.txt'
fetch proxyspace_http  'https://raw.githubusercontent.com/ProxySpace/data/main/http.txt'
fetch yakumo_http      'https://raw.githubusercontent.com/elliottophellia/yakumo/master/results/http/global/http.txt'
fetch openproxylist    'https://api.openproxylist.xyz/http.txt'
fetch proxyspace_pro   'https://proxyspace.pro/http.txt'
fetch sheesh           'https://sheesh.rip/http.txt'
fetch spys             'https://spys.me/proxy.txt'
fetch pld_ru_http      'https://www.proxy-list.download/api/v1/get?type=http&country=RU'
fetch pld_ru_https     'https://www.proxy-list.download/api/v1/get?type=https&country=RU'
fetch proxyscrape_ru   'https://api.proxyscrape.com/v2/?request=getproxies&protocol=http&timeout=10000&country=ru&ssl=all&anonymity=all'
fetch geonode_ru       'https://geonode.shining-proxy.com:9084/v1/proxy-list?country=RU&limit=500&page=1&sort_by=lastChecked&sort_type=desc'
fetch geonode_ru2      'https://geonode.shining-proxy.com:9084/v1/proxy-list?country=RU&limit=500&page=2&sort_by=lastChecked&sort_type=desc'
fetch free_proxy_list  'https://free-proxy-list.net/'
fetch sslproxies       'https://www.sslproxies.org/'
fetch proxyscrape_html 'https://proxyscrape.com/free-proxy-list'
date -u +%H:%M:%S
