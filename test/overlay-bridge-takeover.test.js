'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const ipcMain = new (require('node:events').EventEmitter)();

// Outside Electron, require('electron') hands back a path string, so the
// bridge's ipcMain listeners are stubbed before it is loaded.
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true, children: [], paths: [],
  exports: { ipcMain }
};

const startBridge = require('../src/overlay-bridge.js');

// The bridge needs a window to render the panel into; these tests are about the
// pipe, so a stand-in that never paints is enough.
class FakeWindow {
  constructor() {
    this.webContents = {
      on() {}, once() {}, setFrameRate() {}, invalidate() {}, send() {},
      setWindowOpenHandler() {}, enableDeviceEmulation() {}, sendInputEvent() {},
      executeJavaScript: async () => 320,
      isDestroyed: () => false
    };
  }
  loadFile() { return Promise.resolve(); }
  setContentSize() {}
  on() {}
  destroy() { this.destroyed = true; }
  isDestroyed() { return Boolean(this.destroyed); }
}

const connect = (pipeName) => new Promise((resolve, reject) => {
  const socket = net.connect(pipeName);
  socket.on('connect', () => resolve(socket));
  socket.on('error', reject);
});

const settle = (ms = 120) => new Promise(resolve => setTimeout(resolve, ms));

test('closing during panel load releases IPC and does not subscribe a dead renderer', async t => {
  const events = require('../src/overlay-preferences').events;
  const before = events.listenerCount('change');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-overlay-closed-'));
  t.after(() => fs.rmSync(root,{recursive:true, force:true}));
  class ClosingWindow extends FakeWindow {
    on(event, handler) { if (event === 'closed') this.notifyClosed = handler; }
    async loadFile() {
      this.destroy();
      this.notifyClosed();
      this.webContents.executeJavaScript = async () => { throw Error('window closed'); };
    }
  }
  await assert.rejects(startBridge({BrowserWindow:ClosingWindow, userData:root}), /closed/);
  assert.equal(events.listenerCount('change'), before);
  assert.equal(ipcMain.listenerCount('lab-overlay-control'), 0);
  assert.equal(ipcMain.listenerCount('lab-overlay-resize'), 0);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('the desktop and development bridges load their own generated overlay entry', async t => {
  class EntryWindow extends FakeWindow {
    constructor() {
      super();
      this.events = new Map();
      this.webContents.on = (event, callback) => this.events.set(event, callback);
    }
    async loadFile(file) { this.file = file; }
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-entry-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  for (const devUI of [false,true]) {
    const live = await startBridge({BrowserWindow:EntryWindow,userData:root,devUI});
    try {
      const expected = path.resolve(__dirname,devUI ? '../dist/dev-ui' : '../src/ui-dist','overlay-panel.html');
      assert.equal(live.window.file,expected);
      const blocked = url => {
        let denied = false;
        live.window.events.get('will-navigate')({preventDefault:() => { denied = true; }},url);
        return denied;
      };
      assert.equal(blocked(require('node:url').pathToFileURL(expected).href),!devUI);
      assert.equal(blocked('http://127.0.0.1:5173/overlay-panel.html'),true);
    } finally { live.close(); }
  }
});

test('Proton authenticates before rendering or accepting input and retires only its own endpoint', async t => {
  const live = await bridge(t, 5000, 'linux');
  const {address, token} = tcpEndpoint(live);
  if (process.platform !== 'win32') assert.equal(fs.statSync(live.endpoint).mode & 0o777, 0o600);
  const wrong = await connect(address);
  wrong.write('x'.repeat(32));
  await new Promise(resolve => wrong.once('close', resolve));
  assert.equal(live.state().connected, false);
  const first = await connect(address);
  const frames = [];
  first.on('data', data => frames.push(data));
  first.write(token.slice(0, 7));
  await settle();
  assert.equal(live.state().connected, false);
  assert.equal(frames.length, 0);
  const hello = Buffer.alloc(20);
  hello.writeUInt32LE(0x31494c44);
  hello.writeInt32LE(require('../src/overlay-protocol').HELLO_VALUE, 16);
  first.write(Buffer.concat([Buffer.from(token.slice(7)), hello]));
  await settle();
  assert.equal(live.state().connected, true);
  assert.equal(Buffer.concat(frames).readUInt32LE(0), 0x31484c44);
  const unfinished = await connect(address);
  const closed = new Promise(resolve => unfinished.once('close', resolve));
  first.destroy();
  fs.writeFileSync(live.endpoint, 'tcp4 12345 ' + 'f'.repeat(32));
  live.close();
  await closed;
  assert.equal(fs.readFileSync(live.endpoint, 'utf8'), 'tcp4 12345 ' + 'f'.repeat(32));
});

function publish(socket, effects) {
  const body = Buffer.from(JSON.stringify({epoch:1, effects, tools:[]}));
  const header = Buffer.alloc(8);
  header.writeUInt32LE(0x31534c44);
  header.writeUInt32LE(body.length, 4);
  socket.write(Buffer.concat([header, body]));
}

async function bridge(t, idleTakeoverMs = 5000, platform = process.platform) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'dlss5-swapper-bridge-'));
  const live = await startBridge({ BrowserWindow: FakeWindow, userData, idleTakeoverMs, platform });
  t.after(() => { live.close(); fs.rmSync(userData, { recursive: true, force: true }); });
  return live;
}

function tcpEndpoint(live) {
  const [, port, token] = fs.readFileSync(live.endpoint, 'utf8').match(/^tcp4 ([1-9][0-9]{0,4}) ([a-f0-9]{32})$/);
  return {address:{host:'127.0.0.1', port:Number(port)}, token};
}
async function connectLive(live) {
  if (live.pipeName) return connect(live.pipeName);
  const {address, token} = tcpEndpoint(live);
  const socket = await connect(address);
  socket.write(token);
  return socket;
}

test('a game left holding the pipe does not lock every later game out', async (t) => {
  // A short takeover window keeps the test quick; the shipped one is 5 s.
  const live = await bridge(t, 400);
  assert.equal(live.state().listening, true);
  assert.equal(live.state().connected, false);

  const first = await connectLive(live);
  const statuses = [];
  const sender = live.window.webContents;
  sender.send = (channel, status) => { if (channel === 'lab-overlay-status') statuses.push(status); };
  publish(first, true);
  await settle();
  assert.equal(live.state().connected, true, 'the first game is attached');
  assert.equal(live.getStatus().effects, true);
  const oldSession = statuses.at(-1).session;

  // A second game while the first is alive is refused, as designed: one game
  // at a time may drive the panel.
  const second = await connectLive(live);
  await settle();
  assert.equal(second.destroyed, true, 'the second connection is closed');
  assert.equal(live.state().connected, true, 'and the first keeps the panel');

  // Now the first goes silent - a crashed or killed game whose end of the pipe
  // was never closed. Nothing arrives from it for longer than the takeover
  // window, and the next game knocks.
  await settle(600);
  const third = await connectLive(live);
  await settle();
  assert.equal(third.destroyed, false, 'the next game is let in');
  assert.equal(live.state().connected, true);
  assert.equal(live.state().game, false, 'a new socket must publish its own status');
  assert.equal(statuses.at(-1), null);
  const packets = [];
  third.on('data', data => packets.push(data));
  publish(third, false);
  await settle();
  assert.equal(live.getStatus().effects, false);
  const session = statuses.at(-1).session;
  assert.notEqual(session, oldSession);
  const cmd = {epoch:1, id:0, kind:3, value:1};
  ipcMain.emit('lab-overlay-control', {sender}, {...cmd, session:oldSession});
  await settle();
  assert.equal(packets.length, 0, 'late control from the first game is ignored even when epochs match');
  ipcMain.emit('lab-overlay-control', {sender}, {...cmd, session});
  await settle();
  assert.equal(Buffer.concat(packets).readUInt32LE(0), 0x31434c44);
  first.destroy(); third.destroy();
});

test('the bridge reports what it is doing', async (t) => {
  const live = await bridge(t);
  assert.deepEqual(
    { listening: live.state().listening, connected: live.state().connected, game: live.state().game },
    { listening: true, connected: false, game: false });
  assert.ok(fs.existsSync(live.endpoint), 'the endpoint the add-on reads is written');
  if (process.platform === 'win32') assert.match(live.pipeName, /^\\\\\.\\pipe\\dlss5-swapper-bridge-/i);
  else assert.ok(tcpEndpoint(live).address.port > 0);

  const socket = await connectLive(live);
  await settle();
  assert.equal(live.state().connected, true);
  socket.destroy();
  await settle();
  assert.equal(live.state().connected, false, 'and it notices the game leaving');

  live.close();
  assert.equal(live.state().listening, false);
  assert.equal(fs.existsSync(live.endpoint), false, 'the endpoint is removed on close');
});

test('an already deployed F8 client shares the NeuralFrame session and follows hotkey changes after migration', {skip:process.platform !== 'win32'}, async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(),'neuralframe-f8-upgrade-'));
  const userData = path.join(base,'NeuralFrame'), legacyProfile = path.join(base,'dlss5-swapper-enhanced');
  fs.mkdirSync(legacyProfile);
  const legacySettings = path.join(legacyProfile,'overlay-preferences.json');
  const prefs = require('../src/overlay-preferences');
  fs.writeFileSync(legacySettings,JSON.stringify({...prefs.defaults(),hotkey:{key:118,mods:0}}));
  t.after(() => fs.rmSync(base, {recursive:true, force:true}));
  const live = await startBridge({BrowserWindow:FakeWindow, userData, legacyProfile});
  t.after(() => live.close());
  const oldEndpoint = path.join(legacyProfile,'overlay-bridge.endpoint');
  assert.equal(fs.readFileSync(oldEndpoint,'utf8'), fs.readFileSync(live.endpoint,'utf8'));
  assert.deepEqual(JSON.parse(fs.readFileSync(legacySettings)).hotkey,{key:119,mods:0});
  const legacyPipe = live.pipeName.replace('NeuralFrame-overlay-', 'dlss5-swapper-enhanced-overlay-');
  const socket = await connect(legacyPipe);
  publish(socket, true); await settle();
  assert.equal(live.getStatus().effects,true);
  const other = await connect(live.pipeName); await settle();
  assert.equal(other.destroyed,true);
  prefs.save(userData,{hotkey:{key:120,mods:1}});
  assert.deepEqual(prefs.read(legacyProfile).hotkey,{key:120,mods:1});
  socket.destroy(); live.close();
  assert.equal(fs.existsSync(oldEndpoint),false);
});

test('a migrated desktop does not replace a live older bridge endpoint', {skip:process.platform !== 'win32'}, async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(),'neuralframe-f8-owners-'));
  const userData = path.join(base,'NeuralFrame'), legacyProfile = path.join(base,'dlss5-swapper-enhanced');
  const previous = await startBridge({BrowserWindow:FakeWindow, userData:legacyProfile});
  const token = fs.readFileSync(previous.endpoint,'utf8');
  let current;
  try {
    current = await startBridge({BrowserWindow:FakeWindow, userData, legacyProfile});
    assert.equal(current.state().listening,true);
    assert.equal(fs.readFileSync(previous.endpoint,'utf8'),token);
    current.close();
    assert.equal(fs.readFileSync(previous.endpoint,'utf8'),token);
    previous.close();
    fs.writeFileSync(previous.endpoint, 'unrecognized file');
    current = await startBridge({BrowserWindow:FakeWindow, userData, legacyProfile});
    current.close();
    assert.equal(fs.readFileSync(previous.endpoint,'utf8'),'unrecognized file');
  } finally {
    current?.close(); previous.close(); fs.rmSync(base,{recursive:true,force:true});
  }
});
