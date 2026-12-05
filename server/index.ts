import { createApp } from './app';
import { config } from './config';
import { closeDb, getDb } from './db';
import { startScheduler, stopScheduler, upgradeSourceConfigs } from './parsers/registry';
import { initProxyPool, stopProxyPool, updateProxyList } from './parsers/net';
import { closeBrowser } from './parsers/browser';
import { onVpnRefreshed, startVpnManager, stopVpnManager, loadSubscriptionsOnly } from './parsers/vpn-manager';

getDb();
// Старые значения по умолчанию (например, «20 деталей за запуск») догоняем до новых:
// иначе установка продолжает работать по нормам, которые уже изменились в коде.
const upgraded = upgradeSourceConfigs();
if (upgraded.length > 0) console.log(`Настройки источников обновлены до новых умолчаний: ${upgraded.join(', ')}`);
await initProxyPool();

// Бесплатные российские выходы (igareck/vpn-configs-for-russia): менеджер сам скачивает подписки,
// поднимает Xray и проверяет, что через выход открывается Авито.
function applyVpnExits(ports: number[]): void {
  const base = (process.env.HTTPS_PROXY_LIST ?? process.env.PROXY_LIST ?? '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (/^https?:\/\//i.test(s) ? s : `http://${s}`));
  void updateProxyList([...base, ...ports.map((port) => `http://127.0.0.1:${port}`)]);
}
onVpnRefreshed(applyVpnExits);
await startVpnManager(applyVpnExits);
// Список файлов подписок — сразу, до проверки: в интерфейсе он должен быть виден,
// даже пока ни один выход не проверен.
void loadSubscriptionsOnly();

const app = createApp();
const server = app.listen(config.port, config.host, () => {
  console.log(`АвтоПоток: сервер запущен на http://${config.host}:${config.port}`);
  console.log(`База данных: ${config.dbPath}`);
  console.log(`robots.txt: ${config.respectRobots ? 'соблюдается' : 'игнорируется'}`);
  if (config.scheduler) {
    console.log('Планировщик источников запущен');
    startScheduler();
  }
});

function shutdown(): void {
  stopScheduler();
  stopProxyPool();
  stopVpnManager();
  void closeBrowser();
  server.close(() => {
    // Закрываем базу штатно: у SQLite в режиме WAL незакрытый файл оставляет данные
    // в журнале, и следующий запуск восстанавливает их заново (а при жёстком убийстве
    // процесса возможна и потеря последних записей).
    closeDb();
    process.exit(0);
  });
  setTimeout(() => {
    closeDb();
    process.exit(0);
  }, 3000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
