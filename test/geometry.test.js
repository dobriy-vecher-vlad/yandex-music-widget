const test = require('node:test');
const assert = require('node:assert/strict');
const electron = require('./electron-stub');
const geo = require('../src/main/geometry');

const FULL_HD = { x: 0, y: 0, width: 1920, height: 1032 };
const FULL_HD_150 = { x: 0, y: 0, width: 1280, height: 672 };
const inside = (b, area) => b.x >= area.x && b.y >= area.y && b.x + b.width <= area.x + area.width && b.y + b.height <= area.y + area.height;

test('обложка с панелью помещается на любой экран при любых размерах', () => {
  for (const area of [FULL_HD, FULL_HD_150]) {
    electron.workArea = area;
    for (const artWidth of [260, 320, 560]) {
      for (const panelHeight of [200, 380, 760]) {
        const size = geo.sizeFor('art', 'queue', { artWidth, panelHeight, barWidth: 480 }, 'player', area);
        const bounds = geo.resizeAnchored({ x: 300, y: 400, width: 320, height: 320 }, size);
        assert.ok(inside(bounds, area), `${area.height}: ${artWidth}+${panelHeight} → ${JSON.stringify(bounds)}`);
        assert.ok(size.width >= 260 && size.height - size.width >= 200);
      }
    }
  }
});

test('на просторном экране размеры не урезаются', () => {
  const dims = geo.normalizeDims({});
  assert.deepEqual(geo.sizeFor('art', 'queue', dims, 'player', FULL_HD), { width: 320, height: 700 });
});

test('виджет у правого нижнего угла растёт влево и вверх', () => {
  electron.workArea = FULL_HD;
  const home = { x: 1588, y: 700, width: 320, height: 320 };
  assert.deepEqual(geo.resizeAnchored(home, { width: 480, height: 84 }), { x: 1428, y: 936, width: 480, height: 84 });
  assert.deepEqual(geo.resizeAnchored(home, { width: 320, height: 700 }), { x: 1588, y: 320, width: 320, height: 700 });
});

test('размеры для жеста берутся с окна, а не из настроек', () => {
  const dims = { artWidth: 560, panelHeight: 760, barWidth: 480 };
  assert.deepEqual(geo.dimsFromBounds({ x: 0, y: 0, width: 448, height: 648 }, 'art', 'queue', dims), { artWidth: 448, panelHeight: 200, barWidth: 480 });
  assert.equal(geo.dimsFromBounds({ x: 0, y: 0, width: 448, height: 448 }, 'art', null, dims).panelHeight, 760);
  assert.equal(geo.dimsFromBounds({ x: 0, y: 0, width: 600, height: 84 }, 'bar', null, dims).barWidth, 600);
});

test('ключ набора мониторов не зависит от их порядка', () => {
  const a = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
  const b = { bounds: { x: 1920, y: 0, width: 2560, height: 1440 }, scaleFactor: 1.5 };
  assert.equal(geo.displayKey([a, b]), geo.displayKey([b, a]));
  assert.notEqual(geo.displayKey([a]), geo.displayKey([a, b]));
});
