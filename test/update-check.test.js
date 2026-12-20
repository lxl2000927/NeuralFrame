'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('module');

// The update lookup runs in the main process against the real GitHub endpoint.
// Here the network is a stub, so the test is about what the app concludes.
function load(t, { version = '2.2.1', fetchImpl, request, channel = 'upstream', releaseRepository, appImage = false, electronVersion = version, windows, preferences } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'swapper-update-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  if (preferences) fs.writeFileSync(path.join(root,'library.json'),JSON.stringify(preferences));
  const main = path.resolve(__dirname, '../main.js');
  const realRequire = createRequire(main);
  const handlers = new Map();
  const calls = { count: 0 };
  const stubs = {
    './package.json': {version, distribution:{channel,releaseRepository,upstreamRepository:'skyi7943-cmd/DLSS5-Swapper-Enhanced'}},
    electron: {
      net: { request, fetch: async (...args) => { calls.count++; return fetchImpl(...args); } },
      app: { setAppUserModelId() {}, whenReady: () => ({ then() {} }), on() {}, getPath: () => root, getVersion: () => electronVersion,
        relaunch: options => { calls.relaunch = options.execPath; }, quit() {} },
      BrowserWindow: { fromWebContents: () => null },
      Menu: { buildFromTemplate: () => ({ popup() {} }) },
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
      dialog: { showMessageBox: async () => ({ response: 1 }) },
      shell: {openPath: async file => { calls.installer = file; return ''; }, showItemInFolder: file => { calls.revealed = file; }},
      clipboard: { writeText() {} }
    },
    './src/core/scan.js': { scanGame: async () => ({ chosen: null, exeCandidates: [] }), scanSource: () => ({ ok: false }) }
  };
  const context = vm.createContext({
    require: name => stubs[name] || realRequire(name),
    __dirname: path.dirname(main),
    process: Object.assign(new EventEmitter(), appImage
      ? {env:{...process.env, APPIMAGE:path.join(root, 'current.AppImage')}, platform:'linux', arch:'arm64'}
      : windows ? {env:windows === 'portable' ? {PORTABLE_EXECUTABLE_DIR:root} : {}, platform:'win32', arch:'x64'}
      : {env:process.env, platform:process.platform}),
    Buffer, console, setTimeout, clearTimeout,
    AbortSignal, AbortController,
    fetch: async (...args) => { calls.count++; return fetchImpl(...args); }
  });
  vm.runInContext(fs.readFileSync(main, 'utf8'), context, { filename: main });
  return { handlers, calls, root, updates:vm.runInContext('softwareUpdates', context) };
}

const release = (tag) => ({ ok: true, json: async () => ({ tag_name: tag }) });

test('manual preview builds do not query or prefetch the stable channel',async t=>{
  for (const [version, channel] of [['1.0.0-preview.1','independent'],['1.0.0','preview']]) {
    const {handlers,calls}=load(t,{version,channel,releaseRepository:'acme/app',windows:'setup',
      preferences:{backgroundUpdates:true},fetchImpl:()=>assert.fail('manual preview must stay offline')});
    const result=await handlers.get('update-check')({},true);
    assert.equal(result.status,'manual');
    assert.equal(result.backgroundUpdates,false);
    assert.equal(result.newer,false);
    assert.equal((await handlers.get('update-download')({})).ok,false);
    for (const action of ['update-apply','update-rollback']) {
      const result=await handlers.get(action)({});
      assert.equal(result.ok,false);
      assert.match(result.message,/手动|manually/i);
    }
    assert.throws(()=>handlers.get('update-background')({},true));
    assert.equal(calls.count,0);
  }
});

test('an AppImage preview does not recover or roll back files belonging to another channel',async t=>{
  const {handlers,root,calls}=load(t,{version:'2.0.0-preview.2',appImage:true});
  const file=path.join(root,'current.AppImage');
  fs.writeFileSync(file+'.previous','stable app');
  assert.equal((await handlers.get('update-check')({},true)).status,'manual');
  assert.equal((await handlers.get('update-rollback')({})).ok,false);
  assert.equal(fs.readFileSync(file+'.previous','utf8'),'stable app');
  assert.equal(fs.existsSync(file),false);
  assert.equal(calls.count,0);
  assert.equal(calls.relaunch,undefined);
});

test('a late release lookup cannot start a background transfer after shutdown',async t=>{
  const {handlers,requests,updates}=autoFixture(t,'setup',undefined,{backgroundUpdates:true});
  const checking=handlers.get('update-check')();
  updates.onQuit();
  const result=await checking;
  assert.equal(result.downloading,false);
  assert.equal((await handlers.get('update-download')({})).ok,false);
  assert.deepEqual(requests,[]);
});

test('independent version line never treats an upstream 2.x release as its update', async t => {
  const {handlers,calls}=load(t,{version:'0.1.0',channel:'independent',fetchImpl:async()=>release('v2.3.1')});
  const answer=await handlers.get('update-check')();
  assert.equal(answer.current,'0.1.0');assert.equal(answer.newer,false);assert.equal(answer.status,'unconfigured');assert.equal(calls.count,0);
});

test('independent release check uses only its configured repository', async t => {
  const {handlers,calls}=load(t,{version:'0.1.0',channel:'independent',releaseRepository:'lxl2000927/NeuralFrame',fetchImpl:async (url, options)=>{
    assert.equal(url,'https://api.github.com/repos/lxl2000927/NeuralFrame/releases/latest');
    assert.equal(options.headers['User-Agent'],'NeuralFrame/0.1.0');return release('v0.1.1');
  }});
  const result=await handlers.get('update-check')();assert.equal(result.newer,true);assert.equal(result.latest,'0.1.1');assert.equal(calls.count,1);
});

test('a newer release is reported, an older or equal one is not', async (t) => {
  for (const [tag, newer] of [['v2.2.2', true], ['v2.3.0', true], ['v3.0.0', true],
    ['v2.2.1', false], ['v2.2.0', false], ['v2.10.0', true]]) {
    const { handlers } = load(t, { fetchImpl: async () => release(tag) });
    const answer = await handlers.get('update-check')();
    assert.equal(answer.newer, newer, `${tag} against 2.2.1`);
    assert.equal(answer.current, '2.2.1');
    assert.equal(answer.latest, tag.replace(/^v/, ''));
  }
});

test('automatic checks reuse the launch result', async (t) => {
  const { handlers, calls } = load(t, { fetchImpl: async () => release('v9.0.0') });
  const first = await handlers.get('update-check')();
  const second = await handlers.get('update-check')();
  assert.equal(first.newer, true);
  assert.deepEqual(second, first);
  assert.equal(calls.count, 1, 'the answer is kept for the session');
});

test('an offline AppImage can roll back locally and cannot process a competing switch before restart', async t => {
  const {root, handlers, calls} = load(t, {appImage:true, fetchImpl:async () => {throw Error('offline');}});
  const current = path.join(root, 'current.AppImage');
  fs.writeFileSync(current, 'new'); fs.writeFileSync(current + '.previous', 'old');
  const answer = await handlers.get('update-check')();
  assert.equal(answer.latest, null);
  assert.equal(answer.rollbackAvailable, true);
  const rollback = handlers.get('update-rollback')();
  assert.equal((await handlers.get('update-apply')()).ok, false);
  assert.equal((await handlers.get('update-rollback')()).ok, false);
  assert.equal((await rollback).ok, true);
  assert.equal((await handlers.get('update-rollback')()).ok, false);
  assert.equal(fs.readFileSync(current, 'utf8'), 'old');
  assert.equal(fs.readFileSync(current + '.rejected', 'utf8'), 'new');
  assert.equal(calls.count, 1);
});

test('AppImage prefetch is opt-in, deduplicated and leaves the running image and backup alone',async t=>{
  const name='NeuralFrame-4.0.0-arm64.AppImage', bytes=Buffer.from('independent AppImage release');
  const sha=require('node:crypto').createHash('sha512').update(bytes).digest('base64');
  const prefix='https://github.com/acme/app/releases/download/v4.0.0/';
  const assets=[name,'latest-linux-arm64.yml'].map(file=>({name:file,size:bytes.length,browser_download_url:prefix+file}));
  let downloads=0;
  const {root,calls,handlers}=load(t,{appImage:true,preferences:{backgroundUpdates:true},channel:'independent',
    releaseRepository:'acme/app',fetchImpl:async url=>{
      if (url.includes('api.github.com')) return Response.json({tag_name:'v4.0.0',assets});
      if (url.endsWith('.yml')) return new Response('files:\n  - url: '+name+'\n    sha512: '+sha+'\n    size: '+bytes.length);
      assert.equal(url,prefix+name);
      downloads++;
      return new Response(bytes);
    }});
  const current=path.join(root,'current.AppImage'),staged=path.join(root,'.neuralframe-update',name+'.verified');
  fs.writeFileSync(current,'running');
  fs.writeFileSync(current+'.previous','previous');
  const check=handlers.get('update-check'),download=handlers.get('update-download');
  assert((await check()).backgroundTransfer);
  const [a,b]=await Promise.all([download({}),download({})]);
  assert(a.ok && b.staged && !a.downloading);
  assert((await check({},true)).staged);
  assert.equal(downloads,1);
  assert.deepEqual(fs.readFileSync(staged),bytes);
  if (process.platform==='linux') assert.equal(fs.statSync(staged).mode & 0o111,0);
  assert.equal(fs.readFileSync(current,'utf8'),'running');
  assert.equal(fs.readFileSync(current+'.previous','utf8'),'previous');
  assert.equal(calls.relaunch,undefined);
});

test('cancelling an AppImage through IPC lets the same update download again', async t => {
  const name = 'test-arm64.AppImage', bytes = Buffer.from('new'), prefix = 'https://github.com/acme/app/releases/download/v4/';
  const sha = require('node:crypto').createHash('sha512').update(bytes).digest('base64');
  const assets = [name,'latest-linux-arm64.yml'].map(filename => ({name:filename,size:bytes.length,browser_download_url:prefix+filename}));
  let attempts = 0;
  const {root,handlers} = load(t,{appImage:true, channel:'independent', releaseRepository:'acme/app', fetchImpl:async url => {
    if (url.includes('api.github.com')) return Response.json({tag_name:'v4.0.0', assets});
    if (url.endsWith('.yml')) return new Response(`files:\n  - url: ${name}\n    sha512: ${sha}\n    size: ${bytes.length}`);
    if (++attempts === 1) return new Response(new ReadableStream({start(stream){stream.enqueue(bytes.subarray(0,1));}}));
    return new Response(bytes);
  }});
  fs.writeFileSync(path.join(root,'current.AppImage'),'old');
  assert.equal((await handlers.get('update-check')()).canInstall,true);
  const sender = {isDestroyed:() => false,send() {if (attempts === 1) handlers.get('update-cancel-download')();}};
  const first = await handlers.get('update-download')({sender});
  assert.equal(first.ok,false);
  assert.match(first.message,/已取消下载/);
  assert.equal((await handlers.get('update-download')({sender})).staged,true);
});

test('cancelling a Windows download stops the reader, removes the partial and allows retry', async t => {
  const name = 'NeuralFrame-4.0.0-Setup-x64.exe', bytes = Buffer.from('windows installer');
  const asset = {name, size:bytes.length,
    browser_download_url:'https://github.com/acme/app/releases/download/v4.0.0/' + name,
    digest:'sha256:' + require('node:crypto').createHash('sha256').update(bytes).digest('hex')};
  let attempts = 0;
  const {root, handlers} = load(t, {windows:'setup', channel:'independent', releaseRepository:'acme/app',
    fetchImpl:async url => {
      if (url.includes('api.github.com')) return Response.json({tag_name:'v4.0.0', assets:[asset]});
      attempts++;
      return new Response(bytes);
    }});
  assert.equal((await handlers.get('update-check')()).canInstall, true);
  const sender = {isDestroyed:() => false, send(_channel, progress) {
    if (attempts === 1 && progress.received) handlers.get('update-cancel-download')();
  }};
  const download = () => handlers.get('update-download')({sender});
  const cancelled = await download();
  assert.equal(cancelled.ok, false);
  assert.match(cancelled.message, /已取消下载/);
  assert.deepEqual(fs.readdirSync(path.join(root, 'NeuralFrame')), []);
  assert.equal((await download()).staged, true);
  assert.equal(attempts, 2);
});

test('AppImage IPC refreshes invalid staging and keeps one candidate across concurrent download, check and install requests', async t => {
  const repo = 'acme/app', base = 'https://github.com/' + repo + '/releases/download/v3/';
  const name = 'NeuralFrame-3.0.0-arm64.AppImage', bytes = Buffer.from('release bytes');
  const sha = require('node:crypto').createHash('sha512').update(bytes).digest('base64');
  const assets = [name, 'latest-linux-arm64.yml'].map(item => ({name:item, size:bytes.length, browser_download_url:base+item}));
  let downloads = 0, entered, resume;
  const started = new Promise(resolve => {entered = resolve;});
  const allowed = new Promise(resolve => {resume = resolve;});
  const {root, handlers} = load(t, {appImage:true, channel:'independent', releaseRepository:repo, fetchImpl:async url => {
    if (url.includes('api.github.com')) return Response.json({tag_name:'v3.0.0', assets});
    if (url === base + 'latest-linux-arm64.yml')
      return new Response(`files:\n  - url: ${name}\n    sha512: ${sha}\n    size: ${bytes.length}\n`);
    assert.equal(url, base + name);
    downloads++; entered(); await allowed; return new Response(bytes);
  }});
  const check = handlers.get('update-check'), download = handlers.get('update-download');
  const current = path.join(root, 'current.AppImage'), staged = path.join(root, '.neuralframe-update', name + '.verified');
  fs.writeFileSync(current, 'baseline'); fs.mkdirSync(path.dirname(staged));
  fs.writeFileSync(staged, Buffer.alloc(bytes.length, 1));
  assert.equal((await check()).staged, false, 'a corrupted file already present at startup is downloadable');
  fs.writeFileSync(staged, bytes);
  assert.equal((await check({}, true)).staged, true);
  fs.writeFileSync(staged, Buffer.alloc(bytes.length, 2));
  const failed = await handlers.get('update-apply')();
  assert.equal(failed.ok, false); assert.match(failed.message, /重新下载/);
  assert.equal((await check()).staged, false, 'the About pane immediately receives the cached download action');
  const sender = {isDestroyed:() => false, send() {}};
  const first = download({sender});
  await started;
  const second = download({sender});
  assert.equal((await check({}, true)).latest, '3.0.0');
  assert.equal((await handlers.get('update-rollback')()).ok, false);
  resume();
  assert.equal((await first).staged, true); assert.equal((await second).staged, true); assert.equal(downloads, 1);
  const rename = fs.promises.rename.bind(fs.promises);
  const backupWrite = t.mock.method(fs.promises, 'rename', async (from, to) => {
    if (to === current + '.previous') throw Error('fixture stopped finalizing backup');
    return rename(from, to);
  });
  const installed = await handlers.get('update-apply')();
  assert.equal(installed.ok, true, 'a switch that already took effect must restart instead of offering to install the same image again');
  assert.ok(installed.message);
  assert.equal(fs.readFileSync(current, 'utf8'), bytes.toString());
  backupWrite.mock.restore();
  await require('../src/core/appimage-update').recoverInterrupted(current);
  assert.equal(fs.readFileSync(current + '.previous', 'utf8'), 'baseline');
});

test('manual checks retry an offline result and share an in-flight release query', async t => {
  let online = false, tag = 'v2.2.2';
  const {handlers, calls} = load(t, {fetchImpl: async () => {
    if (!online) throw Error('offline');
    return release(tag);
  }});
  const check = handlers.get('update-check');
  assert.equal((await check()).latest, null);
  online = true;
  const [first, second] = await Promise.all([check({}, true), check({}, true)]);
  assert.equal(first.latest, '2.2.2');
  assert.deepEqual(first, second);
  assert.equal(calls.count, 2);
  tag = 'v2.2.3';
  assert.equal((await check({}, true)).latest, '2.2.3');
  assert.equal((await check()).latest, '2.2.3');
  assert.equal(calls.count, 3);
});

test('being offline, rate-limited or blocked says nothing at all', async (t) => {
  for (const fetchImpl of [
    async () => { throw new Error('getaddrinfo ENOTFOUND'); },
    async () => ({ ok: false, status: 403 }),
    async () => ({ ok: true, json: async () => ({}) })
  ]) {
    const { handlers } = load(t, { fetchImpl });
    const answer = await handlers.get('update-check')();
    assert.equal(answer.newer, false, 'no notice is shown');
    assert.equal(answer.current, '2.2.1', 'and the running version is still reported');
  }
});

// A lookup that could not run reported {latest: null, newer: false}, which must
// remain clearly distinct from "already up to date".
test('a failed lookup is distinguishable from being up to date', async () => {
  const { releaseText } = await import('../ui/src/features/softwareUpdateStatus.ts');
  const { setLanguage } = await import('../ui/src/i18n.ts');

  const failed = { current: '0.1.8', latest: null, newer: false };
  const failedCustom = { current: '0.1.8', latest: null, newer: false, message: '下载服务返回 HTTP 503' };
  const current = { current: '0.1.8', latest: '0.1.8', newer: false };
  const behind = { current: '0.1.8', latest: '0.1.9', newer: true };
  const staged = { current: '0.1.8', latest: '0.1.9', newer: true, staged: true };
  const ahead = { current: '0.1.9', latest: '0.1.8', newer: false };

  try {
    setLanguage('zh', false);
    assert.equal(releaseText(failed), '暂时无法读取发布源，稍后再试。');
    assert.notEqual(releaseText(failed), releaseText(current), 'failed lookup must not read as up to date');
    assert.equal(releaseText(failedCustom), '下载服务返回 HTTP 503');
    assert.equal(releaseText(current), '当前已是最新版本 0.1.8');
    assert.equal(releaseText(behind), '发现新版本 0.1.9（当前 0.1.8）');
    assert.equal(releaseText(staged), '更新 0.1.9 已就绪');
    assert.equal(releaseText(ahead), '本机版本 0.1.9，发布源版本 0.1.8');

    setLanguage('en', false);
    assert.equal(releaseText(failed), 'The release source is currently unavailable. Try again later.');
    assert.notEqual(releaseText(failed), releaseText(current), 'English failed lookup must not read as up to date');
    assert.equal(releaseText(failedCustom), 'The download server returned HTTP 503.');
    assert.equal(releaseText(current), 'You have the latest version 0.1.8');
    assert.equal(releaseText(behind), 'New version 0.1.9 available (current: 0.1.8)');
    assert.equal(releaseText(staged), 'Update 0.1.9 is ready');
    assert.equal(releaseText(ahead), 'Installed version 0.1.9 · latest published version 0.1.8');
  } finally {
    setLanguage('zh', false);
  }
});

test('0.1.3 compares its own manifest with the release even when Electron reports 0.1.2', async t => {
  const {handlers} = load(t, {version:'0.1.3', electronVersion:'0.1.2', windows:'setup', fetchImpl:async () => release('v0.1.3')});
  for (const refresh of [false, true]) {
    const answer = await handlers.get('update-check')({}, refresh);
    assert.equal(answer.current, '0.1.3');
    assert.equal(answer.latest, '0.1.3');
    assert.equal(answer.newer, false);
    assert.ok(!answer.canInstall);
  }
});

for (const kind of ['setup', 'portable']) {
  test('Windows ' + kind + ' selects, verifies, and opens the matching release asset', async t => {
    const bytes = Buffer.from('verified fixture bytes');
    const sha = require('node:crypto').createHash('sha256').update(bytes).digest('hex');
    const repository = 'acme/NeuralFrame', tag = 'v0.1.4';
    const prefix = 'https://github.com/' + repository + '/releases/download/' + tag + '/';
    const assets = ['Setup', 'Portable'].map(label => {
      const name = 'NeuralFrame-0.1.4-' + label + '-x64.exe';
      return {name, browser_download_url:prefix + name, size:bytes.length, digest:'sha256:' + sha};
    });
    const wanted = assets[kind === 'portable' ? 1 : 0];
    let body = Buffer.alloc(bytes.length);
    const {root, handlers, calls} = load(t, {version:'0.1.3', channel:'independent', releaseRepository:repository, windows:kind,
      fetchImpl:async url => {
        if (url.includes('api.github.com')) return Response.json({tag_name:tag, assets});
        assert.equal(url, wanted.browser_download_url);
        return new Response(body);
      }});
    const check = handlers.get('update-check'), apply = handlers.get('update-apply');
    const progress = [];
    const download = () => handlers.get('update-download')({sender:{isDestroyed:() => false, send:(_event, value) => progress.push(value)}});
    const file = path.join(root, 'NeuralFrame', wanted.name);
    assert.equal((await check()).assetName, wanted.name);
    assert.equal((await apply()).ok, false);
    assert.equal((await download()).ok, false);
    assert.ok(!fs.existsSync(file));
    body = bytes;
    assert.equal((await download()).staged, true);
    assert.equal(progress.at(-1).phase, 'verified');
    fs.writeFileSync(file, Buffer.alloc(bytes.length));
    assert.equal((await apply()).ok, false);
    assert.equal((await check()).staged, false);
    assert.equal((await download()).ok, true);
    assert.equal((await check({}, true)).staged, true);
    assert.equal((await apply()).ok, true);
    assert.equal(calls[kind === 'portable' ? 'revealed' : 'installer'], file);
    assert.equal(calls[kind === 'portable' ? 'installer' : 'revealed'], undefined);
  });
}

test('Windows checksum fallback binds the exact release file and refuses foreign assets', async () => {
  const channel = require('../src/core/windows-update');
  const name = 'NeuralFrame-0.1.4-Setup-x64.exe', tag = 'v0.1.4', repository = 'acme/app';
  const prefix = 'https://github.com/acme/app/releases/download/v0.1.4/';
  const sum = 'a'.repeat(64), manifest = sum + '  ' + name + '\n';
  const assets = [name, 'SHA256SUMS.txt'].map(n => ({name:n, browser_download_url:prefix+n, size:n === name ? 10 : Buffer.byteLength(manifest)}));
  const options = {repository, platform:'windows-setup', fetchImpl:async () => new Response(manifest)};
  assert.equal((await channel.resolve({tag_name:tag, assets}, options)).sha256, sum);
  assets[0].browser_download_url = 'https://example.com/' + name;
  await assert.rejects(channel.resolve({tag_name:tag, assets}, options), /缺少匹配/);
});

function publicRelease(t,{kind='setup',location,status=403,quota='0',failure,auto=false}={}) {
  const base='https://github.com/acme/app/releases/';
  const bytes=Buffer.from('official release fixture');
  const linux=kind==='linux';
  const name=linux?'NeuralFrame-4.0.0-arm64.AppImage':'NeuralFrame-4.0.0-'+(kind==='portable'?'Portable':'Setup')+'-x64.exe';
  const metadata=linux?'latest-linux-arm64.yml':'SHA256SUMS.txt';
  const digest=require('node:crypto').createHash(linux?'sha512':'sha256').update(bytes).digest(linux?'base64':'hex');
  const sums=linux?'files:\n  - url: '+name+'\n    sha512: '+digest+'\n    size: '+bytes.length:
    digest+'  '+(failure==='wrong-name'?'other.exe':name)+'\n';
  const log={api:0,redirects:[],aborts:0,assets:[],downloads:0};
  const context=load(t,{version:'3.0.0',channel:'independent',releaseRepository:'acme/app',
    windows:linux?undefined:kind,appImage:linux,preferences:{backgroundUpdates:auto},
    request:options=>{
      log.redirects.push(options);
      const req=new EventEmitter();
      req.abort=()=>{log.aborts++;};
      req.end=()=>queueMicrotask(()=>{
        req.emit('close'); // Electron closes its writable side before receiving the redirect.
        if (failure==='html') req.emit('response',{statusCode:200});
        else if (failure==='offline') req.emit('error',Error('offline'));
        else req.emit('redirect',302,'HEAD',location || base+'tag/v4.0.0');
      });
      return req;
    },
    fetchImpl:async(url,opts)=>{
      if (url==='https://api.github.com/repos/acme/app/releases/latest') {
        log.api++;
        return new Response('',{status,headers:{'x-ratelimit-remaining':quota,
          'x-ratelimit-reset':String(Math.ceil(Date.now()/1000)+600)}});
      }
      const prefix=base+'download/v4.0.0/';
      const file=url.slice(prefix.length);
      log.assets.push([url,opts.method || 'GET']);
      if (!url.startsWith(prefix) || ![name,metadata].includes(file)) throw Error('unexpected URL');
      if (opts.method==='HEAD') {
        if (failure==='missing-size') return new Response(null);
        const size=file===name ? (failure==='oversized'?1024**3:bytes.length) : sums.length;
        return new Response(null,{headers:{'content-length':String(size)}});
      }
      if (file===metadata) return new Response(sums);
      log.downloads++;
      return new Response(bytes);
    }});
  if (linux) fs.writeFileSync(path.join(context.root,'current.AppImage'),'running');
  return {...context,log,name};
}

for (const kind of ['setup','portable','linux']) test(kind+' uses the official release link only during confirmed API exhaustion',async t=>{
  const {handlers,log,calls,name}=publicRelease(t,{kind,status:kind==='portable'?429:403,auto:true});
  const check=handlers.get('update-check');
  const first=await check();
  assert.equal(first.latest,'4.0.0');
  assert.equal(first.assetName,name);
  assert(first.canInstall && first.backgroundTransfer);
  assert((await handlers.get('update-download')({})).staged);
  assert((await check({},true)).staged);
  assert.equal(log.api,1);
  assert.equal(log.aborts,2);
  assert(log.redirects.every(r=>r.method==='HEAD' && r.url==='https://github.com/acme/app/releases/latest' &&
    r.redirect==='manual' && r.credentials==='omit'));
  assert.equal(log.downloads,1);
  assert(!calls.installer && !calls.revealed && !calls.relaunch);
});

test('the public release check ignores unrelated denials, non-stable tags, foreign redirects and unverified files',async t=>{
  const denied=publicRelease(t,{quota:'58'});
  assert.equal((await denied.handlers.get('update-check')()).latest,null);
  assert.equal(denied.log.redirects.length,0);
  for (const location of ['https://github.com/other/app/releases/tag/v4.0.0',
    'https://github.com/acme/app/releases/tag/v4.0.0-rc','https://github.com/acme/app/releases/tag/v4.0.0?x=1']) {
    const {handlers,log}=publicRelease(t,{location,auto:true});
    assert.equal((await handlers.get('update-check')()).latest,null);
    assert.equal(log.assets.length,0);
  }
  const current=publicRelease(t,{location:'https://github.com/acme/app/releases/tag/v3.0.0'});
  assert.equal((await current.handlers.get('update-check')()).latest,'3.0.0');
  assert.equal(current.log.assets.length,0);
  for (const failure of ['html','offline','wrong-name','missing-size','oversized']) {
    const {handlers,log}=publicRelease(t,{failure,auto:true});
    const answer=await handlers.get('update-check')();
    assert(!answer.canInstall && !answer.downloading,failure);
    assert.equal(log.downloads,0);
    assert.equal(log.aborts,1);
  }
});

function autoFixture(t,kind='setup',onFetch,preferences) {
  const bytes=Buffer.from('independent release bytes');
  const sha=require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  const name='NeuralFrame-4.0.0-'+(kind==='portable'?'Portable':'Setup')+'-x64.exe';
  const asset={name,size:bytes.length,browser_download_url:'https://github.com/acme/app/releases/download/v4.0.0/'+name,digest:'sha256:'+sha};
  const requests=[],release={tag_name:'v4.0.0',assets:[asset]};
  const context=load(t,{preferences,windows:kind,channel:'independent',releaseRepository:'acme/app',fetchImpl:async (url,opts)=>{
    if (url.includes('api.github.com')) return Response.json(release);
    assert.equal(url,asset.browser_download_url);
    requests.push(url);
    return onFetch ? onFetch(bytes,opts) : new Response(bytes);
  }});
  return {...context,bytes,requests,release,
    publicFile:path.join(context.root,'NeuralFrame',name),
    cache:path.join(context.root,'software-updates','prefetch-'+sha+'.verified')};
}
for (const kind of ['setup','portable']) test('optional '+kind+' download stays private until apply, shares work and survives a refresh',async t=>{
  const {root,handlers,calls,cache,publicFile,bytes,requests}=autoFixture(t,kind);
  const check=handlers.get('update-check'),set=handlers.get('update-background'),download=handlers.get('update-download');
  const before=await check();
  assert(!before.backgroundUpdates && !before.staged && !before.downloading);
  assert.equal(requests.length,0);
  assert.throws(()=>set({},'yes'),/偏好/);
  const enabled=await set({},true);
  assert(enabled.backgroundTransfer && enabled.downloading);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'library.json'))).backgroundUpdates,true);
  assert(!(await handlers.get('update-apply')()).ok);
  const [first,second]=await Promise.all([download({}),download({})]);
  assert(first.staged && second.staged && second.prefetched && !first.downloading);
  assert.deepEqual(fs.readFileSync(cache),bytes);
  assert(!calls.installer && !calls.revealed && !fs.existsSync(publicFile));
  assert((await check({},true)).prefetched);
  assert.equal(requests.length,1);
  fs.mkdirSync(path.dirname(publicFile),{recursive:true});
  fs.writeFileSync(publicFile,'personal file');
  assert.equal((await handlers.get('update-apply')()).ok,false);
  assert.equal(fs.readFileSync(publicFile,'utf8'),'personal file');
  fs.unlinkSync(publicFile);
  assert((await handlers.get('update-apply')()).ok);
  assert.equal(calls[kind==='portable'?'revealed':'installer'],publicFile);
  assert(!fs.existsSync(cache));
  assert.deepEqual(fs.readFileSync(publicFile),bytes);
  assert(!(await check()).prefetched);
});
test('launch auto-fetches once with a persisted opt-in and refuses a changed cache on apply',async t=>{
  const {handlers,calls,cache,bytes,publicFile,requests}=autoFixture(t,'setup',undefined,{backgroundUpdates:true});
  const check=handlers.get('update-check');
  const [first,second]=await Promise.all([check(),check()]);
  assert(first.backgroundUpdates && first.downloading && second.backgroundTransfer);
  assert((await handlers.get('update-download')({})).ok);
  assert.equal(requests.length,1);
  fs.writeFileSync(cache,Buffer.alloc(bytes.length));
  assert(!(await handlers.get('update-apply')()).ok);
  assert(!(await check()).staged);
  assert(!fs.existsSync(publicFile) && !calls.installer);
  assert((await check({},true)).downloading);
  assert((await handlers.get('update-download')({})).ok);
  assert.equal(requests.length,2);
});
test('opt out stops only the automatic download, cleans its partial and leaves a manual retry available',async t=>{
  const {handlers,cache,publicFile,requests}=autoFixture(t);
  const set=handlers.get('update-background'),check=handlers.get('update-check'),download=handlers.get('update-download');
  const event={sender:{isDestroyed:()=>false,send:(_name,progress)=>{if(progress.received)set({},false);}}};
  await check();
  set(event,true);
  const first=await download(event);
  assert(!first.ok && !first.staged && !first.backgroundUpdates);
  assert(!fs.existsSync(cache) && !fs.existsSync(publicFile));
  assert.deepEqual(fs.readdirSync(path.dirname(cache)),[]);
  assert(!(await check({},true)).downloading);
  assert((await download(event)).staged);
  assert(fs.existsSync(publicFile));
  assert.equal(requests.length,2);
});
test('failed automatic verification stays a retryable status, without auto-opening or repeated fetches',async t=>{
  const {handlers,calls,bytes,cache,requests}=autoFixture(t,'setup',data=>new Response(Buffer.alloc(data.length)));
  const check=handlers.get('update-check');
  await handlers.get('update-background')({},true);
  assert((await check()).downloading);
  const result=await handlers.get('update-download')({});
  assert(!result.ok && !result.staged);
  assert.match((await check()).downloadMessage,/SHA-256/);
  assert.equal(requests.length,1);
  assert(!fs.existsSync(cache) && !calls.installer && bytes.length>0);
  assert(!(await handlers.get('update-background')({},false)).downloadMessage);
});
test('an auto-enabled channel ignores prereleases and drafts and does not retry until refreshed',async t=>{
  const {handlers,release,requests}=autoFixture(t);
  await handlers.get('update-background')({},true);
  release.prerelease=true;
  assert(!(await handlers.get('update-check')()).newer);
  release.prerelease=false;release.draft=true;
  assert(!(await handlers.get('update-check')({},true)).newer);
  release.draft=false;release.tag_name='v4.0.0-beta.1';
  assert(!(await handlers.get('update-check')({},true)).newer);
  assert.equal(requests.length,0);
});
test('background low-space preflight fails before the asset request and accounts for both ranges and output',async t=>{
  const {handlers,root,requests}=autoFixture(t);
  await handlers.get('update-background')({},true);
  const space=t.mock.method(fs.promises,'statfs',async()=>({bavail:100,bsize:4096}));
  assert((await handlers.get('update-check')()).downloading);
  const result=await handlers.get('update-download')({});
  assert(!result.ok);
  assert.match(result.downloadMessage,/空间不足/);
  assert.equal(requests.length,0);
  space.mock.mockImplementation(async()=>({bavail:270,bsize:1024*1024}));
  const {checkSpace}=require('../src/core/update-storage');
  const row=[root,8*1024*1024];
  await checkSpace([row]);
  await assert.rejects(checkSpace([row,row]),/空间不足/);
});
test('old private updates are swept selectively, retaining the active file, user data, links, recent files and rollback',async t=>{
  const {root}=autoFixture(t);
  const {sweep}=require('../src/core/update-storage');
  const dir=path.join(root,'software-updates');
  fs.mkdirSync(dir);
  const name=c=>'prefetch-'+c.repeat(64)+'.verified';
  const touch=(base,n,stale=true)=>{
    const file=path.join(base,n);
    fs.writeFileSync(file,'fixture');
    if (stale) fs.utimesSync(file,new Date(0),new Date(0));
    return file;
  };
  const stale=touch(dir,name('a')),keep=touch(dir,name('b')),fresh=touch(dir,name('c'),false);
  const user=touch(dir,'memo.txt'),external=touch(root,'NeuralFrame-0.1.1-Setup-x64.exe');
  fs.linkSync(external,path.join(dir,name('d')));
  const oldPart=touch(dir,'.neuralframe-12345678-1234-1234-1234-1234567890ab.part');
  await sweep(dir,{keep:'b'.repeat(64)});
  assert(!fs.existsSync(stale) && !fs.existsSync(oldPart));
  for(const file of [keep,fresh,user,external,path.join(dir,name('d'))]) assert(fs.existsSync(file));
  const linux=path.join(root,'.neuralframe-update');
  fs.mkdirSync(linux);
  const backed=touch(linux,'current.AppImage.previous'),old=touch(linux,'NeuralFrame-0.1.1.AppImage.verified');
  const active=touch(linux,'NeuralFrame-0.1.2.AppImage.verified');
  const custom=touch(linux,'NeuralFrame-personal.AppImage.verified');
  await sweep(linux,{linux:true,keep:'NeuralFrame-0.1.2.AppImage'});
  assert(!fs.existsSync(old) && fs.existsSync(active) && fs.existsSync(backed) && fs.existsSync(custom));
  const linked=path.join(root,'linked');
  fs.symlinkSync(dir,linked,process.platform==='win32'?'junction':'dir');
  await sweep(linked);
  assert(fs.existsSync(keep));
});
