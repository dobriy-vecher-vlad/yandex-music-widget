// Нажатие клавиш → сочетание в формате Electron. Смотрим на code (место клавиши), а не на key:
// в русской раскладке key у клавиши M — «ь».
const KEYS = {
  Space: 'Space', Enter: 'Return', NumpadEnter: 'Return', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
  Comma: ',', Period: '.', Slash: '/', Backquote: '`',
  NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec',
};

function keyOf(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return 'num' + code.slice(6);
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  return KEYS[code] || null;
}

// null — сочетание ещё не готово или не годится: без Ctrl, Alt или Win клавиша перестала бы печатать
// во всех программах. Функциональные клавиши можно и одни. Alt+F4 закрывает окна и сочетанием не становится.
function toAccelerator({ code, ctrlKey, altKey, shiftKey, metaKey }) {
  const key = keyOf(code);
  if (!key || (key === 'F4' && altKey)) return null;
  if (!ctrlKey && !altKey && !metaKey && !/^F\d+$/.test(key)) return null;
  return [ctrlKey && 'Control', altKey && 'Alt', shiftKey && 'Shift', metaKey && 'Super', key].filter(Boolean).join('+');
}

const NAMES = { Control: 'Ctrl', Super: 'Win', Return: 'Enter', Up: '↑', Down: '↓', Left: '←', Right: '→', Space: 'Пробел', numadd: 'Num +', numsub: 'Num −', nummult: 'Num *', numdiv: 'Num /', numdec: 'Num .' };
const pretty = (accelerator) => accelerator.split('+').map((part) => NAMES[part] || part.replace(/^num(\d)$/, 'Num $1'));

if (typeof module !== 'undefined') module.exports = { toAccelerator, pretty };
