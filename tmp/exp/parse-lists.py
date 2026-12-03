#!/usr/bin/env python3
"""Приводит скачанные списки прокси к виду ip:port и убирает дубликаты."""
import glob
import json
import os
import re
import sys

BASE = os.path.dirname(os.path.abspath(__file__))
LISTS = os.path.join(BASE, 'lists')
IP_PORT = re.compile(r'^(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}$')
IP_RE = re.compile(r'(?:\d{1,3}\.){3}\d{1,3}')

def valid(host: str, port: str) -> bool:
    try:
        p = int(port)
    except ValueError:
        return False
    if not (1 <= p <= 65535):
        return False
    return all(0 <= int(o) <= 255 for o in host.split('.'))

def add(out: set, host: str, port: str) -> None:
    if valid(host, port):
        out.add(f'{host}:{port}')

def from_text(text: str, out: set) -> int:
    n = 0
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        if IP_PORT.match(line):
            add(out, *line.split(':'))
            n += 1
            continue
        m = re.search(r'(?:https?|socks5)://(?:[^@/\s]+@)?((?:\d{1,3}\.){3}\d{1,3}):(\d{1,5})', line)
        if m:
            add(out, m.group(1), m.group(2))
            n += 1
    return n

def from_geonode(text: str, out: set) -> int:
    n = 0
    try:
        data = json.loads(text)
    except ValueError:
        return 0
    for item in data.get('data', []):
        ip = item.get('ip')
        for port in item.get('ports', []):
            if isinstance(ip, str) and IP_RE.fullmatch(ip):
                add(out, ip, str(port))
                n += 1
    return n

def from_html_table(text: str, out: set) -> int:
    n = 0
    for row in re.findall(r'<tr[^>]*>(.*?)</tr>', text, flags=re.S):
        cells = re.findall(r'<td[^>]*>(.*?)</td>', row, flags=re.S)
        if len(cells) >= 2:
            ip = re.sub(r'<[^>]+>', '', cells[0]).strip()
            port = re.sub(r'<[^>]+>', '', cells[1]).strip()
            if IP_RE.fullmatch(ip) and port.isdigit():
                add(out, ip, port)
                n += 1
    return n

out: set = set()
per_file = []
for path in sorted(glob.glob(os.path.join(LISTS, '*.raw'))):
    name = os.path.basename(path)
    try:
        text = open(path, encoding='utf-8', errors='replace').read()
    except OSError:
        continue
    before = len(out)
    if name.startswith('geonode'):
        from_geonode(text, out)
    elif name.endswith('.html') or name in ('free_proxy_list.raw', 'sslproxies.raw', 'proxyscrape_html.raw'):
        from_html_table(text, out)
        from_text(text, out)
    else:
        from_text(text, out)
    per_file.append((name, len(out) - before))

for name, n in per_file:
    print(f'{name:28s} +{n}')
print('всего уникальных:', len(out))
with open(os.path.join(BASE, 'candidates.txt'), 'w', encoding='utf-8') as f:
    f.write('\n'.join(sorted(out)) + '\n')
