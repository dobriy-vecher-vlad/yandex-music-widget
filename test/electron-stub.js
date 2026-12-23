// Подставной electron: модулям главного процесса в тестах хватает экрана и пути к настройкам.
const Module = require('module');
const os = require('os');
const path = require('path');

const stub = {
  workArea: { x: 0, y: 0, width: 1920, height: 1032 },
  menu: null, // последнее открытое меню
  Menu: { buildFromTemplate: (items) => ({ popup: () => { stub.menu = items; } }) },
  clipboard: { writeText() {} },
  app: { getPath: () => path.join(os.tmpdir(), 'ymw-test-unused'), getVersion: () => '0.0.0' },
  screen: {
    getDisplayMatching: () => ({ workArea: stub.workArea }),
    getPrimaryDisplay: () => ({ workArea: stub.workArea }),
  },
};

const load = Module._load;
Module._load = (request, ...rest) => (request === 'electron' ? stub : load(request, ...rest));

module.exports = stub;
