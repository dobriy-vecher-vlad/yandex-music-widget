// Окно горячих клавиш: щелчок по сочетанию — ввод нового, Esc — отмена, крестик — убрать.
const list = document.getElementById('list');
const hint = document.getElementById('hint');
const HINT = 'Щёлкните по сочетанию и нажмите новое. Работают в любой программе.';
const HINT_CAPTURE = 'Нажмите сочетание с Ctrl, Alt или Win либо клавишу F1–F24. Esc — отмена.';

if (new URLSearchParams(location.search).get('theme') === 'light') document.body.classList.replace('ym-dark-theme', 'ym-light-theme');

let items = [];
let capturing = null; // действие, для которого вводят сочетание

function render(focusAction) {
  list.replaceChildren(...items.map(({ action, label, accelerator, busy }) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = label;
    if (busy) {
      const note = document.createElement('small');
      note.textContent = 'Занято другой программой';
      name.append(note);
    }
    const combo = document.createElement('button');
    combo.className = 'combo';
    combo.dataset.action = action;
    combo.setAttribute('aria-label', `${label}: изменить сочетание`);
    if (capturing === action) {
      combo.classList.add('is-capturing');
      combo.textContent = 'Нажмите клавиши…';
    } else if (accelerator) {
      combo.append(...pretty(accelerator).map((part) => Object.assign(document.createElement('kbd'), { textContent: part })));
    } else {
      combo.classList.add('is-empty');
      combo.textContent = 'Не задано';
    }
    combo.addEventListener('click', () => (capturing === action ? stop() : start(action)));
    const clear = document.createElement('button');
    clear.className = 'clear';
    clear.textContent = '×';
    clear.title = 'Убрать сочетание';
    clear.setAttribute('aria-label', `${label}: убрать сочетание`);
    clear.style.visibility = accelerator ? '' : 'hidden';
    clear.addEventListener('click', () => save(action, null));
    li.append(name, combo, clear);
    return li;
  }));
  hint.textContent = capturing ? HINT_CAPTURE : HINT;
  if (focusAction) list.querySelector(`.combo[data-action="${focusAction}"]`)?.focus();
}

function start(action) {
  capturing = action;
  window.hotkeys.capture(true);
  render(action);
}

function stop() {
  if (!capturing) return;
  const action = capturing;
  capturing = null;
  window.hotkeys.capture(false);
  render(action);
}

async function save(action, accelerator) {
  capturing = null;
  items = await window.hotkeys.set(action, accelerator);
  render(action);
}

window.addEventListener('keydown', (e) => {
  if (!capturing || (e.altKey && e.code === 'F4')) return; // Alt+F4 просто закрывает окно
  e.preventDefault();
  e.stopPropagation();
  if (e.code === 'Escape') return stop();
  const accelerator = toAccelerator(e);
  if (accelerator && !e.repeat) save(capturing, accelerator);
}, true);
window.addEventListener('blur', stop);

window.hotkeys.list().then((result) => { items = result; render(); });
