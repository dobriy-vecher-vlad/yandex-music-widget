// Меню по правой кнопке: ссылка на трек, его альбом и исполнители в Яндекс Музыке, добавление в плейлист.
const { Menu, clipboard } = require('electron');

// сколько меню ждёт список: первый раз и когда есть прежний, — оно не должно заметно запаздывать за щелчком
const PLAYLISTS_WAIT_MS = { first: 1500, refresh: 300 };
const PLAYLISTS_TTL_MS = 20 * 1000; // только что созданный плейлист должен найтись
const LABEL_LIMIT = 40;

let playlists = { at: 0, items: null, loading: null };

// У загруженных пользователем файлов вместо номера — uuid: страницы на сайте у них нет.
const isCatalogId = (id) => /^\d+$/.test(String(id ?? ''));

function trackUrl({ id, albumId }) {
  if (!isCatalogId(id)) return null;
  return `https://music.yandex.ru${isCatalogId(albumId) ? `/album/${albumId}` : ''}/track/${id}`;
}

// & в меню Windows подчёркивает следующую букву
function label(text) {
  const value = String(text);
  return (value.length > LABEL_LIMIT ? `${value.slice(0, LABEL_LIMIT - 1)}…` : value).replace(/&/g, '&&');
}

// Свежий список не успел за отведённое время — показываем прежний, а новый останется к следующему разу.
function loadPlaylists(act) {
  if (playlists.items && Date.now() - playlists.at < PLAYLISTS_TTL_MS) return Promise.resolve(playlists.items);
  playlists.loading ||= act('playlists', [])
    .then((items) => { playlists = { at: Date.now(), items, loading: null }; return items; })
    .catch(() => { playlists.loading = null; return playlists.items; });
  const wait = playlists.items ? PLAYLISTS_WAIT_MS.refresh : PLAYLISTS_WAIT_MS.first;
  const timeout = new Promise((resolve) => setTimeout(() => resolve(playlists.items), wait));
  return Promise.race([playlists.loading, timeout]);
}

function template({ track, lists, open, add }) {
  const url = trackUrl(track);
  const artists = track.artists.filter((a) => isCatalogId(a.id));
  return [
    { label: label(track.title), enabled: false },
    { type: 'separator' },
    { label: 'Скопировать ссылку', enabled: Boolean(url), click: () => clipboard.writeText(url) },
    { label: 'Открыть альбом', enabled: isCatalogId(track.albumId), click: () => open('album', track.albumId) },
    artists.length > 1
      ? { label: 'Открыть исполнителя', submenu: artists.map((a) => ({ label: label(a.name), click: () => open('artist', a.id) })) }
      : { label: 'Открыть исполнителя', enabled: artists.length === 1, click: () => open('artist', artists[0].id) },
    lists?.length
      ? { label: 'Добавить в плейлист', submenu: lists.map((p) => ({ label: label(p.title), click: () => add(p) })) }
      : { label: lists ? 'Добавить в плейлист (своих нет)' : 'Плейлисты не загрузились', enabled: false },
  ];
}

// act — команда адаптеру, focusYM — показать окно Яндекс Музыки, report — сообщить о результате.
async function popup({ window, track, act, focusYM, report, extra = [] }) {
  const lists = await loadPlaylists(act);
  if (window.isDestroyed()) return;
  const open = (kind, id) => act('open', [kind, String(id)]).then(focusYM, () => report('Не получилось открыть страницу в Яндекс Музыке'));
  const add = (p) => act('addToPlaylist', [p.kind, track.id, track.albumId])
    .then(() => report(`Добавлено в «${p.title}»`, track.title), () => report(`Не получилось добавить в «${p.title}»`, track.title));
  Menu.buildFromTemplate([...template({ track, lists, open, add }), ...extra]).popup({ window });
}

const forget = () => { playlists = { at: 0, items: null, loading: null }; };

module.exports = { popup, forget, trackUrl, template };
