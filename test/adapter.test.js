const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const CODE = fs.readFileSync(path.join(__dirname, '..', 'src', 'ym', 'adapter.page.js'), 'utf8');

// Подставная страница: дерево React с моделью и плеером, как их находит адаптер.
function page() {
  const sent = [];
  const calls = [];
  const meta = (id) => ({ id, title: `Т${id}`, artists: [{ id: 1, name: 'А' }], albums: [{ id: 7, title: 'Альбом' }], durationMs: 100000, coverUri: 'avatars.yandex.net/%%' });
  const likeStore = {
    disliked: new Set(),
    isTrackLiked: () => false,
    isTrackDisliked: (id) => likeStore.disliked.has(String(id)),
    async toggleTrackLike() {},
    async toggleTrackDislike({ entityId }) { likeStore.disliked.add(entityId); },
  };
  const entry = (id) => ({ entity: { likeStore, data: { meta: meta(id) } } });
  const entries = [entry('1'), { entity: { data: {} } }, entry('3')];
  // в очереди данные трека — как их отдал сервер
  Object.assign(entries[2].entity.data.meta, { lyricsInfo: { hasAvailableSyncLyrics: true, hasAvailableTextLyrics: false }, derivedColors: { average: '#112233' } });
  const playback = { state: { queueState: { currentEntity: { value: entries[0] }, entityList: { value: entries }, order: { value: [0, 1, 2] }, index: { value: 0 } } } };
  const playlist = { kind: 3, title: 'Мой', canUserChange: true, results: ['reload', 'ok'], async changePlaylist(diff) { calls.push(['diff', JSON.parse(diff)]); return playlist.results.shift(); } };
  const root = {
    isRootModel: true,
    sonataState: { entityMeta: meta('1'), status: 'playing', position: 5, duration: 100, volume: 0.5, repeatMode: 'none', shuffle: false },
    user: { hasPlus: true, account: { data: { uid: 1 } } },
    fullscreenPlayer: { isOpened: true, close() { calls.push(['close']); }, syncLyrics: { isResolved: false, currentTrackId: null, async getData(id) { calls.push(['getData', id]); this.currentTrackId = id; this.isResolved = id !== 'bad'; this.lines = [{ text: `текст ${id}`, fromSec: 1, toSec: 2 }]; } } },
    trackLyrics: { isResolved: true, currentTrackId: '1', lyrics: 'а\r\nб', writers: ['X'] },
    contextMenuAddTracksToPlaylist: { async loadPlaylistsWithoutTracks() {}, playlistsLoadingState: { isLoading: false, isResolved: true }, playlistsWithoutTracks: [playlist, { kind: 1, title: 'Чужой', canUserChange: false }] },
  };
  const player = { playbackController: { activePlayback: { value: playback } }, togglePause() {}, setProgress(v) { calls.push(['seek', v]); }, moveForward() { calls.push(['next']); } };
  const fiber = { memoizedProps: { value: player }, return: { memoizedProps: { value: root }, return: null } };
  const window = { __ymwPush: (s) => sent.push(JSON.parse(s)), next: { router: { push: (p) => calls.push(['push', p]) } } };
  window.top = window;
  const timers = new Set();
  const context = vm.createContext({
    window, performance, setTimeout, clearInterval: (t) => { timers.delete(t); clearInterval(t); },
    setInterval: (...a) => { const t = setInterval(...a); timers.add(t); t.unref(); return t; },
    document: { querySelector: () => ({ __reactFiber$x: fiber }), body: { classList: { contains: () => false } } },
    HTMLMediaElement: class { get volume() { return 1; } }, AudioNode: class { connect() {} disconnect() {} }, console,
  });
  vm.runInContext(CODE, context);
  return { window, sent, calls, root, timers, act: (name, ...args) => window.__ymw.act(name, args) };
}
const plain = (v) => JSON.parse(JSON.stringify(v));

test('снимок: странный элемент очереди пропущен, остальные на своих местах', () => {
  const p = page();
  p.window.__ymw.resync();
  const { state } = p.sent.find((m) => m.type === 'state');
  assert.equal(state.ready, true);
  assert.equal(state.track.cover, 'https://avatars.yandex.net/600x600');
  assert.deepEqual(state.queue.items.map((i) => i.index), [0, 2]);
  const { hasSyncLyrics, hasLyrics, averageColor } = state.queue.items[1];
  assert.deepEqual({ hasSyncLyrics, hasLyrics, averageColor }, { hasSyncLyrics: true, hasLyrics: false, averageColor: '#112233' });
  p.window.__ymw.stop();
});

test('команды: неверные значения отклоняются, дизлайк текущего переключает трек', async () => {
  const p = page();
  await assert.rejects(p.act('seek', 'abc'));
  await assert.rejects(p.act('constructor'));
  await assert.rejects(p.act('open', 'album', '1/../../settings'));
  await p.act('dislike', '1', 7);
  assert.deepEqual(p.calls.map((c) => c[0]), ['next']);
  await p.act('open', 'artist', '15');
  assert.deepEqual(plain(p.calls.slice(1)), [['close'], ['push', '/artist?artistId=15']]);
  p.window.__ymw.stop();
});

test('плейлист: чужие не предлагаются, при устаревшей версии — вторая попытка', async () => {
  const p = page();
  assert.deepEqual(plain(await p.act('playlists')), [{ kind: 3, title: 'Мой' }]);
  assert.equal(await p.act('addToPlaylist', 3, '5', 7), true);
  assert.deepEqual(plain(p.calls), Array(2).fill(['diff', [{ op: 'insert', at: 0, tracks: [{ id: '5', albumId: 7 }] }]]));
  await assert.rejects(p.act('addToPlaylist', 1, '5', 7), /не найден/);
  p.window.__ymw.stop();
});

test('тексты: пролистанные треки не загружаются, сбой отличается от отсутствия', async () => {
  const p = page();
  const all = await Promise.all([p.act('lyrics', '1'), p.act('lyrics', '2'), p.act('lyrics', '3')]);
  assert.equal(all[2].lines[0].text, 'текст 3');
  assert.ok(!p.calls.some(([, id]) => id === '2'));
  await assert.rejects(p.act('lyrics', 'bad'));
  p.root.user.hasPlus = false;
  assert.equal(await p.act('lyrics', 'bad'), null);
  assert.deepEqual(plain((await p.act('lyricsText', '1')).lines), [{ text: 'а' }, { text: 'б' }]);
  p.window.__ymw.stop();
});

test('остановленный адаптер убирает себя и свои таймеры', () => {
  const p = page();
  p.window.__ymw.act('meter', [true]);
  assert.equal(p.timers.size, 2);
  p.window.__ymw.stop();
  assert.equal(p.window.__ymw, undefined);
  assert.equal(p.timers.size, 0);
});
