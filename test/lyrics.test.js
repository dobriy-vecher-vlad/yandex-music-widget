const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const electron = require('./electron-stub');
const lrclib = require('../src/lyrics/lrclib');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ymw-lyrics-'));
electron.app.getPath = () => dir;
const realFetch = globalThis.fetch;
test.after(() => {
  globalThis.fetch = realFetch;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test('LRC: несколько отметок в строке, отметки слов, служебные строки', () => {
  const lines = lrclib.parseLrc('[ar:Кто-то]\n[00:10.50][01:00]Привет\n[00:12]<00:12.10>раз <00:12.40>два');
  assert.deepEqual(lines, [
    { from: 10.5, text: 'Привет', to: 12 },
    { from: 12, text: 'раз два', to: 60 },
    { from: 60, text: 'Привет', to: 65 },
  ]);
});

test('названия загруженных файлов очищаются', () => {
  assert.equal(lrclib.cleanTitle('Песня (feat. Кто-то) [Official Video]'), 'Песня');
  assert.equal(lrclib.splitArtistFromTitle('Кино - Группа крови', 'Кино'), 'Группа крови');
});

const track = (title) => ({ title, artists: ['А'], album: null, duration: 100 });
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test('сбой сети — ошибка, а не «текст не найден», и следующий запрос идёт в сеть', async () => {
  globalThis.fetch = async () => { throw new Error('нет сети'); };
  await assert.rejects(lrclib.lookup(track('Сбой')));
  globalThis.fetch = async () => json({ syncedLyrics: '[00:01]Да' });
  assert.equal((await lrclib.lookup(track('Сбой'))).lines[0].text, 'Да');
});

test('«не найден» запоминается, сдвиг текста возвращается из кэша', async () => {
  let calls = 0;
  globalThis.fetch = async (url) => { calls++; return String(url).includes('/get') ? json(null, 404) : json([]); };
  assert.equal(await lrclib.lookup(track('Нет')), null);
  const after = calls;
  assert.equal(await lrclib.lookup(track('Нет')), null);
  assert.equal(calls, after);

  const found = await lrclib.lookup(track('Сбой'));
  assert.equal(found.offset, 0);
  lrclib.setOffset(found.key, -1.5);
  assert.equal((await lrclib.lookup(track('Сбой'))).offset, -1.5);
});
