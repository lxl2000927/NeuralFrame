'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');

// Two game cards scan at the same time - which is what the grid always does.
// Each handler used to keep its own parsed copy of library.json across the
// await and write that copy back, so the slower scan overwrote the faster
// one's result and a card came back empty until it was scanned again.
test('concurrent scans both survive in the saved library', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'swapper-state-race-'));
  // A library created before its first scan may contain preferences only.
  fs.writeFileSync(path.join(root, 'library.json'), JSON.stringify({ lang: 'en' }));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const main = path.resolve(__dirname, '../main.js');
  const realRequire = createRequire(main);
  const handlers = new Map();

  const target = (dir) => ({ path: path.join(dir, 'Game.exe'), rel: 'Game.exe', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12' });
  // The first scan takes longer than the second, so the finishing order is the
  // opposite of the starting order - exactly the case that lost a write.
  const delays = { slow: 60, fast: 5 };
  const stubs = {
    electron: {
      app: { setAppUserModelId() {}, whenReady: () => ({ then() {} }), on() {}, getPath: () => root },
      BrowserWindow: { fromWebContents: () => null },
      Menu: { buildFromTemplate: () => ({ popup() {} }) },
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
      dialog: { showMessageBox: async () => ({ response: 1 }) },
      clipboard: { writeText() {} }
    },
    './src/core/scan.js': {
      scanGame: async (dir) => {
        await new Promise(resolve => setTimeout(resolve, path.basename(dir) === 'slow' ? delays.slow : delays.fast));
        return { chosen: target(dir), exeCandidates: [target(dir)], dlssFiles: [], streamlineFiles: [], reshade: { installed: false } };
      },
      scanSource: () => ({ ok: false })
    },
    './src/shared/install-routes': { nativeDlssPresent: () => true, routesFor: () => ['native'], recommendedRoute: () => 'native' }
  };
  const context = vm.createContext({ require: name => stubs[name] || realRequire(name), __dirname: path.dirname(main), process, Buffer, console, setTimeout, clearTimeout });
  vm.runInContext(fs.readFileSync(main, 'utf8'), context, { filename: main });

  const slow = path.join(root, 'slow');
  const fast = path.join(root, 'fast');
  await Promise.all([handlers.get('scan')({}, slow), handlers.get('scan')({}, fast)]);

  const saved = JSON.parse(fs.readFileSync(path.join(root, 'library.json'), 'utf8'));
  const dirs = Object.values(saved.scans).map(row => row.dir).sort();
  assert.equal(saved.lang, 'en');
  assert.deepEqual(dirs, [fast, slow], 'both scan results must be in the file');
});

test('cold scan batches persist once per chunk, preserve newer writes and discard pre-reset results', async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nf-card-batch-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const main=path.resolve(__dirname,'../main.js'), realRequire=createRequire(main), handlers=new Map();
  const electron={app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>root},ipcMain:{handle:(key,fn)=>handlers.set(key,fn)}};
  let wait, writes=0;
  const file=path.join(root,'library.json');
  const rename=fs.renameSync;
  t.mock.method(fs,'renameSync',(from,to)=>{if(to===file)writes++;return rename(from,to);});
  const inspection={run:async(_task,dir)=>{
    await wait;
    return {chosen:{path:path.join(dir,'game.exe'),rel:'game.exe',api:'dxgi',apiLabel:'DirectX 12',bitness:64},dlssFiles:[],reshade:{}};
  }};
  const ctx=vm.createContext({require:name=>name==='electron'?electron:realRequire(name),
    inspection,__dirname:path.dirname(main),process,Buffer,console,setTimeout,clearTimeout});
  vm.runInContext(fs.readFileSync(main,'utf8'),ctx,{filename:main});
  vm.runInContext('gameInspection=inspection',ctx);
  const dirs=Array.from({length:500},(_,i)=>path.join(root,'game'+i));
  for(let i=0;i<dirs.length;i+=16)await handlers.get('scan-cards')({},dirs.slice(i,i+16));
  assert.equal(writes,32);
  const state=()=>JSON.parse(fs.readFileSync(file,'utf8'));
  assert.equal(Object.keys(state().scans).length,500);
  let finish;wait=new Promise(resolve=>{finish=resolve;});
  const batch=handlers.get('scan-cards')({},[dirs[0],dirs[1]]);
  await handlers.get('set-lang')({},'en');
  vm.runInContext('loadState().scans[keyFor('+JSON.stringify(dirs[0])+')]={manual:true}',ctx);
  finish();await batch;
  assert.equal(state().lang,'en');
  assert.ok(Object.values(state().scans).some(row=>row.manual));
  wait=new Promise(resolve=>{finish=resolve;});
  const stale=handlers.get('scan-cards')({},[dirs[0]]);
  handlers.get('reset')();finish();await stale;
  assert.equal(fs.existsSync(file),false);
});

test('existing non-Steam cards use one title probe without rewalking the game or replacing rendering evidence',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nf-title-migration-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const main=path.resolve(__dirname,'../main.js'), realRequire=createRequire(main), handlers=new Map();
  const electron={app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>root},ipcMain:{handle:(key,fn)=>handlers.set(key,fn)}};
  const dir=path.join(root,'SilverPalace');
  const game={dir,name:'SilverPalace',launcher:'Added by hand',searchAliases:[],storeId:null};
  const calls=[];
  const inspection={run:async(task,dir,options)=>{
    calls.push([task,options.exe]);
    return {clientTitle:'Silver Palace'};
  }};
  const titles={...realRequire('./src/core/game-search-aliases')};
  const ctx=vm.createContext({require:name=>name==='electron'?electron:name==='./src/core/game-search-aliases'?titles:realRequire(name),
    dir,game,inspection,__dirname:path.dirname(main),process,Buffer,console,setTimeout,clearTimeout});
  vm.runInContext(fs.readFileSync(main,'utf8'),ctx,{filename:main});
  vm.runInContext('gameInspection=inspection; gameByDirectory.set(pathKey(dir),game); loadState().scans[keyFor(dir)]={dir,exe:"game.exe",api:"DirectX 12",scannedAt:73,rules:SCAN_RULES}',ctx);
  const cached=()=>vm.runInContext('cachedCard(loadState().scans[keyFor(dir)],game)',ctx);
  assert.equal(cached().titlePending,true);
  const [updated]=await handlers.get('scan-cards')({},[dir]);
  assert.deepEqual(calls,[['title','game.exe']]);
  assert.equal(updated.api,'DirectX 12');
  assert.equal(updated.scannedAt,73);
  assert.equal(cached().titlePending,undefined);
  assert.deepEqual(cached().searchAliases,['白银之城','Silver Palace']);
  assert.deepEqual(updated.searchAliases,['白银之城','Silver Palace']);
  assert.equal(vm.runInContext("Object.hasOwn(loadState().scans[keyFor(dir)],'searchAliases')",ctx),false);
  titles.verifiedTitle=()=>[];
  assert.equal(cached().searchAliases,undefined);
  titles.verifiedTitle=title=>title==='Silver Palace' ? ['修订译名',title] : [];
  assert.deepEqual(cached().searchAliases,['修订译名','Silver Palace']);
  assert.deepEqual(calls,[['title','game.exe']]);
  assert.equal(cached().scannedAt,73);
  game.launcher='Steam';
  assert.equal(cached().searchAliases,undefined);
  assert.equal(cached().titlePending,undefined);
});

test('a setting saved while a scan is in flight is not rolled back by it', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'swapper-state-setting-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const main = path.resolve(__dirname, '../main.js');
  const realRequire = createRequire(main);
  const handlers = new Map();
  const target = { path: path.join(root, 'g', 'Game.exe'), rel: 'Game.exe', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12' };
  const stubs = {
    electron: {
      app: { setAppUserModelId() {}, whenReady: () => ({ then() {} }), on() {}, getPath: () => root },
      BrowserWindow: { fromWebContents: () => null },
      Menu: { buildFromTemplate: () => ({ popup() {} }) },
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
      dialog: { showMessageBox: async () => ({ response: 1 }) },
      clipboard: { writeText() {} }
    },
    './src/core/scan.js': {
      scanGame: async () => {
        await new Promise(resolve => setTimeout(resolve, 40));
        return { chosen: target, exeCandidates: [target], dlssFiles: [], streamlineFiles: [], reshade: { installed: false } };
      },
      scanSource: () => ({ ok: false })
    },
    './src/shared/install-routes': { nativeDlssPresent: () => true, routesFor: () => ['native'], recommendedRoute: () => 'native' }
  };
  const context = vm.createContext({ require: name => stubs[name] || realRequire(name), __dirname: path.dirname(main), process, Buffer, console, setTimeout, clearTimeout });
  vm.runInContext(fs.readFileSync(main, 'utf8'), context, { filename: main });

  const scanning = handlers.get('scan')({}, path.join(root, 'g'));
  await handlers.get('set-lang')({}, 'ar');
  await scanning;

  const saved = JSON.parse(fs.readFileSync(path.join(root, 'library.json'), 'utf8'));
  assert.equal(saved.lang, 'ar', 'the language chosen mid-scan must still be there');
  assert.equal(Object.keys(saved.scans).length, 1, 'and the scan result too');
});
