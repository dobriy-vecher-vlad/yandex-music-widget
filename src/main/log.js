// Короткий журнал в %APPDATA%\yandex-music-widget\widget.log — чтобы разбирать редкие ситуации
// (например, какое окно накрыло виджет). Больше 256 КБ не растёт: старая половина отбрасывается.
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const LIMIT = 256 * 1024;
const MESSAGE_LIMIT = 1000; // одна запись не должна вытеснять остальные (ошибка сети приносит страницу HTML целиком)
const file = () => path.join(app.getPath('userData'), 'widget.log');

// Одна строка не длиннее limit символов.
function brief(message, limit = 300) {
  const text = String(message).replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function log(message) {
  try {
    const line = `${new Date().toISOString()} ${brief(message, MESSAGE_LIMIT)}\n`;
    const size = fs.existsSync(file()) ? fs.statSync(file()).size : 0;
    if (size > LIMIT) {
      const text = fs.readFileSync(file(), 'utf8');
      fs.writeFileSync(file(), text.slice(text.indexOf('\n', text.length / 2) + 1));
    }
    fs.appendFileSync(file(), line);
  } catch {
    // журнал — вспомогательный, его ошибки не должны мешать виджету
  }
}

module.exports = { log, brief };
