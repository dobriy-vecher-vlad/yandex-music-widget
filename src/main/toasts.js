// Уведомления Windows: новый трек, пока виджет скрыт, и результат команд из меню трека.
const { Notification, nativeImage, net } = require('electron');

const SETTLE_MS = 1500; // при быстром перелистывании показываем только трек, на котором остановились
const COVER_TIMEOUT_MS = 3000;

let current = null; // прошлое уведомление убираем, чтобы они не копились в центре уведомлений
let timer = null;
let lastId = null;

function show({ title, body, icon, onClick }) {
  if (!Notification.isSupported()) return;
  current?.close();
  current = new Notification({ title, body, icon, silent: true });
  if (onClick) current.on('click', onClick);
  current.show();
}

async function loadCover(url) {
  if (!url) return undefined;
  try {
    const res = await net.fetch(url, { signal: AbortSignal.timeout(COVER_TIMEOUT_MS) });
    const image = nativeImage.createFromBuffer(Buffer.from(await res.arrayBuffer()));
    return image.isEmpty() ? undefined : image;
  } catch {
    return undefined; // без обложки уведомление всё равно полезно
  }
}

// shouldShow спрашиваем в самом конце: виджет могли успеть показать.
function onPlayerState(state, { shouldShow, onClick }) {
  const track = state?.ready && state.playing ? state.track : null;
  if (!track || track.id === lastId) return;
  lastId = track.id;
  clearTimeout(timer);
  timer = setTimeout(async () => {
    if (!shouldShow()) return;
    const icon = await loadCover(track.thumb);
    if (track.id !== lastId || !shouldShow()) return;
    show({ title: track.title + (track.version ? ` (${track.version})` : ''), body: track.artists.map((a) => a.name).join(', '), icon, onClick });
  }, SETTLE_MS);
}

module.exports = { show, onPlayerState };
