const test = require('node:test');
const assert = require('node:assert/strict');
require('./electron-stub');
const { sanitize, rememberPlace } = require('../src/main/settings');
const { brief } = require('../src/main/log');

test('повреждённые настройки заменяются значениями по умолчанию', () => {
  const s = sanitize({ mode: 'x', panel: 5, glow: 'да', glowLevel: 7, places: { a: { x: 1 } }, hotkeys: { like: 5, toggle: null } });
  assert.equal(s.mode, 'art');
  assert.equal(s.panel, null);
  assert.equal(s.glow, true);
  assert.equal(s.glowLevel, 1);
  assert.deepEqual(s.places, {});
  assert.equal(s.hotkeys.like, null);
  assert.equal(s.hotkeys.toggle, null, 'снятое пользователем сочетание не возвращается');
});

test('настройки прежней версии: место сохраняется, сочетание по умолчанию есть', () => {
  const s = sanitize({ x: 10, y: 20, mode: 'bar' });
  assert.deepEqual([s.x, s.y, s.mode], [10, 20, 'bar']);
  assert.equal(s.hotkeys.toggle, 'Control+Alt+M');
});

test('место помнится для десяти последних наборов мониторов', () => {
  const s = sanitize(null);
  for (let i = 0; i < 12; i++) rememberPlace(s, `k${i}`, { x: i, y: i, width: 1, height: 1 });
  rememberPlace(s, 'k5', { x: 99, y: 0, width: 1, height: 1 });
  assert.equal(Object.keys(s.places).length, 10);
  assert.equal(s.places.k0, undefined);
  assert.equal(Object.keys(s.places).at(-1), 'k5');
  assert.equal(s.x, 99);
});

test('запись журнала — одна короткая строка', () => {
  assert.equal(brief('500 \n<!DOCTYPE html>\n  <html>'), '500 <!DOCTYPE html> <html>');
  assert.equal(brief('я'.repeat(5000), 100).length, 101);
});
