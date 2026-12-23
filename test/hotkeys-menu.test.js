const test = require('node:test');
const assert = require('node:assert/strict');
const electron = require('./electron-stub');
const { toAccelerator, pretty } = require('../src/hotkeys/accelerator');
const trackMenu = require('../src/main/track-menu');
const { trackUrl, template } = trackMenu;

const press = (code, mods = {}) => toAccelerator({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

test('сочетание не зависит от раскладки и требует Ctrl, Alt или Win', () => {
  assert.equal(press('KeyM', { ctrlKey: true, altKey: true }), 'Control+Alt+M');
  assert.equal(press('ArrowUp', { altKey: true, shiftKey: true }), 'Alt+Shift+Up');
  assert.equal(press('KeyM'), null);
  assert.equal(press('KeyM', { shiftKey: true }), null);
  assert.equal(press('F9'), 'F9');
  assert.equal(press('F4', { altKey: true }), null);
  assert.equal(press('ControlLeft', { ctrlKey: true }), null);
  assert.deepEqual(pretty('Control+Alt+Up'), ['Ctrl', 'Alt', '↑']);
});

test('ссылка есть только у треков каталога', () => {
  assert.equal(trackUrl({ id: '5', albumId: 7 }), 'https://music.yandex.ru/album/7/track/5');
  assert.equal(trackUrl({ id: '5', albumId: null }), 'https://music.yandex.ru/track/5');
  assert.equal(trackUrl({ id: '0f8a-uuid', albumId: null }), null);
});

test('меню: медленное обновление списка не задерживает его, результат добавления сообщается', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const track = { id: '5', albumId: '7', title: 'Т', artists: [] };
  const reports = [];
  let answer = async () => [{ kind: 1, title: 'Старый' }];
  const act = (name, args) => (name === 'playlists' ? answer() : args[0] === 1 ? Promise.resolve(true) : Promise.reject(new Error('x')));
  const open = () => trackMenu.popup({ window: { isDestroyed: () => false }, track, act, focusYM() {}, report: (text) => reports.push(text) });
  const lists = () => electron.menu.find((i) => i.label === 'Добавить в плейлист').submenu;

  await open();
  assert.deepEqual(lists().map((i) => i.label), ['Старый']);

  t.mock.timers.tick(60 * 1000);
  let finish;
  answer = () => new Promise((resolve) => { finish = resolve; });
  await open();
  assert.deepEqual(lists().map((i) => i.label), ['Старый'], 'пока новый грузится, виден прежний');
  finish([{ kind: 1, title: 'Старый' }, { kind: 2, title: 'Новый' }]);
  await open();
  assert.deepEqual(lists().map((i) => i.label), ['Старый', 'Новый']);

  lists()[0].click();
  lists()[1].click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reports, ['Добавлено в «Старый»', 'Не получилось добавить в «Новый»']);
});

test('меню загруженного файла: без ссылки, альбома и исполнителя', () => {
  const items = template({ track: { id: 'uuid-1', albumId: null, title: 'R&B', artists: [{ name: 'X' }] }, lists: [{ kind: 3, title: 'Мой' }] });
  const enabled = items.filter((i) => i.label && i.enabled !== false).map((i) => i.label);
  assert.equal(items[0].label, 'R&&B');
  assert.deepEqual(enabled, ['Добавить в плейлист']);
});
