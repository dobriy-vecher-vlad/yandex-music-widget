// Глобальные горячие клавиши и окно, где их меняют. Сочетания лежат в settings.hotkeys в формате
// Electron («Control+Alt+M»), действия выполняет main через onAction.
const path = require('path');
const { BrowserWindow, globalShortcut, ipcMain } = require('electron');
const { log } = require('./log');

const ACTIONS = [
  ['toggle', 'Показать или скрыть виджет'],
  ['play', 'Пауза / играть'],
  ['next', 'Следующий трек'],
  ['prev', 'Предыдущий трек'],
  ['like', 'Нравится'],
  ['dislike', 'Не нравится'],
  ['volume-up', 'Громче'],
  ['volume-down', 'Тише'],
];

let settings = null;
let onAction = () => {};
let onChange = () => {};
let active = false; // виджет не «закрыт до запуска Яндекс Музыки»
let capturing = false; // пользователь вводит сочетание: свои сочетания не должны срабатывать
let busy = new Set(); // действия, чьё сочетание заняла другая программа
let win = null;

function apply() {
  globalShortcut.unregisterAll();
  busy = new Set();
  if (!active || capturing) return;
  for (const [action] of ACTIONS) {
    const accelerator = settings.hotkeys[action];
    if (!accelerator) continue;
    let ok = false;
    try { ok = globalShortcut.register(accelerator, () => onAction(action)); } catch { /* сочетание не разобрать */ }
    if (ok) continue;
    busy.add(action);
    log(`сочетание ${accelerator} занято другой программой или не подходит`);
  }
}

const snapshot = () => ACTIONS.map(([action, label]) => ({ action, label, accelerator: settings.hotkeys[action], busy: busy.has(action) }));

function setActive(value) {
  active = value;
  apply();
}

// Одно сочетание — одно действие: у прежнего действия оно снимается.
function assign(action, accelerator) {
  if (!ACTIONS.some(([known]) => known === action)) return;
  const value = typeof accelerator === 'string' && accelerator ? accelerator : null;
  const next = { ...settings.hotkeys };
  for (const key of Object.keys(next)) if (value && next[key] === value) next[key] = null;
  next[action] = value;
  settings.hotkeys = next;
  onChange();
}

function setCapturing(value) {
  if (capturing === value) return;
  capturing = value;
  apply();
}

function openWindow({ icon, theme }) {
  if (win) return win.show();
  win = new BrowserWindow({
    width: 460,
    height: 492,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    title: 'Горячие клавиши',
    icon,
    show: false,
    backgroundColor: theme === 'light' ? '#ffffff' : '#0d0d0d',
    webPreferences: {
      preload: path.join(__dirname, '..', 'hotkeys', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, '..', 'hotkeys', 'hotkeys.html'), { query: { theme: theme === 'light' ? 'light' : 'dark' } });
  win.once('ready-to-show', () => win?.show());
  win.on('blur', () => setCapturing(false));
  win.on('closed', () => {
    win = null;
    setCapturing(false);
  });
}

function init(options) {
  ({ settings, onAction, onChange } = options);
  ipcMain.handle('hotkeys:list', () => snapshot());
  ipcMain.handle('hotkeys:capture', (_e, value) => setCapturing(Boolean(value)));
  ipcMain.handle('hotkeys:set', (_e, action, accelerator) => {
    assign(action, accelerator);
    capturing = false;
    apply();
    return snapshot();
  });
}

module.exports = { init, setActive, openWindow, window: () => win };
