// Установленное приложение Яндекс Музыки: путь, процессы, перезапуск с отладочным портом,
// чтение ресурсов из его app.asar (asar.js — без удержания архива).
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const asar = require('./asar');
const win32 = require('../main/win32');

const INSTALL_DIR = path.join(process.env.LOCALAPPDATA, 'Programs', 'YandexMusic');
const EXE_NAME = 'Яндекс Музыка.exe';
const EXE_PATH = path.join(INSTALL_DIR, EXE_NAME);
const ASAR_PATH = path.join(INSTALL_DIR, 'resources', 'app.asar');
const ASAR_APP_PREFIX = 'app/'; // ресурсы приложения лежат в папке app внутри архива

function isInstalled() {
  return fs.existsSync(EXE_PATH);
}

// true, false или null — узнать не удалось. Сбой опроса нельзя принимать за «закрыта»: следующий удачный
// опрос выглядел бы как новый запуск, и виджет перезапустил бы Яндекс Музыку посреди трека.
// Спрашиваем Windows напрямую: опрос идёт каждые 2 с, и запускать на каждый отдельный процесс дорого.
async function isRunning() {
  const known = win32.isProcessRunning(EXE_NAME);
  return known === null ? isRunningByTasklist() : known;
}

// запасной путь, если koffi не загрузился
function isRunningByTasklist() {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', `IMAGENAME eq ${EXE_NAME}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }, (err, out) => {
      // tasklist пишет в OEM-кодировке консоли, кириллица в имени может не совпасть — ищем любую строку с .exe
      resolve(err ? null : /\.exe"/i.test(out));
    });
  });
}

// Запущена ли Яндекс Музыка с отладочным портом: в первые секунды после запуска порт ещё закрыт,
// и отличить её от запущенной без порта можно только по командной строке процесса.
function hasPortFlag(port) {
  const script = `(Get-CimInstance Win32_Process -Filter "Name='${EXE_NAME}'").CommandLine -join "\\n"`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 8000 }, (err, out) => {
      // не смогли спросить (медленный WMI, таймаут, процесс уже закрылся) — считаем, что порт есть: лучше
      // не трогать работающую Яндекс Музыку
      resolve(err || !out.trim() ? true : out.includes(`--remote-debugging-port=${port}`));
    });
  });
}

function kill() {
  return new Promise((resolve) => {
    execFile('taskkill', ['/IM', EXE_NAME, '/F'], { windowsHide: true, timeout: 5000 }, () => resolve());
  });
}

// Порт слушает только 127.0.0.1. --remote-allow-origins не передаём, поэтому веб-страницы
// из браузера к нему подключиться не смогут — только локальные процессы.
// Если Яндекс Музыка уже открыта, второй запуск просто разворачивает её окно (single instance).
// Порт передаём и тогда: вдруг её как раз закрыли — иначе она открылась бы без порта.
function launch(port) {
  const child = spawn(EXE_PATH, [`--remote-debugging-port=${port}`], { detached: true, stdio: 'ignore' });
  child.on('error', () => {}); // exe занят обновлением или удалён — не роняем виджет
  child.unref();
}

async function relaunch(port) {
  await kill();
  for (let i = 0; i < 20 && (await isRunning()) !== false; i++) await new Promise((r) => setTimeout(r, 150));
  launch(port);
}

// --- ярлыки Яндекс Музыки ---
// Чтобы Яндекс Музыка, открытая своим ярлыком («Пуск», рабочий стол, закреп на панели задач), сразу
// была доступна виджету, в ярлыки дописываем отладочный порт. Цель ярлыка не меняем — закреп на панели
// задач остаётся тем же значком, что и окно приложения. Обновление Яндекс Музыки может пересоздать
// ярлыки, поэтому виджет проверяет их при каждом запуске.
// Рабочий стол при включении смотрим без вложенных папок: там бывают целые проекты, и обход тормозил
// запуск. Убираем порт отовсюду: прежние версии дописывали его и в папках рабочего стола.
const shortcutDirs = (app, enabled) => [
  [path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), 3],
  [path.join(process.env.APPDATA, 'Microsoft', 'Internet Explorer', 'Quick Launch'), 3], // и закрепы панели задач
  [app.getPath('desktop'), enabled ? 0 : 3],
];

// Разбор ярлыка через оболочку Windows занимает миллисекунды, поэтому сначала ищем папку Яндекс Музыки
// прямо в файле: путь лежит в нём в ANSI или UTF-16.
const TARGET_MARKS = [Buffer.from('YandexMusic', 'latin1'), Buffer.from('YandexMusic', 'utf16le')];
function mentionsYM(file) {
  try {
    const data = fs.readFileSync(file);
    return TARGET_MARKS.some((mark) => data.includes(mark));
  } catch {
    return false;
  }
}

function findShortcuts(dir, maxDepth, depth = 0, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory() && depth < maxDepth) findShortcuts(full, maxDepth, depth + 1, out);
    else if (e.isFile() && e.name.toLowerCase().endsWith('.lnk')) out.push(full);
  }
  return out;
}

// enabled — дописать порт в ярлыки Яндекс Музыки, иначе убрать. Возвращает изменённые ярлыки.
function patchShortcuts(port, enabled) {
  const { app, shell } = require('electron');
  const flag = `--remote-debugging-port=${port}`;
  const changed = [];
  for (const file of new Set(shortcutDirs(app, enabled).flatMap(([dir, depth]) => findShortcuts(dir, depth)))) {
    if (!mentionsYM(file)) continue;
    let link;
    try { link = shell.readShortcutLink(file); } catch { continue; }
    if (path.normalize(link.target || '').toLowerCase() !== EXE_PATH.toLowerCase()) continue;
    const args = (link.args || '').split(/\s+/).filter((a) => a && !a.startsWith('--remote-debugging-port='));
    if (enabled) args.push(flag);
    const next = args.join(' ');
    if (next === (link.args || '')) continue;
    if (shell.writeShortcutLink(file, 'update', { args: next })) changed.push(file);
  }
  return changed;
}

// Файл ресурса Яндекс Музыки (путь внутри app.asar/app) или null. Архив не удерживаем открытым (asar.js),
// иначе Яндекс Музыка не смогла бы обновиться, пока работает виджет.
function readAsset(relative) {
  const normalized = path.posix.normalize('/' + String(relative).replace(/\\/g, '/')).slice(1);
  if (!normalized || normalized.startsWith('..')) return null;
  try {
    return asar.readFile(ASAR_PATH, ASAR_APP_PREFIX + normalized);
  } catch {
    return null; // архива нет или его как раз заменяет обновление
  }
}

// Токены дизайн-системы берём прямо из CSS установленной версии приложения. Кэш живёт до обновления
// Яндекс Музыки: новая версия может принести новые токены.
let tokens = { stamp: null, css: '' };
function extractTokens() {
  const stamp = asar.stamp(ASAR_PATH);
  if (stamp && stamp === tokens.stamp) return tokens.css;
  const cssDir = ASAR_APP_PREFIX + '_next/static/css';
  const blocks = new Set();
  const tokenBlock = /(?:^|})\s*((?::root|\.ym-(?:dark|light)-theme|\.ym-font-music)\s*\{[^{}]*--ym-[^{}]*\})/g;
  try {
    for (const file of asar.list(ASAR_PATH, cssDir)) {
      if (!file.endsWith('.css')) continue;
      const css = asar.readFile(ASAR_PATH, `${cssDir}/${file}`)?.toString('utf8') || '';
      for (const m of css.matchAll(tokenBlock)) blocks.add(m[1]);
    }
  } catch {
    return tokens.css; // архив недоступен (идёт обновление) — отдаём прежние токены
  }
  tokens = { stamp, css: [...blocks].join('\n') };
  return tokens.css;
}

// Метка установленной версии ресурсов: изменилась — страницы виджета пора перечитать.
const assetsStamp = () => asar.stamp(ASAR_PATH);

module.exports = { isInstalled, isRunning, hasPortFlag, launch, relaunch, patchShortcuts, readAsset, extractTokens, assetsStamp };
