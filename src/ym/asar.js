// Чтение файлов из app.asar Яндекс Музыки без удержания архива.
// Встроенная поддержка asar в Electron, открыв архив один раз, держит его открытым до выхода из процесса.
// Тогда установщик обновления Яндекс Музыки не может заменить app.asar, пока работает виджет.
// Поэтому формат читаем сами через original-fs: открыли, прочитали нужное, сразу закрыли.
// Формат: UInt32 4, UInt32 размер заголовка (pickle), UInt32 размер данных pickle, UInt32 длина JSON,
// сам JSON с деревом файлов; содержимое файлов начинается сразу после заголовка (8 + размер заголовка).
const fs = require('original-fs');
const path = require('path');

let cached = null; // { stamp, header, dataStart }

const stampOf = (stat) => `${stat.size}:${stat.mtimeMs}`;

function readAt(fd, position, length) {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = fs.readSync(fd, buf, done, length - done, position + done);
    if (n === 0) throw new Error('asar: неожиданный конец файла');
    done += n;
  }
  return buf;
}

// Заголовок перечитываем, только если архив изменился (обновление Яндекс Музыки).
function load(archive) {
  const stamp = stampOf(fs.statSync(archive));
  if (cached && cached.archive === archive && cached.stamp === stamp) return cached;
  const fd = fs.openSync(archive, 'r');
  try {
    const sizes = readAt(fd, 0, 16);
    const headerSize = sizes.readUInt32LE(4);
    const jsonLength = sizes.readUInt32LE(12);
    const header = JSON.parse(readAt(fd, 16, jsonLength).toString('utf8'));
    cached = { archive, stamp, header, dataStart: 8 + headerSize };
  } finally {
    fs.closeSync(fd);
  }
  return cached;
}

function entryOf(header, relative) {
  let node = header;
  for (const part of relative.split(/[\\/]+/).filter(Boolean)) {
    if (!node.files || !Object.hasOwn(node.files, part)) return null;
    node = node.files[part];
  }
  return node;
}

// Версия архива: меняется вместе с ним, по ней main сбрасывает свои кэши.
function stamp(archive) {
  try {
    return load(archive).stamp;
  } catch {
    return null;
  }
}

// Содержимое файла внутри архива или null, если его нет.
function readFile(archive, relative) {
  const { header, dataStart } = load(archive);
  const entry = entryOf(header, relative);
  if (!entry || entry.files || entry.link || typeof entry.size !== 'number') return null;
  if (entry.unpacked) return fs.readFileSync(path.join(archive + '.unpacked', relative));
  const fd = fs.openSync(archive, 'r');
  try {
    return readAt(fd, dataStart + Number(entry.offset), entry.size);
  } finally {
    fs.closeSync(fd);
  }
}

// Имена файлов в папке архива.
function list(archive, relative) {
  const entry = entryOf(load(archive).header, relative);
  return entry && entry.files ? Object.keys(entry.files) : [];
}

module.exports = { readFile, list, stamp };
