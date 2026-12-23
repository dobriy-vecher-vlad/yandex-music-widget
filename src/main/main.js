const path = require('path');
const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, powerMonitor, protocol, screen } = require('electron');

const ym = require('../ym/app');
const { Bridge } = require('../ym/bridge');
const lrclib = require('../lyrics/lrclib');
const discord = require('../discord/presence');
const glow = require('./glow');
const popup = require('./popup');
const hotkeys = require('./hotkeys');
const toasts = require('./toasts');
const trackMenu = require('./track-menu');
const updater = require('./updater');
const settingsStore = require('./settings');
const geo = require('./geometry');
const win32 = require('./win32');
const { log } = require('./log');

const CDP_PORT = 9339;
const STATUS_POLL_MS = 2000;
const PORT_WAIT_MS = 20 * 1000; // столько ждём, пока Яндекс Музыка, запущенная с портом, его откроет
const LINK_DELAY_MS = 3000; // ярлыки проверяем, когда виджет уже на экране: обход занимает время
const DISPLAY_SETTLE_MS = 500; // при смене мониторов Windows присылает несколько событий подряд
// Окно, которое тоже держится поверх всех (игра в окне без рамки, оверлей), открывшись позже, ложится
// выше виджета, и Windows сама его уже не поднимет. Пока включено закрепление, виджет дважды в секунду
// спрашивает у Windows, не накрыт ли он, и если накрыт — поднимается. Без koffi — просто поднимается
// раз в 1,5 с вслепую.
const COVER_CHECK_MS = 500;
const HEAL_CHECK_MS = 3000; // самопроверка окна виджета глазами Windows (см. heal)
// Меню и всплывающие окна, открывшиеся под закреплённым виджетом, поднимаем над ним (liftPopups).
const POPUP_CHECK_MS = 150;
const BLIND_RAISE_MS = 1500;
const ICON_PATH = path.join(__dirname, '..', '..', 'build', 'icon.ico');

const MIME = {
  '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.png': 'image/png', '.webp': 'image/webp',
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'ymw', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

// Chromium считает полностью закрытое окно невидимым и выбрасывает его картинку. Прозрачное окно
// виджета после этого, поднявшись над игрой, оставалось пустым — видна была только подложка.
// Виджет маленький, рисовать его всегда почти ничего не стоит.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

// Папка настроек не зависит от productName: у установленной копии и у запуска из исходников она общая.
app.setPath('userData', path.join(app.getPath('appData'), 'yandex-music-widget'));

// Второй копии виджета дальше идти нельзя: app.quit() до готовности не останавливает код ниже, и она
// успевала создать окно, значок в трее и подключиться к Яндекс Музыке. Первая копия покажет себя сама.
if (!app.requestSingleInstanceLock()) app.exit(0);
const APP_ID = 'io.github.dobriy-vecher-vlad.yandex-music-widget'; // тот же appId, что в package.json → build
app.setAppUserModelId(APP_ID);

let win = null;
let glowWin = null;
let tray = null;
let settings = settingsStore.load();
settings.dims = geo.normalizeDims(settings.dims);
let bridge = null;
let status = 'connecting';
let lastState = null;
let drag = null;
let resizing = null; // исходные границы, курсор и размеры на начало жеста изменения размера
// Место, которое выбрал пользователь (перетащил или растянул окно). Размер окна меняется и сам: панель,
// режим, экран состояния, — и каждый раз считается отсюда. Поэтому виджет, которому панель не поместилась
// и он поднялся выше, после её закрытия возвращается на прежнее место.
let home = null;
let placed = null; // границы, которые мы сами задали окну (см. boundsNow)
let exiting = false; // приложение завершается: окна можно закрывать по-настоящему
let pageStamp = null; // с какой версией ресурсов Яндекс Музыки загружены страницы (syncAssets)
let view = 'status'; // status — экран состояния фиксированного размера, player — сам плеер
// Должен ли виджет быть на экране по нашей воле. Если Windows спрятала окно, а мы его не прятали,
// самопроверка (heal) показывает его снова.
let wantShown = false;
// Связка с Яндекс Музыкой (settings.linked). Windows запускает виджет при входе с --background: он
// ждёт в трее, появляется, когда Яндекс Музыка открыта и подключена, и прячется, когда её закрыли.
// После тихого обновления установщик запускает виджет с --updated: ведём себя так же, как при входе
// в Windows, — Яндекс Музыку сами не открываем, показываемся, когда она подключится.
const AT_LOGIN = process.argv.includes('--background');
const UPDATED = process.argv.includes('--updated');
const BACKGROUND = AT_LOGIN || UPDATED;
// виджет спрятан, потому что Яндекс Музыка не запущена; без связки показать его потом было бы некому
// виджет обновился, пока пользователь держал его скрытым
const startHidden = UPDATED && settings.hidden;
let followHidden = BACKGROUND && settings.linked && !startHidden;
// «Закрыть до запуска Яндекс Музыки»: виджет и значок в трее убраны, процесс ждёт следующего её
// открытия. armed — её уже видели закрытой, и следующий запуск разбудит виджет.
let sleeping = null; // null — не спит, иначе { armed }
let ymWasRunning = null; // запущена ли она была при прошлой проверке; null — проверок ещё не было
let ymSeenRunning = false; // видели её запущенной с тех пор, как виджет последний раз спрятался
let relaunchedAt = 0; // когда мы сами перезапускали Яндекс Музыку с портом
let portFlag = null; // { set, until }: запущена ли она с портом и до какого времени ждать, что он откроется
const RELAUNCH_GUARD_MS = 30 * 1000;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// --- ресурсы Яндекс Музыки: ymw://ym/<путь внутри app.asar/app>, ymw://tokens/tokens.css ---
function registerAssetProtocol() {
  protocol.handle('ymw', (request) => {
    const url = new URL(request.url);
    const headers = { 'Access-Control-Allow-Origin': '*' };
    if (url.host === 'tokens') {
      return new Response(ym.extractTokens(), { headers: { ...headers, 'Content-Type': 'text/css' } });
    }
    const relative = url.host === 'ym' ? decodeURIComponent(url.pathname) : null;
    const data = relative && ym.readAsset(relative);
    if (!data) return new Response('not found', { status: 404 });
    const type = MIME[path.extname(relative)] || 'application/octet-stream';
    return new Response(data, { headers: { ...headers, 'Content-Type': type } });
  });
}

// --- место и размер окна ---
const displayKey = () => geo.displayKey(screen.getAllDisplays());

// Место для нынешнего набора мониторов: запомненное для него, иначе — нынешнее, поправленное под экран.
function findHome() {
  const saved = settings.places[displayKey()];
  if (saved) return geo.clampToArea(saved);
  const area = screen.getPrimaryDisplay().workArea;
  const size = geo.sizeFor(settings.mode, settings.panel, settings.dims, 'player', area);
  if (settings.x == null) return { ...geo.defaultPosition(size), ...size };
  if (home) return geo.clampToArea(home);
  // Настройки прежних версий: только координаты, сохранённые то с размером плеера, то экрана состояния.
  const player = { x: settings.x, y: settings.y, ...size };
  const fitted = geo.clampToArea(player);
  if (fitted.x === player.x && fitted.y === player.y) return player;
  return geo.resizeAnchored({ x: settings.x, y: settings.y, ...geo.sizeFor(null, null, null, 'status') }, size);
}

function setHome(bounds) {
  home = bounds;
  settingsStore.rememberPlace(settings, displayKey(), bounds);
  settingsStore.save(settings);
}

// Границы окна для текущего вида: экрана состояния или плеера в выбранном режиме.
const viewBounds = () => geo.resizeAnchored(home, geo.sizeFor(settings.mode, settings.panel, settings.dims, view, geo.workAreaFor(home)));

// Где окно сейчас. Ответ Windows округлён (geo.near), и если каждый раз отсчитывать от него, окно при
// масштабе 125–175% растёт на пиксель за каждую перерисовку. Поэтому пока окно там, куда мы его поставили,
// отвечаем точными границами, а если его сдвинула сама Windows — настоящими.
function boundsNow() {
  const actual = win.getBounds();
  if (!placed || !geo.near(placed, actual)) placed = actual;
  return placed;
}

function place(bounds) {
  placed = bounds;
  win.setBounds(bounds);
}

function glide(bounds, duration) {
  geo.animateBounds(win, bounds, duration);
  placed = bounds;
}

let displayTimer = null;
function onDisplaysChanged() {
  clearTimeout(displayTimer);
  displayTimer = setTimeout(() => {
    if (!win || drag || resizing) return;
    home = findHome();
    geo.cancelAnimation(win);
    place(viewBounds());
    heal('смена параметров экрана');
  }, DISPLAY_SETTLE_MS);
}

// --- окно ---
function createWindow() {
  home = findHome();
  if (settings.x != null) settingsStore.rememberPlace(settings, displayKey(), home);
  const bounds = viewBounds();
  placed = bounds;
  pageStamp = ym.assetsStamp();

  // Подложка с ореолом создаётся первой: виджет — её дочернее окно и поэтому всегда над ней.
  // Исключение — режим с кнопкой на панели задач: у дочернего окна кнопки быть не может,
  // поэтому там виджет самостоятельный, а порядок «подложка под виджетом» держит restack().
  glowWin = glow.create();
  win = new BrowserWindow({
    ...bounds,
    parent: settings.taskbar ? undefined : glowWin,
    frame: false,
    // Прозрачное окно без системной рамки: углы и обводку рисует CSS, тень — окно ореола под виджетом.
    // Системная рамка Windows 11 давала скругление только вместе со своей тенью, а та затеняла
    // дорисованный в окне ореола круг таймлайна. Изменение размера за края — своё (resize:* в IPC).
    transparent: true,
    hasShadow: false,
    thickFrame: false,
    resizable: false,
    maximizable: false,
    // со значком на панели задач «скрыть» сворачивает окно, чтобы кнопка на панели оставалась
    minimizable: settings.taskbar,
    fullscreenable: false,
    skipTaskbar: !settings.taskbar,
    icon: ICON_PATH,
    alwaysOnTop: settings.pinned,
    show: false,
    backgroundColor: '#00000000',
    title: 'Yandex Music Widget',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      // Как у подложки: Chromium никогда не считает страницу виджета скрытой и не выбрасывает её
      // картинку. Без этого после игры на весь экран окно виджета возвращалось пустым — оставалась
      // видна только подложка, у которой этот флаг был с самого начала. Пока виджет скрыт,
      // renderer сам останавливает свой цикл кадров (ui:shown).
      backgroundThrottling: false,
    },
  });
  if (settings.pinned) win.setAlwaysOnTop(true, 'floating');
  glow.attach(win, { pinned: settings.pinned, glow: settings.glow, glowLevel: settings.glowLevel });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    if (followHidden) return; // запуск в фоне: покажемся, когда подключится Яндекс Музыка
    if (startHidden) {
      if (settings.taskbar) win.minimize(); // кнопка на панели задач остаётся, как и была
      return;
    }
    wantShown = true;
    win.showInactive();
  });
  // с кнопкой на панели задач сворачивание — это и есть «скрыть» (щелчок по кнопке, hideWidget)
  // без кнопки окно не сворачивается вовсе, и если его свернула система — самопроверка вернёт его
  win.on('minimize', () => { if (settings.taskbar) wantShown = false; });
  win.on('restore', () => {
    wantShown = true;
    // Свёрнутому окну Windows новых границ не присваивает: пока оно было свёрнуто или сворачивалось,
    // вид мог смениться, а перемещение — не закончиться.
    if (drag || resizing) return;
    geo.cancelAnimation(win);
    place(viewBounds());
  });
  // Alt+F4 и «Закрыть окно» на панели задач прячут виджет в трей. Закрытое окно оставило бы на экране
  // одно свечение, а меню трея обращалось бы к окну, которого уже нет.
  win.on('close', (e) => {
    if (exiting) return;
    e.preventDefault();
    concealWidget();
  });
  win.on('closed', () => { win = null; });
  // Зависшая страница виджета: ждём немного и, если не ожила, перезагружаем.
  let hung = false;
  win.on('unresponsive', () => {
    hung = true;
    log('страница виджета не отвечает');
    setTimeout(() => { if (hung && win && !win.isDestroyed()) win.reload(); }, 5000);
  });
  win.on('responsive', () => { hung = false; });
  popup.create({
    parent: win,
    onSet: (kind, value) => send('ui:pop-set', { kind, value }),
    onActive: (active) => send('ui:popping', active),
  });
  for (const event of ['hide', 'minimize']) win.on(event, () => popup.hide());
  for (const event of ['show', 'hide', 'minimize', 'restore']) {
    win.on(event, () => {
      syncMeter();
      send('ui:shown', isShown());
    });
  }
  // подложка, показанная заново, ложится поверх виджета — возвращаем виджет наверх
  for (const event of ['show', 'restore', 'focus']) win.on(event, () => setImmediate(restack));
  // После сворачивания и скрытия перерисовываем окно целиком, чтобы не остаться пустым. Одного invalidate
  // мало: прозрачное окно могло вернуться без картинки, и на экране оставалось одно свечение. Поэтому, когда
  // анимация разворачивания закончится, ещё и пересоздаём поверхность окна (forceRepaint).
  let repaintTimer = null;
  for (const event of ['show', 'restore']) {
    win.on(event, () => {
      win.webContents.invalidate();
      clearTimeout(repaintTimer);
      repaintTimer = setTimeout(() => { if (isShown()) forceRepaint(); }, 350);
    });
  }
  // щелчок по кнопке на панели задач разворачивает окно — заодно поднимаем его наверх
  win.on('restore', raise);
}

// Стили, шрифты и иконки страницы берут из Яндекс Музыки. Её установили или обновили уже при запущенном
// виджете — перечитываем страницы, иначе виджет остался бы без иконок и цветов до перезапуска.
function syncAssets() {
  const stamp = ym.assetsStamp();
  if (!win || !stamp || stamp === pageStamp) return;
  pageStamp = stamp;
  log('ресурсы Яндекс Музыки изменились — перечитываю оформление');
  drag = resizing = null;
  win.webContents.reloadIgnoringCache();
  popup.reload();
}

// Упавшую страницу загружаем заново, но не бесконечно: если падает раз за разом, перезагрузка не поможет.
const CRASH_LIMIT = 3;
let crashes = [];
function reviveContents(contents) {
  const now = Date.now();
  crashes = crashes.filter((at) => now - at < 60 * 1000);
  if (crashes.length >= CRASH_LIMIT) return log('страницы падают раз за разом — больше не перезагружаю');
  crashes.push(now);
  drag = resizing = null;
  contents.reload();
}

// Подложка — сразу под виджетом. Для дочернего окна это делает Windows, для самостоятельного — мы.
function restack() {
  if (!isShown()) return;
  if (win32.available() && glowWin?.isVisible()) {
    // точно: подложка ложится сразу под виджет, сколько бы окон между ними ни было
    win32.placeBelow(glowWin, win);
    return;
  }
  glow.toTop();
  win.moveTop();
}

// Виден ли виджет на экране: показан и не свёрнут.
const isShown = () => Boolean(win && win.isVisible() && !win.isMinimized());

// Поднимает подложку и виджет над всеми окнами «поверх всех», не забирая фокус.
function raise() {
  if (!isShown() || !settings.pinned) return;
  glow.raise();
  win.setAlwaysOnTop(true, 'floating');
  restack();
  // SetWindowPos(HWND_TOPMOST) напрямую: надёжнее moveTop против окна, которое само держится сверху
  win32.bringToTop(win);
  restack();
}

// Самопроверка глазами Windows. Electron может считать окно видимым, а Windows — нет, или Windows
// могла спрятать окно сама: тогда остаётся одна подложка без виджета. Проверяем, что виджет, который
// должен быть на экране, действительно виден, не спрятан DWM, подложка не свёрнута и лежит под ним,
// а страница не считает себя скрытой. Расхождения чиним и пишем в журнал с причиной.
let healing = false;
async function heal(reason) {
  if (healing || !win || !wantShown || !win32.available()) return;
  healing = true;
  try {
    const problems = [];
    const glowMinimized = Boolean(glowWin?.isMinimized());
    if (glowMinimized) problems.push('подложка свёрнута — Windows прячет вместе с ней и виджет');
    if (!isShown()) problems.push(win.isMinimized() ? 'виджет свёрнут' : 'Windows спрятала виджет');
    const info = win32.inspect(win, glowWin);
    // Windows могла скрыть или свернуть окно сама (вместе со свёрнутым владельцем, Win+D), не сказав Electron
    const hiddenByWindows = isShown() && (!info.visible || info.iconic);
    if (hiddenByWindows) problems.push(info.iconic ? 'Windows свернула виджет без ведома Electron' : 'Windows скрыла виджет без ведома Electron');
    if (isShown() && info.cloaked) problems.push('окно спрятано DWM');
    if (isShown() && info.glowAbove) problems.push('подложка выше виджета');
    if (!glow.isInSync()) problems.push('подложка разошлась с виджетом по положению или видимости');
    // страница могла остановить свой цикл кадров: ей не пришло «показан», пока Windows возвращала окно
    if (isShown()) send('ui:shown', true);
    const page = isShown()
      ? await Promise.race([
        win.webContents.executeJavaScript('document.visibilityState'),
        new Promise((resolve) => setTimeout(() => resolve('не отвечает'), 2000)),
      ]).catch(() => '?')
      : 'visible';
    if (!win || !wantShown) return; // пока спрашивали страницу, виджет закрыли или спрятали
    if (page !== 'visible') problems.push(`страница: ${page}`);
    if (!problems.length) return;

    log(`самопроверка (${reason}): ${problems.join('; ')} — восстанавливаю`);
    glow.resync();
    if (glowMinimized) {
      glowWin.restore();
      glowWin.showInactive();
    }
    if (win.isMinimized()) win.restore();
    if (!isShown() || hiddenByWindows || info.cloaked || page !== 'visible') {
      win.hide();
      win.showInactive();
    }
    if (settings.pinned) {
      win.setAlwaysOnTop(true, 'floating');
      win32.bringToTop(win);
    }
    restack();
    forceRepaint();
  } catch (e) {
    log(`самопроверка (${reason}) не удалась: ${e.message}`);
  } finally {
    healing = false;
  }
}

// Прозрачное окно после игры на весь экран, сна или блокировки может остаться с пустой картинкой, хотя
// Windows и Electron считают его видимым: тогда видна одна подложка. Невидимое для пользователя изменение
// размера на 1 px туда и обратно заставляет Chromium пересоздать поверхность окна.
function forceRepaint() {
  if (!win || win.isDestroyed()) return;
  if (!drag && !resizing && isShown() && !geo.isAnimating(win)) {
    const b = boundsNow();
    win.setBounds({ ...b, width: b.width + 1 });
    win.setBounds(b);
  }
  win.webContents.invalidate();
  win32.redraw(win);
}

// свои окна (подложка, слайдер над кнопкой) перекрытием не считаются
const ownWindows = () => [win, glowWin, popup.window()];

// Закреплённый виджет не должен лежать поверх меню и всплывающих окон других программ и Windows.
function liftPopups() {
  if (settings.pinned && isShown()) win32.liftPopupsAbove(win, ownWindows());
}
const isCovered = () => isShown() && Boolean(win32.coveringWindow(win, ownWindows()));

// Поднимаемся, только когда нас действительно накрыли: так виджет не дёргает окна понапрасну.
// В журнал пишем, чьё окно накрыло виджет и сколько подъёмов понадобилось, чтобы вернуться наверх.
let cover = { hwnd: 0, raises: 0 };
function keepOnTop() {
  if (!settings.pinned || !isShown()) return;
  const hwnd = win32.coveringWindow(win, ownWindows());
  if (!hwnd) {
    if (cover.hwnd) {
      log(`снова сверху, подъёмов: ${cover.raises}`);
      heal('после перекрытия');
      win.webContents.invalidate();
    }
    cover = { hwnd: 0, raises: 0 };
    return;
  }
  if (hwnd !== cover.hwnd) {
    const d = win32.describe(hwnd);
    log(`накрыт окном «${d.title}» (класс ${d.cls}, процесс ${d.pid})`);
    cover = { hwnd, raises: 0 };
  }
  cover.raises++;
  raise();
}

function showWidget() {
  if (!win) return createWindow();
  wantShown = true;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.showInactive();
  if (settings.pinned) raise();
  else surface();
}

// Без закрепления — только поднять над текущими окнами.
function surface() {
  win32.bringToTop(win);
  win.setAlwaysOnTop(false);
  restack(); // после подъёма: самостоятельный виджет (кнопка на панели задач) подложку за собой не тянет
}

function hideWidget() {
  if (!win) return;
  wantShown = false;
  popup.hide();
  if (settings.taskbar) win.minimize();
  else win.hide();
}

// Прячет целиком, без сворачивания: кнопка на панели задач тоже пропадает.
function concealWidget() {
  wantShown = false;
  popup.hide();
  win?.hide();
}

// Ctrl+Alt+M, щелчок по значку в трее: скрытый виджет — показать, перекрытый — поднять, видимый — скрыть.
function toggleVisible() {
  if (!isShown()) return showWidget();
  if (isCovered()) {
    if (settings.pinned) raise();
    else surface();
    return;
  }
  hideWidget();
}

function setTaskbar(enabled) {
  settings.taskbar = enabled;
  settingsStore.save(settings);
  rebuildTrayMenu();
  if (!win) return;
  // без кнопки на панели свёрнутый виджет было бы не вернуть — разворачиваем и прячем как обычно
  if (!enabled && win.isMinimized()) {
    win.restore();
    win.hide();
    wantShown = false;
  }
  win.setParentWindow(enabled ? null : glowWin);
  win.setMinimizable(enabled);
  win.setSkipTaskbar(!enabled);
  restack();
}

function applyLayout(mode, panel) {
  popup.hide();
  settings.mode = mode;
  settings.panel = mode === 'art' ? panel : null;
  resizeToView();
  send('ui:layout', { mode: settings.mode, panel: settings.panel });
}

// Окно принимает размер текущего вида.
function resizeToView() {
  settingsStore.save(settings); // режим и панель
  // посреди жеста размер задаёт он; нужный вид окно примет, когда жест закончится (settle)
  if (win && !drag && !resizing) glide(viewBounds());
}

// Жест закончился: запоминаем место и приводим окно к размеру вида — за время жеста вид мог смениться.
function settle() {
  setHome(geo.clampToArea(boundsNow()));
  const target = viewBounds();
  const now = boundsNow();
  if (['x', 'y', 'width', 'height'].some((k) => target[k] !== now[k])) glide(target, 160);
}

// Плеер показываем, только когда есть связь и трек; иначе — экран состояния (как renderStatus в renderer.js).
function syncView() {
  const next = status === 'connected' && lastState?.ready && lastState.track ? 'player' : 'status';
  if (next === view) return;
  view = next;
  resizeToView();
}

function setPinned(pinned) {
  settings.pinned = pinned;
  win?.setAlwaysOnTop(pinned, 'floating');
  glow.setPinned(pinned);
  settingsStore.save(settings);
  send('ui:pinned', pinned);
  rebuildTrayMenu();
}

function setGlow(enabled) {
  settings.glow = enabled;
  settingsStore.save(settings);
  glow.setEnabled(enabled);
  send('ui:glow', enabled);
  rebuildTrayMenu();
  syncMeter();
}

// Уровень басов снимаем, только когда его есть кому показать.
function syncMeter() {
  if (!bridge?.connected) return;
  const enabled = Boolean(settings.glow && isShown());
  bridge.act('meter', [enabled]).catch(() => {});
}

function setDiscord(enabled) {
  settings.discord = enabled;
  settingsStore.save(settings);
  discord.setEnabled(enabled);
  rebuildTrayMenu();
}

function setVideoCovers(enabled) {
  settings.videoCovers = enabled;
  settingsStore.save(settings);
  send('ui:video-covers', enabled);
  rebuildTrayMenu();
}

function setLyricsOnline(enabled) {
  settings.lyricsOnline = enabled;
  settingsStore.save(settings);
  send('ui:lyrics-online', enabled); // «не найден» мог устареть — страница спросит текст заново
  rebuildTrayMenu();
}

function setTrackToasts(enabled) {
  settings.trackToasts = enabled;
  settingsStore.save(settings);
  rebuildTrayMenu();
}

// Горячая клавиша: команды плееру выполняет страница виджета, как нажатия её кнопок, — даже скрытая.
function onHotkey(action) {
  if (action === 'toggle') toggleVisible();
  else send('ui:command', action);
}

// --- трей ---
function rebuildTrayMenu() {
  if (!tray) return;
  // проверка обновлений и её состояние; скачанное обновление поставится само, когда музыка не играет
  const update = updater.menuItem();
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Показать / скрыть', accelerator: settings.hotkeys.toggle || undefined, click: toggleVisible },
    { label: 'Поверх всех окон', type: 'checkbox', checked: settings.pinned, click: (i) => setPinned(i.checked) },
    { label: 'Показывать на панели задач', type: 'checkbox', checked: settings.taskbar, click: (i) => setTaskbar(i.checked) },
    { label: 'Свечение под музыку', type: 'checkbox', checked: settings.glow, click: (i) => setGlow(i.checked) },
    { label: 'Видеообложки', type: 'checkbox', checked: settings.videoCovers, click: (i) => setVideoCovers(i.checked) },
    { label: 'Искать текст в LRCLIB', type: 'checkbox', checked: settings.lyricsOnline, click: (i) => setLyricsOnline(i.checked) },
    { label: 'Статус в Discord', type: 'checkbox', visible: discord.configured(), checked: settings.discord, click: (i) => setDiscord(i.checked) },
    { label: 'Уведомлять о новом треке, когда виджет скрыт', type: 'checkbox', checked: settings.trackToasts, click: (i) => setTrackToasts(i.checked) },
    { label: 'Горячие клавиши…', click: () => hotkeys.openWindow({ icon: ICON_PATH, theme: lastState?.theme }) },
    { label: 'Открыть Яндекс Музыку', click: () => ym.launch(CDP_PORT) },
    { type: 'separator' },
    // автозапуск имеет смысл только у установленной копии: из исходников в реестр попал бы electron.exe
    { label: 'Запускать вместе с Яндекс Музыкой', type: 'checkbox', visible: app.isPackaged,
      checked: settings.linked, click: (i) => setLinked(i.checked) },
    ...(update ? [update] : []),
    // При связке можно закрыть виджет до следующего открытия Яндекс Музыки (процесс ждёт её в фоне)
    // или целиком — тогда он вернётся при следующем входе в Windows или запуске вручную.
    ...(isLinked() ? [{ label: 'Закрыть до запуска Яндекс Музыки', click: sleep }] : []),
    { label: isLinked() ? 'Закрыть целиком' : 'Выход', click: () => { log('выход из меню трея'); app.quit(); } },
  ]));
}

function createTray() {
  tray = new Tray(ICON_PATH);
  tray.setToolTip('Yandex Music Widget');
  tray.on('click', toggleVisible);
  rebuildTrayMenu();
}

// --- связь с Яндекс Музыкой ---
function setStatus(next) {
  if (status === next) return;
  status = next;
  if (status !== 'not-installed') syncAssets();
  send('ym:status', status);
  syncView();
}

// Что сейчас с Яндекс Музыкой; null — узнать не удалось, остаётся прежний статус.
async function detectStatus() {
  if (bridge.connected || (ym.isInstalled() && await bridge.isPortOpen())) {
    portFlag = { set: true, until: Date.now() + PORT_WAIT_MS };
    return bridge.connected ? 'connected' : 'connecting';
  }
  if (!ym.isInstalled()) return 'not-installed';
  const running = await ym.isRunning();
  if (running === null) return null;
  if (!running) {
    portFlag = null;
    return 'not-running';
  }
  // В первые секунды порт закрыт и у запущенной с ним Яндекс Музыки: смотрим на командную строку, иначе
  // при каждом запуске мелькало бы «запущена без доступа для виджета».
  portFlag ||= { set: await ym.hasPortFlag(CDP_PORT), until: Date.now() + PORT_WAIT_MS };
  return portFlag.set && Date.now() < portFlag.until ? 'connecting' : 'no-port';
}

// Проверка с tasklist может идти дольше интервала опроса — следующая не начинается, пока идёт прежняя.
let refreshing = false;
async function refreshStatus() {
  if (refreshing) return;
  refreshing = true;
  try {
    const detected = await detectStatus();
    // подключились, пока шла проверка, — её ответ уже устарел
    const next = bridge.connected ? 'connected' : detected;
    if (!next) return;
    setStatus(next);
    followYM();
  } finally {
    refreshing = false;
  }
}

// Связка: виджет появляется и прячется вслед за Яндекс Музыкой.
function followYM() {
  const running = status !== 'not-running' && status !== 'not-installed';
  const wasRunning = ymWasRunning;
  ymWasRunning = running;
  if (running) ymSeenRunning = true;
  if (!settings.linked) return;
  if (sleeping) {
    if (!running) sleeping.armed = true;
    else if (sleeping.armed && status === 'connected') wake('Яндекс Музыку открыли снова');
  }
  if (status === 'connected' && followHidden && !sleeping) {
    followHidden = false;
    log('Яндекс Музыка подключена — показываю виджет');
    showWidget();
  }
  // закрыли Яндекс Музыку — прячемся в трей; свой перезапуск её с портом не в счёт
  if (!running && ymSeenRunning && !followHidden && Date.now() - relaunchedAt > RELAUNCH_GUARD_MS) {
    followHidden = true;
    ymSeenRunning = false;
    lastState = null;
    log('Яндекс Музыка закрыта — прячу виджет');
    // прячем целиком, а не сворачиваем: кнопке виджета на панели задач без Яндекс Музыки делать нечего
    concealWidget();
  }
  // Её открыли без порта (ярлык, который мы не поправили, автозапуск, ссылка) — только что, пока ничего
  // не играет, перезапускаем с портом. Уже работающую без порта не трогаем: там кнопка на экране состояния.
  // После обновления виджета (--updated) она могла играть всё это время, поэтому «только что» — лишь при
  // входе в Windows.
  const fresh = wasRunning === false || (wasRunning === null && AT_LOGIN);
  if (status === 'no-port' && fresh && Date.now() - relaunchedAt > RELAUNCH_GUARD_MS) {
    log('Яндекс Музыка открыта без порта для виджета — перезапускаю её с портом');
    relaunchYM();
  }
}

// Свой перезапуск Яндекс Музыки: на эти секунды она пропадает из процессов, и связка не должна
// принять это за её закрытие и прятать виджет.
async function relaunchYM() {
  relaunchedAt = Date.now();
  await ym.relaunch(CDP_PORT);
  // иначе остался бы ответ про прежний, закрытый процесс: «запущена без порта»
  portFlag = { set: true, until: Date.now() + PORT_WAIT_MS };
}

// Включает или выключает связку: ярлыки Яндекс Музыки с портом и запуск виджета в фоне при входе в Windows.
// atStart — проверка при запуске виджета, а не выбор в меню: автозапуск, отключённый в Диспетчере задач,
// остаётся отключённым.
function linkWithYM(enabled, { atStart = false } = {}) {
  if (!app.isPackaged) return; // из исходников в автозапуск попал бы electron.exe
  const changed = ym.patchShortcuts(CDP_PORT, enabled);
  if (changed.length) log(`ярлыки Яндекс Музыки ${enabled ? 'с портом' : 'без порта'}: ${changed.join(', ')}`);
  const item = app.getLoginItemSettings({ args: ['--background'] }).launchItems?.find((i) => i.name === APP_ID);
  app.setLoginItemSettings({ openAtLogin: enabled, enabled: atStart && item ? item.enabled : true, args: ['--background'] });
}

const isLinked = () => app.isPackaged && settings.linked;

// Прячем виджет и значок в трее до следующего открытия Яндекс Музыки. Процесс остаётся: он
// подключён к ней и ждёт её закрытия, а потом — нового запуска. Свечение и Discord выключаем.
function sleep() {
  if (sleeping) return;
  sleeping = { armed: ymWasRunning === false };
  settings.asleep = true;
  settingsStore.save(settings);
  followHidden = true;
  log(`закрыт до запуска Яндекс Музыки${sleeping.armed ? '' : ' — жду, пока её закроют и откроют снова'}`);
  concealWidget(); // подложка прячется вслед за виджетом (glow.attach)
  discord.setEnabled(false);
  hotkeys.setActive(false);
  tray?.destroy();
  tray = null;
}

function wake(reason) {
  if (!sleeping) return;
  sleeping = null;
  settings.asleep = false;
  settingsStore.save(settings);
  log(`${reason} — возвращаю виджет`);
  createTray();
  hotkeys.setActive(true);
  discord.setEnabled(settings.discord);
  followHidden = false;
  showWidget();
}

function setLinked(enabled) {
  settings.linked = enabled;
  settingsStore.save(settings);
  linkWithYM(enabled);
  if (!enabled && followHidden) {
    followHidden = false;
    showWidget();
  }
  rebuildTrayMenu();
}

function startBridge() {
  bridge = new Bridge(CDP_PORT);
  bridge.on('connection', (connected) => {
    if (connected) syncMeter();
    else {
      // Яндекс Музыку закрыли или она упала: прежнее «играет» не должно висеть в Discord, свечении и обновлении
      lastState = null;
      trackMenu.forget();
      discord.onPlayerState(null);
      glow.onPlayerState({ ready: false });
      send('ym:state', { ready: false });
    }
    refreshStatus();
  });
  bridge.on('log', (line) => console.log('[bridge]', line));
  bridge.on('message', (msg) => {
    if (msg.type === 'state') {
      lastState = msg.state;
      send('ym:state', msg.state);
      syncView();
      glow.onPlayerState(msg.state);
      discord.onPlayerState(msg.state);
      toasts.onPlayerState(msg.state, {
        shouldShow: () => settings.trackToasts && !sleeping && Boolean(win) && !isShown(),
        onClick: showWidget,
      });
    } else if (msg.type === 'position') {
      send('ym:position', msg);
      discord.onPosition(msg);
    } else if (msg.type === 'meter') {
      glow.onMeter(msg);
    } else if (msg.type === 'hello') {
      syncMeter();
    }
  });
  bridge.start();
  setInterval(refreshStatus, STATUS_POLL_MS);
}

// Виджет запустили сами — запускаем и Яндекс Музыку. Запуск в фоне при входе в Windows её не открывает.
async function launchYMIfNeeded() {
  if (ym.isInstalled() && (await ym.isRunning()) === false) ym.launch(CDP_PORT);
  refreshStatus();
}

// Музыка точно не играет: на паузе или Яндекс Музыка закрыта. Без связи с работающей Яндекс Музыкой этого
// не узнать — тогда обновление виджета ждёт.
function isMusicIdle() {
  if (status === 'connected') return !lastState?.playing;
  return status === 'not-running' || status === 'not-installed';
}

function openTrackMenu(track) {
  if (!win || !track?.id) return;
  trackMenu.popup({
    window: win,
    track: { ...track, artists: Array.isArray(track.artists) ? track.artists : [] },
    act: (name, args) => bridge.act(name, args),
    focusYM: () => ym.launch(CDP_PORT),
    report: (title, body) => toasts.show({ title, body }),
    extra: [{ type: 'separator' }, { label: 'Скрыть виджет', click: hideWidget }],
  });
}

// --- IPC ---
function registerIpc() {
  ipcMain.handle('init', () => ({
    settings: { mode: settings.mode, panel: settings.panel, pinned: settings.pinned, glow: settings.glow, glowLevel: settings.glowLevel, videoCovers: settings.videoCovers },
    status,
    state: lastState,
    shown: isShown(),
  }));

  ipcMain.handle('ym:act', (_e, name, args) => bridge.act(name, args));
  ipcMain.handle('lyrics:lookup', (_e, track) => (settings.lyricsOnline ? lrclib.lookup(track) : null));
  ipcMain.on('lyrics:offset', (_e, key, offset) => lrclib.setOffset(String(key), Number(offset)));
  ipcMain.handle('ym:relaunch', () => relaunchYM());
  ipcMain.handle('ym:launch', () => ym.launch(CDP_PORT));

  ipcMain.on('ui:track-menu', (_e, track) => openTrackMenu(track));
  ipcMain.on('ui:layout', (_e, { mode, panel }) => applyLayout(mode, panel));
  ipcMain.on('ui:pin', (_e, pinned) => setPinned(pinned));
  ipcMain.on('ui:glow', (_e, enabled) => setGlow(enabled));
  ipcMain.on('ui:thumb-overflow', (_e, data) => glow.setThumbOverflow(data));
  ipcMain.on('ui:glow-level', (_e, value) => {
    settings.glowLevel = Math.min(1, Math.max(0, Number(value) || 0));
    glow.setLevel(settings.glowLevel);
    settingsStore.save(settings);
  });

  // вертикальные слайдеры громкости и свечения (popup.js): кнопка в виджете, плашка — своё окно
  ipcMain.on('ui:pop-open', (_e, data) => popup.open(data));
  ipcMain.on('ui:pop-leave', () => popup.leaveButton());
  ipcMain.on('ui:pop-value', (_e, data) => popup.update(data));
  ipcMain.on('pop:set', (_e, data) => popup.set(data));
  ipcMain.on('pop:hover', (_e, inside) => popup.hover(Boolean(inside)));
  ipcMain.on('pop:dragging', (_e, active) => popup.setDragging(Boolean(active)));

  // Перетаскивание делаем сами, а не через -webkit-app-region: так работают hover-эффекты
  // и магнит к краям прямо во время движения.
  ipcMain.on('drag:start', (_e, { screenX, screenY }) => {
    popup.hide();
    geo.cancelAnimation(win);
    const b = boundsNow();
    drag = { dx: screenX - b.x, dy: screenY - b.y, width: b.width, height: b.height };
  });
  ipcMain.on('drag:move', (_e, { screenX, screenY }) => {
    if (!drag) return;
    const raw = { x: Math.round(screenX - drag.dx), y: Math.round(screenY - drag.dy), width: drag.width, height: drag.height };
    const { x, y } = geo.magnetize(raw);
    place({ x, y, width: drag.width, height: drag.height });
  });
  // Изменение размера за край: renderer сам определяет край (в полосе — только левый и правый) и шлёт
  // экранные координаты курсора. Размеры считаем от смещения с начала жеста, чтобы обложка
  // оставалась квадратной, а у полосы не менялась высота.
  ipcMain.on('resize:start', (_e, { edge, screenX, screenY }) => {
    if (view !== 'player') return; // экран состояния фиксированного размера
    geo.cancelAnimation(win);
    const bounds = boundsNow();
    const dims = geo.dimsFromBounds(bounds, settings.mode, settings.panel, settings.dims);
    resizing = { edge, bounds, cursor: { x: screenX, y: screenY }, dims };
  });
  ipcMain.on('resize:move', (_e, { screenX, screenY }) => {
    if (!resizing) return;
    const { edge, bounds: b } = resizing;
    const dx = screenX - resizing.cursor.x;
    const dy = screenY - resizing.cursor.y;
    const proposed = {
      width: b.width + (/left/.test(edge) ? -dx : /right/.test(edge) ? dx : 0),
      height: b.height + (/top/.test(edge) ? -dy : /bottom/.test(edge) ? dy : 0),
    };
    const { bounds: next, dims } = geo.resizeFromEdge(b, proposed, edge, settings.mode, settings.panel, resizing.dims);
    settings.dims = dims;
    resizing.moved = true;
    place(next);
  });
  ipcMain.on('resize:end', () => {
    if (!resizing) return;
    const { moved } = resizing;
    resizing = null;
    // простой щелчок по краю места не меняет: виджет мог стоять выше только из-за открытой панели
    if (moved) settle();
    else resizeToView();
  });

  ipcMain.on('drag:end', () => {
    if (!drag) return;
    drag = null;
    settle();
  });
}

// Повторный запуск (ярлык в «Пуске», на рабочем столе) показывает уже работающий виджет и поднимает его.
// Если Яндекс Музыка закрыта — открываем и её.
app.on('second-instance', () => {
  wake('виджет запустили вручную');
  followHidden = false;
  showWidget();
  launchYMIfNeeded();
});

app.whenReady().then(async () => {
  registerAssetProtocol();
  registerIpc();
  createWindow();
  createTray();
  hotkeys.init({
    settings,
    onAction: onHotkey,
    onChange: () => {
      settingsStore.save(settings);
      rebuildTrayMenu();
    },
  });
  hotkeys.setActive(true);
  if (win32.available()) {
    setInterval(keepOnTop, COVER_CHECK_MS);
    setInterval(liftPopups, POPUP_CHECK_MS);
    setInterval(() => heal('плановая'), HEAL_CHECK_MS);
  }
  else setInterval(raise, BLIND_RAISE_MS);
  startBridge();
  // виджет обновился, пока был «закрыт до запуска Яндекс Музыки», — остаётся закрытым
  if (UPDATED && settings.asleep && settings.linked) sleep();
  else {
    settings.asleep = false;
    discord.setEnabled(settings.discord);
  }
  setTimeout(() => { if (settings.linked) linkWithYM(true, { atStart: true }); }, LINK_DELAY_MS);
  if (BACKGROUND) refreshStatus();
  else launchYMIfNeeded();
  updater.start({
    isIdle: isMusicIdle,
    onChange: rebuildTrayMenu,
    notify: (content) => tray?.displayBalloon({ title: 'Yandex Music Widget', content, iconType: 'custom', icon: nativeImage.createFromPath(ICON_PATH) }),
  });

  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(event, onDisplaysChanged);
  // Падение процесса GPU или страницы: записываем и перерисовываем виджет, когда Chromium поднимет их заново.
  app.on('child-process-gone', (_e, details) => {
    if (details.type !== 'GPU') return;
    log(`процесс GPU завершился: ${details.reason}`);
    setTimeout(() => heal('после перезапуска GPU'), 1500);
  });
  app.on('render-process-gone', (_e, contents, details) => {
    log(`страница завершилась: ${details.reason}`);
    if (exiting || details.reason === 'clean-exit') return;
    if ([win, glowWin, popup.window()].some((w) => w && !w.isDestroyed() && w.webContents === contents)) reviveContents(contents);
  });
  // Сон, выход из сна и разблокировка: поверхность прозрачного окна часто теряется, а Windows об этом молчит.
  for (const event of ['resume', 'unlock-screen']) {
    powerMonitor.on(event, () => {
      log(`система: ${event} — проверяю окно виджета`);
      setTimeout(() => heal(event), 1500);
      setTimeout(() => { if (wantShown && isShown()) forceRepaint(); }, 2500);
    });
  }
});

app.on('window-all-closed', (e) => e.preventDefault());
// Перед выходом останавливаем адаптер в Яндекс Музыке и дописываем настройки на диск.
let quitting = false;
app.on('before-quit', (e) => {
  if (!exiting) {
    settings.hidden = !wantShown && !followHidden && !sleeping;
    settingsStore.save(settings);
  }
  exiting = true;
  if (!quitting) log('виджет завершает работу');
  if (quitting || !bridge?.connected) return settingsStore.flush();
  e.preventDefault();
  quitting = true;
  const timeout = new Promise((r) => setTimeout(r, 800));
  discord.setEnabled(false);
  Promise.race([bridge.act('stop').catch(() => {}), timeout]).finally(() => {
    settingsStore.flush();
    bridge.stop();
    app.quit();
  });
});
app.on('will-quit', () => hotkeys.setActive(false));
