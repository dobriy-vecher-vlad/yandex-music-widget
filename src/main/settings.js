const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const HOTKEY_DEFAULTS = {
  toggle: 'Control+Alt+M', // показать, поднять или скрыть виджет
  play: null, next: null, prev: null, like: null, dislike: null, 'volume-up': null, 'volume-down': null,
};
const PLACES_LIMIT = 10; // для скольких наборов мониторов помним место виджета

const DEFAULTS = {
  // последнее место виджета; точное, вместе с размером окна, — в places
  x: null,
  y: null,
  places: {}, // набор мониторов (geometry.displayKey) → границы окна, которые выбрал пользователь
  mode: 'art', // art — квадратная обложка, bar — горизонтальная полоса
  panel: null, // null | 'queue' | 'lyrics' — раскрытая панель под обложкой
  pinned: true,
  taskbar: false, // кнопка виджета на панели задач (включается в меню трея)
  lyricsOnline: true, // искать текст в LRCLIB, если в Яндекс Музыке его нет
  discord: true, // статус «Слушает Яндекс Музыка» в Discord
  glow: true, // свечение цветами обложки, пульсирующее под бит
  glowLevel: 0.67, // яркость ореола 0..1; 0.67 — исходная яркость, 1 — в полтора раза ярче
  videoCovers: true, // видеообложки треков вместо картинки в большом режиме
  trackToasts: false, // уведомление Windows о новом треке, пока виджет скрыт
  hotkeys: HOTKEY_DEFAULTS, // действие → сочетание в формате Electron или null
  // запуск вместе с Яндекс Музыкой: виджет ждёт её в фоне с входа в Windows и показывается, когда она
  // открыта, а в её ярлыки дописан порт для виджета (см. linkWithYM в main.js)
  linked: true,
  hidden: false, // виджет был скрыт пользователем при выходе: после обновления он не должен появиться сам
  asleep: false, // выбран пункт «Закрыть до запуска Яндекс Музыки»: переживает обновление виджета
  dims: {}, // artWidth, panelHeight, barWidth — пределы и значения по умолчанию в geometry.js
};

const file = () => path.join(app.getPath('userData'), 'settings.json');

// Повреждённый или чужой файл не должен ломать запуск: неизвестные значения заменяем значениями по умолчанию.
function sanitize(raw) {
  const s = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
  if (!['art', 'bar'].includes(s.mode)) s.mode = DEFAULTS.mode;
  if (![null, 'queue', 'lyrics'].includes(s.panel)) s.panel = null;
  if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) { s.x = null; s.y = null; }
  for (const key of ['pinned', 'taskbar', 'lyricsOnline', 'discord', 'glow', 'videoCovers', 'trackToasts', 'linked', 'hidden', 'asleep']) s[key] = typeof s[key] === 'boolean' ? s[key] : DEFAULTS[key];
  s.glowLevel = Number.isFinite(s.glowLevel) ? Math.min(1, Math.max(0, s.glowLevel)) : DEFAULTS.glowLevel;
  if (!s.dims || typeof s.dims !== 'object') s.dims = {};
  s.places = Object.fromEntries(Object.entries(isObject(s.places) ? s.places : {}).filter(([, b]) => isBounds(b)).slice(-PLACES_LIMIT));
  const hotkeys = isObject(s.hotkeys) ? s.hotkeys : {};
  s.hotkeys = Object.fromEntries(Object.entries(HOTKEY_DEFAULTS).map(([action, def]) => {
    const value = hotkeys[action];
    return [action, value === null || (typeof value === 'string' && value) ? value : def];
  }));
  return s;
}

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isBounds = (b) => isObject(b) && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(b[k]));

// Запоминает место виджета для набора мониторов; самые давние наборы забываются.
function rememberPlace(settings, key, bounds) {
  const { [key]: _old, ...rest } = settings.places;
  settings.places = Object.fromEntries([...Object.entries(rest), [key, { ...bounds }]].slice(-PLACES_LIMIT));
  settings.x = bounds.x;
  settings.y = bounds.y;
}

function load() {
  try {
    // файл, сохранённый Блокнотом или PowerShell, может начинаться с BOM
    return sanitize(JSON.parse(fs.readFileSync(file(), 'utf8').replace(/^﻿/, '')));
  } catch {
    return sanitize(null);
  }
}

let saveTimer = null;
let pending = null;

// Пишем во временный файл и переименовываем: обрыв на середине записи не оставит битый settings.json.
function write() {
  clearTimeout(saveTimer);
  if (!pending) return;
  const data = JSON.stringify(pending, null, 2);
  pending = null;
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file() + '.tmp', data);
    fs.renameSync(file() + '.tmp', file());
  } catch (e) {
    console.warn('settings: не удалось сохранить', e.message);
  }
}

function save(settings) {
  pending = settings;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(write, 300);
}

module.exports = { load, save, flush: write, sanitize, rememberPlace };
