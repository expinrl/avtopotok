#!/usr/bin/env bash
# Скачивает Xray в vendor/xray (один раз). Нужен для бесплатных российских выходов (VPN_SUBSCRIPTIONS).
set -eu
cd /home/user/avtopotok
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) ASSET=Xray-linux-64.zip ;;
  aarch64|arm64) ASSET=Xray-linux-arm64-v8a.zip ;;
  *) echo "Неизвестная архитектура: $ARCH" >&2; exit 1 ;;
esac
mkdir -p vendor/xray tmp/exp/vpn
echo "Скачиваю $ASSET…"
curl -sSL -o tmp/exp/vpn/xray.zip "https://github.com/XTLS/Xray-core/releases/latest/download/$ASSET"
unzip -o -q tmp/exp/vpn/xray.zip -d vendor/xray xray geoip.dat geosite.dat
chmod +x vendor/xray/xray
vendor/xray/xray version | head -n 1
echo "Готово: vendor/xray/xray"
