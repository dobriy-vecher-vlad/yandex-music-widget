// Установленное приложение Яндекс Музыки: путь, процессы, перезапуск с отладочным портом,
// чтение ресурсов из его app.asar (asar.js — без удержания архива).
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const asar = require('./asar');

const INSTALL_DIR = path.join(process.env.LOCALAPPDATA, 'Programs', 'YandexMusic');
const EXE_NAME = 'Яндекс Музыка.exe';
const EXE_PATH = path.join(INSTALL_DIR, EXE_NAME);
const ASAR_PATH = path.join(INSTALL_DIR, 'resources', 'app.asar');
const ASAR_APP_PREFIX = 'app/'; // ресурсы приложения лежат в папке app внутри архива

function isInstalled() {
  return fs.existsSync(EXE_PATH);
}

function isRunning() {
  return new Promise((resolve) => {
    // Опрос идёт каждые 2 с: зависший tasklist (медленный WMI) не должен копиться в процессах виджета
    execFile('tasklist', ['/FI', `IMAGENAME eq ${EXE_NAME}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }, (err, out) => {
      // tasklist пишет в OEM-кодировке консоли, кириллица в имени может не совпасть — ищем любую строку с .exe
      resolve(!err && /\.exe"/i.test(out));
    });
  });
}

// Запущена ли Яндекс Музыка с отладочным портом: в первые секунды после запуска порт ещё закрыт,
// и отличить её от запущенной без порта можно только по командной строке процесса.
function hasPortFlag(port) {
  const script = `(Get-CimInstance Win32_Process -Filter "Name='${EXE_NAME}'").CommandLine -join "\\n"`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 8000 }, (err, out) => {
      // не смогли спросить (медленный WMI, таймаут) — считаем, что порт есть: лучше не трогать работающую Яндекс Музыку
      resolve(err ? true : out.includes(`--remote-debugging-port=${port}`));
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
function launch(port) {
  const child = spawn(EXE_PATH, [`--remote-debugging-port=${port}`], { detached: true, stdio: 'ignore' });
  child.on('error', () => {}); // exe занят обновлением или удалён — не роняем виджет
  child.unref();
}

async function relaunch(port) {
  await kill();
  for (let i = 0; i < 20 && (await isRunning()); i++) await new Promise((r) => setTimeout(r, 150));
  launch(port);
}

// Обычный запуск exe второй раз просто разворачивает уже открытое окно (single instance).
function focus() {
  const child = spawn(EXE_PATH, [], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

// --- ярлыки Яндекс Музыки ---
// Чтобы Яндекс Музыка, открытая своим ярлыком («Пуск», рабочий стол, закреп на панели задач), сразу
// была доступна виджету, в ярлыки дописываем отладочный порт. Цель ярлыка не меняем — закреп на панели
// задач остаётся тем же значком, что и окно приложения. Обновление Яндекс Музыки может пересоздать
// ярлыки, поэтому виджет проверяет их при каждом запуске.
const shortcutDirs = (app) => [
  path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  path.join(process.env.APPDATA, 'Microsoft', 'Internet Explorer', 'Quick Launch'), // и закрепы панели задач
  app.getPath('desktop'),
];

function findShortcuts(dir, depth = 0, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory() && depth < 3) findShortcuts(full, depth + 1, out);
    else if (e.isFile() && e.name.toLowerCase().endsWith('.lnk')) out.push(full);
  }
  return out;
}

// enabled — дописать порт в ярлыки Яндекс Музыки, иначе убрать. Возвращает изменённые ярлыки.
function patchShortcuts(port, enabled) {
  const { app, shell } = require('electron');
  const flag = `--remote-debugging-port=${port}`;
  const changed = [];
  for (const file of [...new Set(shortcutDirs(app).flatMap((d) => findShortcuts(d)))]) {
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

module.exports = { EXE_PATH, isInstalled, isRunning, hasPortFlag, launch, relaunch, focus, patchShortcuts, readAsset, extractTokens };
