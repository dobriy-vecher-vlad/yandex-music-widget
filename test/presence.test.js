const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const { EventEmitter } = require('events');

// Подставной канал Discord: запоминает кадры, которые отправил виджет.
class FakePipe extends EventEmitter {
  frames = [];
  write(buf) { this.frames.push({ op: buf.readInt32LE(0), body: JSON.parse(buf.subarray(8).toString('utf8')) }); return true; }
  end() { this.ended = true; }
  destroy() { this.destroyed = true; this.emit('close'); }
  receive(op, body) {
    const json = Buffer.from(JSON.stringify(body));
    const head = Buffer.alloc(8);
    head.writeInt32LE(op, 0);
    head.writeInt32LE(json.length, 4);
    const frame = Buffer.concat([head, json]);
    this.emit('data', frame.subarray(0, 5)); // кадр приходит кусками
    this.emit('data', frame.subarray(5));
  }
  get activities() { return this.frames.filter((f) => f.body.cmd === 'SET_ACTIVITY').map((f) => f.body.args.activity); }
}

const pipes = [];
const realConnect = net.createConnection;
net.createConnection = () => { const pipe = new FakePipe(); pipes.push(pipe); return pipe; };
const presence = require('../src/discord/presence');
test.after(() => { net.createConnection = realConnect; });

const state = (o = {}) => ({ ready: true, playing: true, position: 10, duration: 200, track: { id: '1', title: 'Я', version: null, artists: [{ name: 'Кино' }], cover: 'https://a/600x600', albumTitle: 'Альбом' }, ...o });

test('статус: показ, перемотка, пауза, обрыв и выключение', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  presence.onPlayerState(state());
  presence.setEnabled(true);
  pipes[0].emit('error', new Error('нет канала 0'));
  const pipe = pipes[1];
  pipe.emit('connect');
  pipe.receive(1, { evt: 'READY' });
  t.mock.timers.tick(1000);
  assert.equal(pipe.activities.length, 1);
  assert.equal(pipe.activities[0].details, 'Я\u2800', 'короткое название дополнено до двух символов');
  assert.equal(pipe.activities[0].timestamps.end - pipe.activities[0].timestamps.start, 200_000);

  presence.onPosition({ position: 11, playing: true });
  t.mock.timers.tick(1500);
  assert.equal(pipe.activities.length, 1, 'обычный ход времени статус не пересылает');
  presence.onPosition({ position: 100, playing: true });
  t.mock.timers.tick(1500);
  assert.equal(pipe.activities.length, 2);
  presence.onPlayerState(state({ playing: false }));
  t.mock.timers.tick(1500);
  assert.equal(pipe.activities.at(-1), null);

  presence.onPlayerState(state());
  pipe.emit('close');
  t.mock.timers.tick(15_000);
  const next = pipes.at(-1);
  assert.notEqual(next, pipe);
  next.emit('connect');
  next.receive(1, { evt: 'READY' });
  t.mock.timers.tick(1000);
  assert.equal(next.activities.length, 1, 'после обрыва статус возвращается');
  presence.setEnabled(false);
  assert.equal(next.activities.at(-1), null);
  assert.ok(next.ended);
  const count = pipes.length;
  next.emit('close');
  t.mock.timers.tick(60_000);
  assert.equal(pipes.length, count, 'выключенный статус не переподключается');
});
