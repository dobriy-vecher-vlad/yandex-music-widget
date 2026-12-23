const test = require('node:test');
const assert = require('node:assert/strict');
const { Bridge } = require('../src/ym/bridge');

// Подставная страница Яндекс Музыки: отвечает на команды CDP, пока answering === true.
class FakeSocket {
  static OPEN = 1;
  static all = [];
  static answering = true;
  static reply = () => ({ result: {} });
  constructor() {
    this.readyState = 0;
    this.sent = [];
    FakeSocket.all.push(this);
    queueMicrotask(() => { this.readyState = 1; this.onopen(); });
  }
  send(data) {
    const { id, method, params } = JSON.parse(data);
    this.sent.push({ method, params });
    if (!FakeSocket.answering) return;
    queueMicrotask(() => this.onmessage({ data: JSON.stringify({ id, result: FakeSocket.reply(method, params) }) }));
  }
  push(payload) {
    this.onmessage({ data: JSON.stringify({ method: 'Runtime.bindingCalled', params: { name: '__ymwPush', payload } }) });
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    queueMicrotask(() => this.onclose());
  }
}

const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
test.after(() => Object.assign(globalThis, real));

async function connected(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  Object.assign(FakeSocket, { all: [], answering: true, reply: () => ({ result: {} }) });
  globalThis.WebSocket = FakeSocket;
  globalThis.fetch = async () => ({ ok: true, json: async () => [{ type: 'page', url: 'music-application://desktop/', webSocketDebuggerUrl: 'ws://x' }] });
  const bridge = new Bridge(1);
  const events = [];
  bridge.on('connection', (value) => events.push(value));
  bridge.start();
  await settle();
  t.after(() => bridge.stop());
  return { bridge, events, tick: async (ms) => { t.mock.timers.tick(ms); await settle(); } };
}

test('подключается, передаёт события и переживает битое сообщение', async (t) => {
  const { bridge, events } = await connected(t);
  const got = [];
  bridge.on('message', (m) => got.push(m.type));
  FakeSocket.all[0].push('{"type":"state"}');
  FakeSocket.all[0].push('не JSON');
  assert.deepEqual(events, [true]);
  assert.deepEqual(got, ['state']);
});

test('молчащее соединение рвётся и поднимается заново', async (t) => {
  const { events, tick } = await connected(t);
  FakeSocket.answering = false;
  await tick(3000);
  await tick(3000);
  assert.deepEqual(events, [true, false]);
  FakeSocket.answering = true;
  await tick(2000);
  assert.equal(events.at(-1), true);
  assert.equal(FakeSocket.all.length, 2);
});

test('сон компьютера соединение не рвёт', async (t) => {
  const { events, tick } = await connected(t);
  await tick(3000);
  t.mock.timers.setTime(Date.now() + 60 * 60 * 1000);
  await tick(3000);
  await tick(3000);
  assert.deepEqual(events, [true]);
});

test('обрыв отклоняет ждущую команду, ошибка команды доходит до виджета', async (t) => {
  const { bridge } = await connected(t);
  FakeSocket.reply = () => ({ result: {}, exceptionDetails: { text: 'x', exception: { description: 'Error: Плеер не готов' } } });
  await assert.rejects(bridge.act('next'), /Плеер не готов/);
  FakeSocket.answering = false;
  const pending = assert.rejects(bridge.act('next'), /закрыто/);
  FakeSocket.all[0].close();
  await pending;
  await assert.rejects(bridge.act('next'), /Нет связи/);
});

test('страница перезагрузилась: адаптер внедряется заново, команда выполняется один раз', async (t) => {
  const { bridge } = await connected(t);
  let missing = true;
  let ran = 0;
  FakeSocket.reply = (method, params) => {
    if (!params.awaitPromise) { missing = false; return { result: {} }; }
    if (missing) return { result: {}, exceptionDetails: { exception: { description: 'Error: __ymw missing' } } };
    ran++;
    return { result: { value: 5 } };
  };
  assert.equal(await bridge.act('next'), 5);
  assert.equal(ran, 1);
});

test('после остановки не переподключается', async (t) => {
  const { bridge, tick } = await connected(t);
  bridge.stop();
  await settle();
  await tick(10000);
  assert.equal(FakeSocket.all.length, 1);
});
