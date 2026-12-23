'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { writePe, writeNr } = require('./fixtures/pe');
const wuwa = require('../src/core/wuthering-waves');
const mfg = require('../src/core/mfg-manager');
const apply = require('../src/core/apply');
const { ComponentReview } = require('../src/core/component-review');
const preview = require('../src/core/preview-fs');
const { requiredPacks } = require('../src/core/runtime-payload');
const digest = (file, alg) => crypto.createHash(alg).update(fs.readFileSync(file)).digest('hex');

function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-kuro-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const dir = path.join(temp, 'Game'),
    root = path.join(dir, 'Wuthering Waves Game'),
    payloadDir = path.join(temp, 'packs');
  const exe = writePe(path.join(root, 'Client/Binaries/Win64/Client-Win64-Shipping.exe'), {
    text: 'D3D12CreateDevice',
    size: 131072
  });
  fs.writeFileSync(path.join(root, 'Wuthering Waves.exe'), 'launcher');
  const bin = path.dirname(exe),
    src = writePe(path.join(payloadDir, 'MFGUnlocker.dll'));
  const sr = writePe(path.join(root, 'Engine/DLSS/nvngx_dlss.dll'), { version: [310, 5, 0, 0] });
  const fg = writePe(path.join(root, 'Engine/StreamlineCore/nvngx_dlssg.dll'), { version: [310, 6, 0, 0] });
  const resources = [exe, sr, fg].map((f) => ({
    dest: path.relative(root, f),
    size: fs.statSync(f).size,
    md5: digest(f, 'md5')
  }));
  fs.writeFileSync(path.join(root, 'LocalGameResources.json'), JSON.stringify({ resource: resources }));
  const original = mfg.MFG_UNLOCKERS;
  mfg.MFG_UNLOCKERS = {
    ...original,
    asiPlugin: { ...original.asiPlugin, relPath: 'MFGUnlocker.dll', sha256: digest(src, 'sha256') }
  };
  t.after(() => {
    mfg.MFG_UNLOCKERS = original;
  });
  t.mock.method(require('../src/core/engine-packages'), 'resolve', async options => ({
    filePath: path.join(options.payloadDir, mfg.MFG_UNLOCKERS.asiPlugin.relPath),
    sha256: mfg.MFG_UNLOCKERS.asiPlugin.sha256, version: mfg.MFG_UNLOCKERS.asiPlugin.version,
    size: fs.statSync(src).size, packageId: options.packageId || null,
    recommended: true, capabilities: { neuralStrengths: true, diagnosticLogging: false }
  }));
  const review = new ComponentReview(path.join(temp, 'profile')),
    scan = { chosen: { path: exe, bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12' } };
  const configure = (patch) =>
    wuwa.configure(dir, root, scan, { payloadDir, hardwareProfile: 'rtx40_laptop', ...patch }, () => {});
  return { dir, root, bin, src, sr, fg, srcHash: digest(src, 'sha256'), review, configure, resources };
}

test('runtime comparison respects launcher-owned copies and handles a missing resource list', async t => {
  const f = fixture(t);
  const extra = writePe(path.join(f.bin,'host64','nvngx_dlss.dll'),{bitness:64});
  const copies = async () => (await f.review.inventory(f.dir)).rows.filter(row => row.name==='nvngx_dlss.dll');
  const rows = await copies();
  assert.equal(rows.find(row => row.rel===path.relative(f.dir,extra))?.selectionTarget,true);
  assert.equal(rows.find(row => row.rel.includes('Engine'))?.selectionTarget,false);
  fs.unlinkSync(path.join(f.root,'LocalGameResources.json'));
  assert.ok((await copies()).every(row=>!row.selectionTarget));
});
test('an explicit model preference can be saved with standalone NR off before and after installing the loader', async t => {
  const f = fixture(t);
  const status = () => require('../src/core/neural-models').inspectGameNeuralStatus(f.dir, {scanResult:{
    chosen:{path:path.join(f.bin,'Client-Win64-Shipping.exe'),bitness:64}, dlssFiles:[],streamlineFiles:[]
  }});
  await f.configure({neuralMode:'off',neuralModelId:'310.8.0-RTX40'});
  assert.equal((await status()).rememberedModelId,'310.8.0-RTX40');
  assert.equal(fs.existsSync(path.join(f.bin,'version.dll')),false);
  await f.configure({mfgMode:'x2'});
  const control=path.join(f.bin,'RTXMFG-Universal.json');
  const external=JSON.parse(fs.readFileSync(control,'utf8'));
  external.playerSetting=true;
  const text=JSON.stringify(external,null,2)+'\n';
  fs.writeFileSync(control,text);
  await f.configure({neuralMode:'off',neuralModelId:'310.8.SF-v2',rememberNeuralModelOnly:true});
  assert.equal((await status()).rememberedModelId,'310.8.SF-v2');
  assert.equal(fs.existsSync(path.join(f.bin,'nvngx_dlssnr.dll')),false);
  assert.equal(fs.readFileSync(control,'utf8'),text);
  // An externally re-enabled loader must process Off even with a stale preference-only request.
  fs.writeFileSync(control,JSON.stringify({...external,dlss5:true}));
  await f.configure({neuralMode:'off',neuralModelId:'310.8.SF-v2',rememberNeuralModelOnly:true});
  assert.equal(JSON.parse(fs.readFileSync(control,'utf8')).dlss5,false);
  await f.configure({mfgMode:'off'});
  assert.equal((await status()).rememberedModelId,'310.8.SF-v2');
});
test('Radeon cannot enable NVIDIA modes through the standalone adapter and turning them off preserves external XeMFG', async t => {
  const f = fixture(t), config = {gpuName:'AMD Radeon RX 7800 XT', nvidiaPresent:false};
  const proxy = path.join(f.bin,'version.dll'), control = path.join(f.bin,'RTXMFG-Universal.json');
  for (const mfgMode of ['x2','dynamic','follow']) {
    await assert.rejects(() => f.configure({...config,mfgMode}), /NVIDIA/);
    assert.equal(fs.existsSync(proxy),false);
    assert.equal(fs.existsSync(control),false);
  }
  fs.copyFileSync(f.src,proxy);
  const external = {version:13, mode:'fixed', multiplier:3, followGame:false, xemfgStandalone:1, xemfgFrames:5, xemfgDynamic:1};
  const source = JSON.stringify(external);
  fs.writeFileSync(control,source);
  const scanResult = {chosen:{path:path.join(f.bin,'Client-Win64-Shipping.exe'), apiLabel:'DirectX 12', bitness:64}, dlssFiles:[], streamlineFiles:[]};
  const state = await mfg.inspectGameMfgStatus(f.dir,{...config,scanResult});
  assert.equal(state.status,'incompatible');
  assert.match(state.statusBadge,/外部 XeMFG 已配置/);
  assert.match(state.effectiveMultiplier,/XeMFG/);
  await assert.rejects(() => f.configure({...config,mfgMode:'x4'}), /NVIDIA/);
  assert.equal(fs.readFileSync(control,'utf8'),source);
  await f.configure({...config,mfgMode:'off'});
  const after = JSON.parse(fs.readFileSync(control,'utf8'));
  for (const key of ['xemfgStandalone','xemfgFrames','xemfgDynamic']) assert.equal(after[key],external[key]);
  assert.deepEqual(fs.readFileSync(proxy),fs.readFileSync(f.src));
});

test('game status reports the native stack from launcher-listed files and ignores adjacent mod copies', async (t) => {
  const f = fixture(t);
  const index = path.join(f.root, 'LocalGameResources.json');
  const sl = writePe(path.join(f.root, 'Engine/StreamlineCore/sl.common.dll'), { version: [2, 13, 1, 0] });
  const rel = path.relative(f.root, sl);
  fs.writeFileSync(index, JSON.stringify({ resource: [...f.resources, {
    dest: rel, size: fs.statSync(sl).size, md5: digest(sl, 'md5')
  }] }));
  for (const name of ['sl.interposer.dll', 'nvngx_dlss.dll', 'nvngx_dlssg.dll']) {
    writePe(path.join(f.bin, name), { version: [9, 9, 9, 9] });
  }
  const status = await require('../src/core/combined-manager').inspectCombinedStatus(f.dir, {
    detectedHardware: { gpu: { name: 'NVIDIA GeForce RTX 4070 Laptop GPU', driver: '617.42' } },
    userDataDir: path.join(f.dir, '..', 'profile'),
    payloadDir: path.join(f.dir, '..', 'packs')
  });
  assert.equal(status.launcherProtected, true);
  assert.deepEqual(status.nativeRuntimeStack, {
    indexAvailable: true,
    sr: { rel: path.relative(f.root, f.sr), version: '310.5.0.0' },
    fg: { rel: path.relative(f.root, f.fg), version: '310.6.0.0' },
    streamline: { rel, version: '2.13.1.0' }
  });
  fs.unlinkSync(f.sr);
  writePe(f.fg);
  fs.writeFileSync(index, JSON.stringify({ resource: f.resources }));
  const changed = await wuwa.inspectNativeStack(f.root);
  assert.equal(changed.sr, undefined);
  assert.equal(changed.fg.version, null);
  assert.equal(changed.streamline, undefined);
  fs.unlinkSync(index);
  assert.deepEqual(await wuwa.inspectNativeStack(f.root), { indexAvailable: false, indexMissing: true });
});

test('Wuthering Waves checks the actual nested client directory before replacing any proxies', async t => {
  const f = fixture(t);
  const request = {kind:'enhanced', config:{mfgMode:'x3'}};
  const run = token => f.review.run(f.dir, request, () => f.configure(request.config), token);
  await require('./fixtures/denied-target').assertDeniedTarget(t, f.dir, f.bin, run);
});

test('stock SR and FG survive a confirmed proxy install, reconfiguration and restore', async (t) => {
  const f = fixture(t),
    request = { kind: 'enhanced', config: { mfgMode: 'x3' } };
  assert.equal(wuwa.gameRoot(f.dir), f.root);
  assert.equal(wuwa.gameRoot(f.root), f.root);
  const work = () => f.configure(request.config);
  const { preview: plan } = await f.review.run(f.dir, request, work);
  assert.deepEqual(
    plan.rows
      .filter((r) => r.action !== 'keep')
      .map((r) => path.basename(r.rel))
      .sort(),
    ['RTXMFG-Universal.json', 'version.dll']
  );
  assert.equal(fs.existsSync(path.join(f.bin, 'version.dll')), false);
  await f.review.run(f.dir, request, work, plan.token);
  assert.equal(wuwa.inspectProxy(f.bin).mfg.mode, 'x3');
  await f.configure({ mfgMode: 'off' });
  assert.equal(wuwa.inspectProxy(f.bin), null);
  await apply.restore(f.dir);
  assert.equal(fs.existsSync(path.join(f.bin, 'version.dll')), false);
  for (const r of f.resources) assert.equal(digest(path.join(f.root, r.dest), 'md5'), r.md5);
});

for (const split of [false,true]) test(`disabling the last Wuthering Waves feature releases only owned DLLs (separate changes: ${split})`, async t => {
  const f = fixture(t);
  const model = path.join(f.bin,'nvngx_dlssnr.dll'), proxy = path.join(f.bin,'version.dll');
  const source = writeNr(path.join(path.dirname(f.src),'streamline/nvngx_dlssnr.dll'));
  const original = split ? null : writeNr(model,'310.9.0.0',120);
  const originalHash = original && digest(original,'sha256');
  if (split) fs.unlinkSync(path.join(f.root,'LocalGameResources.json'));
  const config = {neuralMode:'latest_compatible',neuralModelId:'custom-'+digest(source,'sha256').slice(0,12),
    mfgMode:'x4',gpuName:'NVIDIA GeForce RTX 4070 Laptop GPU'};
  await f.configure(config);
  if (split) {
    await f.configure({neuralMode:'off'});
    assert.equal(wuwa.inspectProxy(f.bin).mfg.mode,'x4');
  }
  const off = split ? {mfgMode:'off'} : {neuralMode:'off',mfgMode:'off'};
  const request = {kind:'enhanced',config:off}, work = () => f.configure({...off,requirePayload:()=>{throw Error('unexpected download');}});
  const {preview} = await f.review.run(f.dir,request,work);
  assert.equal(preview.rows.find(r=>path.basename(r.rel)==='version.dll').action,'remove');
  assert.equal(preview.rows.find(r=>path.basename(r.rel)==='nvngx_dlssnr.dll').action,split?'remove':'replace');
  assert.equal(digest(proxy,'sha256'),f.srcHash);
  assert.equal(digest(model,'sha256'),digest(source,'sha256'));
  assert.equal((await f.review.run(f.dir,request,work,preview.token)).ok,true);
  assert.equal(fs.existsSync(proxy),false);
  if (split) assert.equal(fs.existsSync(model),false);
  else assert.equal(digest(model,'sha256'),originalHash);
  await f.configure(off);
  const manifest = require('../src/core/backend-manager').readManifest(f.dir);
  assert.ok(!manifest.mfgLoader && !manifest.wuwaModelHash);
  assert.ok([...manifest.added,...manifest.replaced.map(r=>r.rel)].every(rel=>!['version.dll','nvngx_dlssnr.dll'].includes(path.basename(rel))));
  await f.configure(config);
  assert.equal(wuwa.inspectProxy(f.bin).mfg.mode,'x4');
  await apply.restore(f.dir);
  assert.equal(fs.existsSync(proxy),false);
  if (originalHash) assert.equal(digest(model,'sha256'),originalHash);
  for (const r of f.resources) assert.equal(digest(path.join(f.root,r.dest),'md5'),r.md5);
});

function writeBackupFile(dir, backupPrefix, sourceFile, rel) {
  const backup = path.join(dir, '_DLSS5_Backup', backupPrefix, rel);
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  fs.copyFileSync(sourceFile, backup);
  return digest(backup, 'sha256');
}

function linkLegacyModel(f, { modelHash = f.modelHash, receiptHash = digest(f.owner, 'sha256'), withControl = true } = {}) {
  const backupPrefix = 'originals/' + crypto.randomUUID();
  const exe = path.join(f.bin, 'Client-Win64-Shipping.exe');
  const modelRel = path.relative(f.dir, f.model);
  const ownerRel = path.relative(f.dir, f.owner);
  const replaced = [
    { rel: modelRel, kind: 'runtime', originalSha256: writeBackupFile(f.dir, backupPrefix, f.model, modelRel) },
    { rel: ownerRel, kind: 'config', originalSha256: writeBackupFile(f.dir, backupPrefix, f.owner, ownerRel) }
  ];
  let rtxControlHash;
  if (withControl && fs.existsSync(f.control)) {
    const controlRel = path.relative(f.dir, f.control);
    replaced.push({ rel: controlRel, kind: 'config', originalSha256: writeBackupFile(f.dir, backupPrefix, f.control, controlRel) });
    rtxControlHash = digest(f.control, 'sha256');
  }
  const manifest = {
    version: 1,
    backupPrefix,
    date: new Date().toISOString(),
    route: 'wuwa-proxy',
    game: { dir: f.dir, exe: path.relative(f.dir, exe), api: 'dxgi' },
    added: [],
    replaced,
    addedDirs: [],
    reshade: { installedByUs: false, file: null, filesAdded: [] },
    rtxModelSwap: { modelBefore: modelHash, receiptBefore: receiptHash, modelAfter: modelHash, receiptAfter: receiptHash },
    ...(rtxControlHash ? { rtxControlHash } : {})
  };
  const manifestPath = path.join(f.dir, '_DLSS5_Backup/manifest.json');
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return manifest;
}

function linkLegacyProxy(f, { proxy, receipt, control = path.join(f.bin, 'RTXMFG-Universal.json'), proxyHash = digest(proxy, 'sha256') } = {}) {
  const backupPrefix = 'originals/' + crypto.randomUUID();
  const exe = path.join(f.bin, 'Client-Win64-Shipping.exe');
  const receiptHash = digest(receipt, 'sha256');
  const proxyRel = path.relative(f.dir, proxy);
  const receiptRel = path.relative(f.dir, receipt);
  const replaced = [
    { rel: proxyRel, kind: 'proxy', originalSha256: writeBackupFile(f.dir, backupPrefix, proxy, proxyRel) },
    { rel: receiptRel, kind: 'config', originalSha256: writeBackupFile(f.dir, backupPrefix, receipt, receiptRel) }
  ];
  let rtxControlHash;
  if (control && fs.existsSync(control)) {
    const controlRel = path.relative(f.dir, control);
    replaced.push({ rel: controlRel, kind: 'config', originalSha256: writeBackupFile(f.dir, backupPrefix, control, controlRel) });
    rtxControlHash = digest(control, 'sha256');
  }
  const manifest = {
    version: 1,
    backupPrefix,
    date: new Date().toISOString(),
    route: 'wuwa-proxy',
    game: { dir: f.dir, exe: path.relative(f.dir, exe), api: 'dxgi' },
    added: [],
    replaced,
    addedDirs: [],
    reshade: { installedByUs: false, file: null, filesAdded: [] },
    mfgLoader: { version: mfg.MFG_UNLOCKERS.asiPlugin.version, packageId: null, sha256: proxyHash },
    rtxProxySwap: { proxyBefore: proxyHash, receiptBefore: receiptHash, proxyAfter: proxyHash, receiptAfter: receiptHash },
    ...(rtxControlHash ? { rtxControlHash } : {})
  };
  const manifestPath = path.join(f.dir, '_DLSS5_Backup/manifest.json');
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return manifest;
}

function snapshotTree(rootDir) {
  const entries = new Map();
  const walk = (dir) => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, item.name);
      const rel = path.relative(rootDir, full);
      if (item.isDirectory()) {
        entries.set(rel + '/', 'dir');
        walk(full);
      } else {
        entries.set(rel, digest(full, 'sha256'));
      }
    }
  };
  walk(rootDir);
  return Object.fromEntries(entries);
}

test('dual Off returns an RTXManager model and its receipt together, keeping the external loader and XeMFG',async t=>{
  const f=externalNr(t,{link:false}), proxy=path.join(f.bin,'version.dll');
  fs.writeFileSync(f.control,JSON.stringify({...JSON.parse(f.originalControl),xemfgStandalone:1,xemfgFrames:5}));
  linkLegacyModel(f);
  await f.configure(f.config);
  const config={neuralMode:'off',mfgMode:'off'}, request={kind:'enhanced',config}, work=()=>f.configure(config);
  const {preview}=await f.review.run(f.dir,request,work);
  assert.equal(preview.rows.find(r=>path.basename(r.rel)==='ownership.json').action,'replace');
  await f.review.run(f.dir,request,work,preview.token);
  assert.equal(digest(proxy,'sha256'),f.srcHash);
  assert.equal(digest(f.model,'sha256'),f.modelHash);
  assert.equal(fs.readFileSync(f.owner,'utf8'),f.originalReceipt);
  const settings=JSON.parse(fs.readFileSync(f.control));
  assert.equal(settings.dlss5,false);
  assert.equal(settings.xemfgStandalone,1);
  assert.equal(settings.xemfgFrames,5);
});

test('an older Off receipt can release its exact model, and a changed DLL invalidates cleanup before any deletion', async t => {
  const f = fixture(t), userDataDir = path.dirname(f.review.root);
  const model = path.join(f.bin, 'nvngx_dlssnr.dll'), proxy = path.join(f.bin, 'version.dll');
  const source = writeNr(path.join(path.dirname(f.src), 'streamline/nvngx_dlssnr.dll'));
  const config = {neuralMode:'latest_compatible', mfgMode:'x2', gpuName:'NVIDIA GeForce RTX 4070',
    neuralModelId:'custom-' + digest(source,'sha256').slice(0,12)};
  const install = () => f.configure(config), request = {kind:'enhanced',config};
  const first = await f.review.run(f.dir,request,install);
  await f.review.run(f.dir,request,install,first.preview.token);
  await f.configure({neuralMode:'off'});
  const previous = require('../src/core/backend-manager').readManifest(f.dir);
  delete previous.wuwaModelHash;
  await apply.saveActiveManifest(f.dir,previous);
  const off = {mfgMode:'off'}, stop = () => f.configure({...off,userDataDir});
  const req = {kind:'enhanced',config:off}, {preview} = await f.review.run(f.dir,req,stop);
  fs.writeFileSync(model,'new external model');
  await assert.rejects(f.review.run(f.dir,req,stop,preview.token));
  assert.equal(fs.readFileSync(model,'utf8'),'new external model');
  assert.equal(digest(proxy,'sha256'),f.srcHash);
  assert.equal(wuwa.inspectProxy(f.bin).mfg.mode,'x2');
  fs.copyFileSync(source,model);
  const fresh = await f.review.run(f.dir,req,stop);
  await f.review.run(f.dir,req,stop,fresh.preview.token);
  assert.equal(fs.existsSync(model) || fs.existsSync(proxy),false);
});

test('an enabled XeMFG consumer keeps the managed loader when DLSS-G and neural rendering are disabled', async t => {
  const f=fixture(t);
  await f.configure({mfgMode:'x4'});
  const control=path.join(f.bin,'RTXMFG-Universal.json'), settings=JSON.parse(fs.readFileSync(control));
  fs.writeFileSync(control,JSON.stringify({...settings,xemfgStandalone:1,xemfgFrames:6}));
  await f.configure({neuralMode:'off',mfgMode:'off'});
  assert.equal(digest(path.join(f.bin,'version.dll'),'sha256'),f.srcHash);
  assert.equal(wuwa.inspectProxy(f.bin).mfg.settings.xemfgFrames,6);
});

test('standalone FG accepts a legacy preset with a RenoDX HDR flag and uses the native input', async t => {
  const f=fixture(t), config={mfgMode:'x6',hdrCompatibility:true};
  const request={kind:'enhanced',config}, work=()=>f.configure(config);
  const {preview}=await f.review.run(f.dir,request,work);
  assert.equal((await f.review.run(f.dir,request,work,preview.token)).ok,true);
  const {mfg}=wuwa.inspectProxy(f.bin);
  assert.equal(mfg.mode,'x6');
  assert.ok(!Object.keys(mfg.settings).some(k=>/hdrCompatibility|qualityGuard/i.test(k)));
});

for (const missingIndex of [false, true]) test(`default debug IPC prepares and repairs the proxy cache before previewing Wuthering Waves (manifest missing: ${missingIndex})`, async (t) => {
  const f = fixture(t);
  if (missingIndex) fs.unlinkSync(path.join(f.root,'LocalGameResources.json'));
  const vm = require('node:vm'), { createRequire } = require('node:module');
  const { RuntimePayload } = require('../src/core/runtime-payload');
  const profile = path.join(f.dir, '..', 'debug-profile');
  const pack = { id: 'mfg-universal', name: 'MFG fixture', bundled: true,
    contentId: f.srcHash, files: [{ path: 'MFGUnlocker.dll', size: fs.statSync(f.src).size, sha256: f.srcHash }] };
  const licensePath = path.join(path.dirname(f.src), 'enhanced/mfg/licenses/MFG-Unlocker-LICENSE.txt');
  fs.mkdirSync(path.dirname(licensePath), {recursive:true}); fs.writeFileSync(licensePath, 'MIT fixture notice');
  const licensePack = { id:'mfg-license', name:'MFG MIT notice', bundled:true,
    contentId:digest(licensePath,'sha256'), files:[{path:'enhanced/mfg/licenses/MFG-Unlocker-LICENSE.txt',
      size:fs.statSync(licensePath).size,sha256:digest(licensePath,'sha256')}] };
  const cache = new RuntimePayload(profile, { manifest: { schema: 1, packs: [pack, licensePack] },
    bundledRoot: path.dirname(f.src), fetcher: () => { throw Error('offline test'); } });
  const main = path.resolve(__dirname, '../main.js'), realRequire = createRequire(main), handlers = new Map();
  const env = { ...process.env }; delete env.DLSS5_LIGHTWEIGHT;
  const debugProcess = Object.create(process, { env: { value: env }, resourcesPath: { value: path.join(f.dir, '..', 'resources') } });
  const stubs = {
    electron: { app: { isPackaged: false, setAppUserModelId() {}, whenReady: () => ({ then() {} }), on() {}, getPath: () => profile },
      ipcMain: { handle: (name, handler) => handlers.set(name, handler) } },
    './src/core/combined-manager': { applyCombinedConfiguration: (dir, config) => f.configure(config) },
    './src/core/install-guards': { assertGameClosed: async () => {}, gpuInfo: async () => [], driverNeuralFault: () => false }
  };
  const context = vm.createContext({ require: id => stubs[id] || realRequire(id), __dirname: path.dirname(main),
    process: debugProcess, AbortController, Buffer, console, testCache: cache });
  vm.runInContext(fs.readFileSync(main, 'utf8'), context, { filename: main });
  vm.runInContext('runtimeCache = testCache', context);
  assert.equal(vm.runInContext('resolvePayloadRoot()', context), cache.payloadDir);
  const event = { sender: { send() {}, isDestroyed: () => false } };
  const operation = token => handlers.get('enhanced-apply')(event, f.dir, { mfgMode: 'x3' }, token);
  const missing = await operation();
  assert.equal(missing.code, 'errRuntimeComponents', JSON.stringify(missing));
  assert.deepEqual([...missing.dependencies], ['runtime:mfg-universal','runtime:mfg-license']);
  assert.equal(fs.existsSync(path.join(f.bin, 'version.dll')), false);
  const ready = await handlers.get('component-prepare')(event, missing.dependencies);
  assert.equal(ready.ok, true, JSON.stringify(ready));
  const source = path.join(cache.payloadDir, 'MFGUnlocker.dll');
  fs.unlinkSync(source); // Don't mutate the immutable store's hard link.
  fs.writeFileSync(source, Buffer.alloc(pack.files[0].size, 7));
  const corrupt = await operation();
  assert.equal(corrupt.code, 'errRuntimeComponents');
  const repaired = await handlers.get('component-prepare')(event, corrupt.dependencies);
  assert.equal(repaired.ok, true, JSON.stringify(repaired));
  const plan = await operation();
  assert.ok(plan.preview, JSON.stringify(plan));
  assert.equal(fs.existsSync(path.join(f.bin, 'version.dll')), false);
  const installed = await operation(plan.preview.token);
  assert.equal(installed.ok, true, JSON.stringify(installed));
  assert.equal(digest(path.join(f.bin, 'version.dll'), 'sha256'), f.srcHash);
  for (const item of f.resources) assert.equal(digest(path.join(f.root, item.dest), 'md5'), item.md5);
});

test('RTXManager proxy and model are retained, its control fields survive and restore to the original bytes', async (t) => {
  const f = fixture(t),
    proxy = path.join(f.bin, 'version.dll'),
    control = path.join(f.bin, 'RTXMFG-Universal.json');
  fs.copyFileSync(f.src, proxy);
  const previous = JSON.stringify({
    version: 13,
    followGame: false,
    mode: 'fixed',
    multiplier: 4,
    dlss5: false,
    unknownField: 32
  });
  fs.writeFileSync(control, previous);
  const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
  fs.mkdirSync(path.dirname(receipt));
  fs.writeFileSync(
    receipt,
    JSON.stringify({
      backend: 'rtx40mfg',
      proxy: 'version.dll',
      hashes: { 'version.dll': f.srcHash, 'RTXMFG-Universal.json': 'initial' }
    })
  );
  linkLegacyProxy(f, { proxy, receipt, control });
  const req = [];
  await f.configure({ mfgMode: 'x3', requirePayload: async (o) => req.push(...requiredPacks(o)) });
  assert.deepEqual(req, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(control)), { ...JSON.parse(previous), multiplier: 3 });
  await apply.restore(f.dir);
  assert.equal(fs.readFileSync(control, 'utf8'), previous);
  assert.equal(digest(proxy, 'sha256'), f.srcHash);
  assert.equal(apply.recoverableManifest(f.dir), null);
  const model = path.join(f.bin, 'nvngx_dlssnr.dll');
  fs.writeFileSync(model, 'external model');
  fs.mkdirSync(path.join(f.bin, '.rtx-fg-nr'));
  fs.writeFileSync(path.join(f.bin, '.rtx-fg-nr/ownership.json'), '{}');
  const rel = path.relative(f.dir, model);
  assert.deepEqual(
    wuwa.restoreManifest(
      f.dir,
      {
        game: { exe: path.relative(f.dir, path.join(f.bin, 'Client-Win64-Shipping.exe')) },
        replaced: [],
        added: [rel]
      },
      true
    ).added,
    []
  );
});

function externalNr(t, { link = true } = {}) {
  const f = fixture(t);
  const model = writeNr(path.join(f.bin, 'nvngx_dlssnr.dll'), '310.9.0.0', 120);
  const compatible = writeNr(path.join(path.dirname(f.src), 'streamline/nvngx_dlssnr.dll'));
  const modelHash = digest(model, 'sha256'), nextHash = digest(compatible, 'sha256');
  const owner = path.join(f.bin, '.rtx-fg-nr/ownership.json');
  fs.mkdirSync(path.dirname(owner));
  const original = path.join(path.dirname(owner), 'original.dll');
  fs.writeFileSync(original, 'game model before RTXManager');
  const record = { schema: 1, game: path.join(f.bin, 'Client-Win64-Shipping.exe'), directory: f.bin,
    installed: modelHash, previous: null, original: digest(original, 'sha256') };
  const originalReceipt = JSON.stringify(record, null, 4);
  fs.writeFileSync(owner, originalReceipt);
  fs.copyFileSync(f.src, path.join(f.bin, 'version.dll'));
  const control = path.join(f.bin, 'RTXMFG-Universal.json');
  const originalControl = '{"followGame":false,"mode":"fixed","multiplier":4,"dlss5":false,"hud":true}';
  fs.writeFileSync(control, originalControl);
  const config = { neuralMode: 'latest_compatible', neuralModelId: 'custom-' + nextHash.slice(0, 12),
    mfgMode: 'x4', gpuName: 'NVIDIA GeForce RTX 4070 Laptop GPU' };
  const result = { ...f, compatible, model, modelHash, nextHash, original, owner, record, originalReceipt, control, originalControl, config };
  if (link) linkLegacyModel(result);
  return result;
}

test('channels without Kuro resources support reviewed adjacent-only NR and FG install, reapply and restore', async t => {
  const f = fixture(t);
  fs.unlinkSync(path.join(f.root, 'LocalGameResources.json'));
  const model = writeNr(path.join(path.dirname(f.src), 'streamline/nvngx_dlssnr.dll'));
  const modelHash = digest(model, 'sha256');
  const config = {neuralMode:'latest_compatible', neuralModelId:'custom-' + modelHash.slice(0,12),
    mfgMode:'x3', gpuName:'NVIDIA GeForce RTX 4070 Laptop GPU'};
  const request = {kind:'enhanced',config};
  const work = () => f.configure(config);
  const {preview:plan} = await f.review.run(f.dir,request,work);
  assert.deepEqual(plan.rows.filter(row => row.action !== 'keep').map(row => path.basename(row.rel)).sort(),
    ['RTXMFG-Universal.json','nvngx_dlssnr.dll','version.dll']);
  assert.equal(fs.existsSync(path.join(f.bin,'version.dll')),false);
  await f.review.run(f.dir,request,work,plan.token);
  assert.equal(require('../src/core/backend-manager').readManifest(f.dir).resourceProtection,'adjacent-only');
  const control = path.join(f.bin,'RTXMFG-Universal.json');
  const settings = JSON.parse(fs.readFileSync(control));
  settings.customHotkey = 115;
  settings.dlss5ResolutionScale = 65;
  settings.dlss5CharacterMask = true;
  fs.writeFileSync(control,JSON.stringify(settings));
  const next = {kind:'enhanced',config:{mfgMode:'x4'}};
  const nextWork = () => f.configure(next.config);
  const second = await f.review.run(f.dir,next,nextWork);
  await f.review.run(f.dir,next,nextWork,second.preview.token);
  assert.equal(JSON.parse(fs.readFileSync(control)).customHotkey,115);
  assert.equal(wuwa.inspectProxy(f.bin).mfg.mode,'x4');
  const status = await require('../src/core/combined-manager').inspectCombinedStatus(f.dir, {
    detectedHardware:{gpu:{name:'NVIDIA GeForce RTX 4070 Laptop GPU',driver:'617.42'}},
    userDataDir:path.join(f.dir,'..','profile'),payloadDir:path.dirname(f.src)});
  assert.equal(status.nativeRuntimeStack.indexMissing,true);
  assert.equal(status.standaloneProfile.target.dlss5ResolutionScale,65);
  assert.equal(status.standaloneProfile.target.dlss5CharacterMask,true);
  assert.equal(status.standaloneProfile.defaults.dlss5CharacterMask,false);
  assert.equal(Object.hasOwn(status.standaloneProfile.target,'customHotkey'),false);
  assert.match(status.diagnostics.coExecution.dlssCompat.summary,/仅管理主程序旁/);
  const restore = () => apply.restore(f.dir);
  const removal = await f.review.run(f.dir,{kind:'restore'},restore);
  await f.review.run(f.dir,{kind:'restore'},restore,removal.preview.token);
  for (const name of ['version.dll','RTXMFG-Universal.json','nvngx_dlssnr.dll'])
    assert.equal(fs.existsSync(path.join(f.bin,name)),false);
  for (const r of f.resources) assert.equal(digest(path.join(f.root,r.dest),'md5'),r.md5);
});

test('missing resource index never permits classic or component operations to replace original runtimes', async t => {
  const f = fixture(t);
  fs.unlinkSync(path.join(f.root,'LocalGameResources.json'));
  for (const kind of ['classic','enhanced','component-update','component-rollback','restore'])
    await assert.rejects(f.review.run(f.dir,{kind},async () => preview.fs.writeFileSync(f.sr,'replacement')),
      /禁止修改游戏原有文件/);
  for (const r of f.resources) assert.equal(digest(path.join(f.root,r.dest),'md5'),r.md5);
});

test('missing index preserves unowned model, configuration and licence files', async t => {
  const f = fixture(t);
  fs.unlinkSync(path.join(f.root,'LocalGameResources.json'));
  const model = writeNr(path.join(path.dirname(f.src),'streamline/nvngx_dlssnr.dll'));
  const modelId = 'custom-' + digest(model,'sha256').slice(0,12);
  const existing = path.join(f.bin,'nvngx_dlssnr.dll');
  fs.writeFileSync(existing,'existing channel file');
  await assert.rejects(f.configure({neuralMode:'latest_compatible',neuralModelId:modelId,
    gpuName:'NVIDIA GeForce RTX 4070 Laptop GPU'}),/无法确认现有神经模型/);
  assert.equal(fs.readFileSync(existing,'utf8'),'existing channel file');
  assert.equal(fs.existsSync(path.join(f.bin,'version.dll')),false);
  const control = path.join(f.bin,'RTXMFG-Universal.json');
  fs.writeFileSync(control,'{"custom":true}');
  await assert.rejects(f.configure({mfgMode:'x3'}),/来源未确认的 RTXMFG/);
  assert.equal(fs.readFileSync(control,'utf8'),'{"custom":true}');
  fs.unlinkSync(control);
  const licence = path.join(f.bin,'MFG-Unlocker-LICENSE.txt');
  fs.writeFileSync(licence,'pre-existing licence');
  const sourceLicence = path.join(path.dirname(f.src),'enhanced/mfg/licenses/MFG-Unlocker-LICENSE.txt');
  fs.mkdirSync(path.dirname(sourceLicence),{recursive:true});fs.writeFileSync(sourceLicence,'new licence');
  await f.configure({mfgMode:'x3'});
  await apply.restore(f.dir);
  assert.equal(fs.readFileSync(licence,'utf8'),'pre-existing licence');
  assert.equal(fs.readFileSync(existing,'utf8'),'existing channel file');
});

test('existing RTXManager ownership still restores exactly when Kuro resources are absent', async t => {
  const f = externalNr(t);
  fs.unlinkSync(path.join(f.root,'LocalGameResources.json'));
  const request = {kind:'enhanced',config:f.config}, work = () => f.configure(f.config);
  const plan = await f.review.run(f.dir,request,work);
  await f.review.run(f.dir,request,work,plan.preview.token);
  const restore = () => apply.restore(f.dir);
  const removal = await f.review.run(f.dir,{kind:'restore'},restore);
  await f.review.run(f.dir,{kind:'restore'},restore,removal.preview.token);
  assert.equal(fs.readFileSync(f.owner,'utf8'),f.originalReceipt);
  assert.equal(fs.readFileSync(f.control,'utf8'),f.originalControl);
  assert.equal(digest(f.model,'sha256'),f.modelHash);
});

test('a present invalid index never falls back, and newly protected files invalidate a preview', async t => {
  const f = fixture(t), file = path.join(f.root,'LocalGameResources.json');
  fs.writeFileSync(file,'{"resource":[]}');
  await assert.rejects(f.configure({mfgMode:'x3'}),/资源清单格式无效/);
  fs.unlinkSync(file);
  const request = {kind:'enhanced',config:{mfgMode:'x3'}},work = () => f.configure(request.config);
  const plan = await f.review.run(f.dir,request,work);
  fs.writeFileSync(file,JSON.stringify({resource:[...f.resources,{dest:path.relative(f.root,path.join(f.bin,'version.dll')),
    md5:'0'.repeat(32),size:1}]}));
  await assert.rejects(f.review.run(f.dir,request,work,plan.preview.token),/加载位置属于鸣潮官方资源/);
  assert.equal(fs.existsSync(path.join(f.bin,'version.dll')),false);
});

test('permission errors on an existing official index do not downgrade protection', async t => {
  const f = fixture(t), index = path.join(f.root,'LocalGameResources.json');
  const read = fs.readFileSync;
  t.mock.method(fs,'readFileSync',function(file,...args) {
    if (String(file) === index) throw Object.assign(new Error('access denied'),{code:'EACCES'});
    return read.call(this,file,...args);
  });
  await assert.rejects(f.configure({mfgMode:'x3'}),/检查文件权限/);
  assert.equal(fs.existsSync(path.join(f.bin,'version.dll')),false);
});

test('missing official index refuses restoring legacy runtime backups', async t => {
  const f = fixture(t);
  const manifest = apply.beginManifest(f.dir,path.join(f.bin,'Client-Win64-Shipping.exe'),'dxgi');
  const replacement = path.join(path.dirname(f.src),'other.dll');fs.writeFileSync(replacement,'old patch');
  await apply.copyTracked(manifest,f.dir,replacement,f.sr,{kind:'runtime'});
  await apply.saveActiveManifest(f.dir,manifest);
  fs.unlinkSync(path.join(f.root,'LocalGameResources.json'));
  await assert.rejects(apply.restore(f.dir),/无法验证旧安装的运行库备份/);
  assert.equal(fs.readFileSync(f.sr,'utf8'),'old patch');
  assert.ok(require('../src/core/backend-manager').readManifest(f.dir));
});

function syncLegacyControlHash(f) {
  const manifestPath = path.join(f.dir, '_DLSS5_Backup/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.rtxControlHash = digest(f.control, 'sha256');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}

test('standalone hardware presets translate enums, preserve unrelated controls and never change launcher assets', async t => {
  const f = externalNr(t, { link: false });
  let beforeInstall;
  for (const [hardwareProfile, scale] of [['rtx40_laptop', 75], ['rtx40_desktop', 100], ['rtx50_desktop', 100]]) {
    const old = JSON.parse(fs.readFileSync(f.control));
    fs.writeFileSync(f.control, JSON.stringify({ ...old, dlss5ResolutionScale: 42,
      dlss5UiCorrection: 2, dlss5CharacterMask: true, dlss5Boost: true, customHotkey: 115 }));
    if (!beforeInstall) {
      beforeInstall = fs.readFileSync(f.control, 'utf8');
      linkLegacyModel(f);
    } else {
      syncLegacyControlHash(f);
    }
    await f.configure({ ...f.config, mfgMode: undefined, hardwareProfile });
    const saved = JSON.parse(fs.readFileSync(f.control));
    assert.equal(saved.dlss5ResolutionScale, scale);
    assert.equal(saved.dlss5ResolutionScaleAuto, false);
    assert.equal(saved.dlss5HookStage, 2, 'After SR is 2 in the standalone protocol');
    assert.equal(saved.dlss5UiCorrection, 1, 'Off is 1, not RenoDX 0 (which means Auto here)');
    assert.equal(saved.dlss5UpsampleFilter, 3);
    assert.equal(saved.dlss5CharacterMask, true, 'profile switches preserve character tuning');
    assert.equal(saved.dlss5Boost, true, 'profile switches preserve advanced tuning');
    assert.equal(saved.dlss5PassCount, 1);
    assert.equal(saved.dlss5DefaultsVersion, 3);
    assert.equal(saved.dlss5OverallIntensity, 1);
    assert.equal(saved.customHotkey, 115);
    assert.equal(saved.multiplier, 4, 'NR-only apply must preserve FG');
    assert.equal(saved.mode, 'fixed');
    assert.equal(Object.keys(saved).some(k => /workset|qualityguard|temporalfix/i.test(k)), false);
    for (const item of f.resources) assert.equal(digest(path.join(f.root, item.dest), 'md5'), item.md5);
  }
  await f.configure({ mfgMode: 'dynamic' });
  assert.equal(wuwa.inspectProxy(f.bin).mfg.mode, 'dynamic');
  assert.equal(wuwa.inspectProxy(f.bin).mfg.settings.dynamicTargetFrameRate, 0);
  assert.equal(wuwa.inspectProxy(f.bin).mfg.settings.dlss5ResolutionScale, 100, 'FG-only apply preserves NR');
  for (const mode of ['x5', 'follow', 'off']) {
    await f.configure({ mfgMode: mode });
    assert.equal(wuwa.inspectProxy(f.bin).mfg.mode, mode, 'never read dynamic/5x/follow as off');
  }
  await apply.restore(f.dir);
  assert.equal(fs.readFileSync(f.control, 'utf8'), beforeInstall);
  for (const item of f.resources) assert.equal(digest(path.join(f.root, item.dest), 'md5'), item.md5);
});

test('both features use one preview and restore the exact pre-existing RTXManager setup', async (t) => {
  const f = externalNr(t), request = {kind: 'enhanced', config: f.config};
  const work = () => f.configure(f.config);
  const {preview: plan} = await f.review.run(f.dir, request, work);
  assert.deepEqual(plan.rows.filter(row => row.action !== 'keep').map(row => path.basename(row.rel)).sort(),
    ['RTXMFG-Universal.json', 'nvngx_dlssnr.dll', 'ownership.json']);
  assert.equal(fs.readFileSync(f.owner, 'utf8'), f.originalReceipt);
  await f.review.run(f.dir, request, work, plan.token);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.owner)), {...f.record, installed: f.nextHash, previous: f.modelHash});
  assert.equal(digest(f.model, 'sha256'), f.nextHash);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.control)), {...JSON.parse(f.originalControl),
    ...require('../src/core/wuwa-profile').neuralSettings('rtx40_laptop'), dlss5: true});
  const second = await f.review.run(f.dir, request, work);
  assert.ok(second.preview.rows.every(row => row.action === 'keep'), JSON.stringify(second.preview.rows.filter(row => row.action !== 'keep')));
  await f.review.run(f.dir, request, work, second.preview.token);
  const restore = () => apply.restore(f.dir);
  const {preview: undo} = await f.review.run(f.dir, {kind:'restore'}, restore);
  await f.review.run(f.dir, {kind:'restore'}, restore, undo.token);
  assert.equal(digest(f.model, 'sha256'), f.modelHash);
  assert.equal(fs.readFileSync(f.owner, 'utf8'), f.originalReceipt);
  assert.equal(fs.readFileSync(f.control, 'utf8'), f.originalControl);
  assert.equal(digest(f.original, 'sha256'), f.record.original);
  assert.equal(apply.recoverableManifest(f.dir), null);
  for (const item of f.resources) assert.equal(digest(path.join(f.root, item.dest), 'md5'), item.md5);
});

test('restore keeps a model that RTXManager changed or removed after the joint install', async (t) => {
  for (const remove of [true, false]) {
    const f = externalNr(t);
    await f.configure(f.config);
    if (remove) {
      fs.unlinkSync(f.owner);
      fs.unlinkSync(f.model);
    } else {
      fs.writeFileSync(f.model, 'later RTXManager model');
      fs.writeFileSync(f.owner, JSON.stringify({...f.record, installed: digest(f.model,'sha256')}));
    }
    const laterControl = JSON.stringify({dlss5:false, mode:'fixed', multiplier:3});
    fs.writeFileSync(f.control, laterControl);
    await apply.restore(f.dir);
    assert.equal(fs.readFileSync(f.control,'utf8'), laterControl);
    assert.equal(fs.existsSync(f.model), !remove);
    assert.equal(fs.existsSync(f.owner), !remove);
    if (!remove) {
      assert.equal(fs.readFileSync(f.model,'utf8'), 'later RTXManager model');
      assert.equal(JSON.parse(fs.readFileSync(f.owner)).installed, digest(f.model,'sha256'));
    }
  }
});

test('mismatched receipts, failed model writes and unrelated component operations preserve external files', async (t) => {
  const f = externalNr(t);
  fs.writeFileSync(f.owner, JSON.stringify({...f.record, directory: path.dirname(f.bin)}));
  await assert.rejects(f.configure(f.config), /归属记录已变化/);
  fs.writeFileSync(f.owner, f.originalReceipt);
  const copy = t.mock.method(apply, 'copyTracked', async () => { throw Error('injected disk error'); });
  await assert.rejects(f.configure(f.config), /injected disk error/);
  copy.mock.restore();
  assert.equal(fs.readFileSync(f.owner, 'utf8'), f.originalReceipt);
  assert.equal(digest(f.model, 'sha256'), f.modelHash);
  assert.equal(fs.readFileSync(f.control, 'utf8'), f.originalControl);
  for (const file of [f.model, f.owner])
    await assert.rejects(f.review.run(f.dir, {kind:'enhanced'}, () => preview.fs.writeFileSync(file, 'unknown')), /RTXManager 管理/);
  await assert.rejects(f.review.run(f.dir, {kind:'enhanced'}, async () => {
    await f.configure(f.config);
    preview.fs.writeFileSync(f.model, 'unexpected component override');
  }), /RTXManager 管理/);
});

test('an unexpected lock reply closes the helper input before waiting for its exit', async t => {
  if (process.env.SystemRoot === undefined) {
    process.env.SystemRoot = os.tmpdir();
    t.after(() => { delete process.env.SystemRoot; });
  }
  const child = new (require('node:events').EventEmitter)();
  const { PassThrough } = require('node:stream');
  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  let forced = false;
  const close = () => { child.stdout.end(); child.emit('close', 1); };
  child.stdin.once('finish', close);
  t.mock.method(require('node:child_process'), 'spawn', () => {
    child.stdout.write('unexpected response\n');
    // Unblock a broken implementation without waiting for its 15 s deadline.
    setImmediate(() => {
      if (!child.stdin.writableEnded) { forced = true; close(); }
    });
    return child;
  });
  await assert.rejects(wuwa.withRtxDirectoryLock(os.tmpdir(), () => assert.fail('unlocked write'), Error), /写入锁/);
  assert.equal(forced, false);
});

test('the shared Win32 game lock prevents overlapping confirmations', { skip: process.platform !== 'win32' }, async t => {
  const f = externalNr(t);
  await wuwa.withRtxLock(f.dir, () =>
    assert.rejects(wuwa.withRtxLock(f.dir, () => assert.fail('overlapping game operation')), /RTXManager 正在操作/)
  );
  assert.equal(await wuwa.withRtxLock(f.dir, () => 'released'), 'released');
});

test('restore can complete an interrupted first switch from the original model and ownership snapshots', async t => {
  const f = externalNr(t, { link: false });
  const folder = '_DLSS5_Backup/.transactions/1234-abcd';
  fs.mkdirSync(path.join(f.dir, folder), {recursive:true});
  const files = [f.owner, f.model].map((file, i) => {
    const snapshot = folder + '/' + i + '.bin';
    fs.copyFileSync(file, path.join(f.dir, snapshot));
    return {rel:path.relative(f.dir,file), existed:true, snapshot};
  });
  fs.writeFileSync(require('../src/core/file-journal').pendingPath(f.dir),
    JSON.stringify({version:1,folder,files,dirs:[]}));
  fs.writeFileSync(f.owner, JSON.stringify({...f.record, installed:f.nextHash}));
  fs.copyFileSync(f.compatible, f.model);
  const recover = async () => {
    const restored = await require('../src/core/backend-manager').restore(f.dir);
    return {ok:restored,inventoryManifest:null};
  };
  const {preview: plan} = await f.review.run(f.dir, {kind:'restore'}, recover);
  await f.review.run(f.dir, {kind:'restore'}, recover, plan.token);
  assert.equal(fs.readFileSync(f.owner,'utf8'), f.originalReceipt);
  assert.equal(digest(f.model,'sha256'), f.modelHash);
});

test('classic installs and component overrides cannot replace an official resource', async (t) => {
  const f = fixture(t),
    before = digest(f.sr, 'md5');
  for (const kind of ['install', 'component-update', 'component-rollback']) {
    await assert.rejects(
      f.review.run(f.dir, { kind }, async () => {
        preview.fs.copyFileSync(f.src, f.sr);
        return { ok: true };
      }),
      /启动器校验的文件/
    );
  }
  assert.equal(digest(f.sr, 'md5'), before);
  fs.appendFileSync(f.fg, 'old patch');
  await assert.rejects(f.configure({ mfgMode: 'x4' }), /原版 DLSS 文件已改变/);
  assert.equal(fs.existsSync(path.join(f.bin, 'version.dll')), false);
});

test('occupied loader and unreadable official index do not start a deployment', async (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.bin, 'version.dll'), 'foreign proxy');
  await assert.rejects(f.configure({ mfgMode: 'x2' }), /其他插件占用/);
  fs.writeFileSync(path.join(f.root, 'LocalGameResources.json'), '{');
  await assert.rejects(f.configure({ mfgMode: 'x2' }), /资源清单格式无效/);
  assert.equal(fs.existsSync(path.join(f.dir, '_DLSS5_Backup')), false);
});

test('restoring a pre-protection install keeps a later official game update', async (t) => {
  const f = fixture(t),
    exe = path.join(f.bin, 'Client-Win64-Shipping.exe');
  const m = apply.beginManifest(f.dir, exe, 'dxgi');
  const journal = require('../src/core/file-journal');
  await journal.transaction(f.dir, () => apply.copyTracked(m, f.dir, f.src, f.sr, { kind: 'runtime' }));
  const original = f.resources.find((r) => r.dest.endsWith('nvngx_dlss.dll'));
  await apply.restore(f.dir);
  assert.equal(digest(f.sr, 'md5'), original.md5);
  const legacy = apply.beginManifest(f.dir, exe, 'dxgi');
  await journal.transaction(f.dir, () => apply.copyTracked(legacy, f.dir, f.src, f.sr, { kind: 'runtime' }));
  fs.appendFileSync(f.sr, 'official game update');
  Object.assign(original, { size: fs.statSync(f.sr).size, md5: digest(f.sr, 'md5') });
  fs.writeFileSync(path.join(f.root, 'LocalGameResources.json'), JSON.stringify({ resource: f.resources }));
  await apply.restore(f.dir);
  assert.equal(digest(f.sr, 'md5'), original.md5);
});

test('migrating a legacy standalone profile preserves tuning until the resource preset changes', async t => {
  const f = externalNr(t);
  await f.configure({...f.config,hardwareProfile:'rtx40_laptop'});
  const adjustments = {dlss5ResolutionScale:65, dlss5ResolutionScaleAuto:true,
    dlss5HookStage:1, dlss5PassCount:3, dlss5UpsampleFilter:1, dlss5UiCorrection:2};
  const read = () => JSON.parse(fs.readFileSync(f.control));
  fs.writeFileSync(f.control,JSON.stringify({...read(),...adjustments}));
  syncLegacyControlHash(f);
  const options = {...f.config,resourceTier:'saving',autoResourceTier:'saving'};
  await f.configure({...options,resourcePreset:'auto'});
  const migrated = read();
  for (const [key,value] of Object.entries(adjustments)) assert.equal(migrated[key],value,key);
  await f.configure({...options,resourcePreset:'saving'});
  assert.deepEqual(read(),{...migrated,dlss5ResolutionScale:75,dlss5ResolutionScaleAuto:false});
});

test('NR reapply preserves user tuning and dynamic targets; an explicit reset runs before explicit advanced edits', async t => {
  const f = externalNr(t);
  await f.configure(f.config);
  const tuned = { ...JSON.parse(fs.readFileSync(f.control)), dlss5ResolutionScale: 63,
    dlss5CharacterMask: true, dlss5Model: 2, dlss5ToneIntensity: 1.7, dlss5Boost: true,
    dlss5LaterModel: 1, dynamicTargetFrameRate: 144, dynamicExperimental56: true };
  fs.writeFileSync(f.control, JSON.stringify(tuned));
  syncLegacyControlHash(f);
  await f.configure({...f.config, mfgMode:'dynamic'});
  const again = JSON.parse(fs.readFileSync(f.control));
  for (const name of ['dlss5ResolutionScale','dlss5CharacterMask','dlss5Model','dlss5ToneIntensity',
    'dlss5Boost','dlss5LaterModel','dynamicTargetFrameRate','dynamicExperimental56']) assert.equal(again[name], tuned[name], name);
  await f.configure({...f.config, resetNeuralTuning:true, mfgAdvanced:{tone:0.4,characterMask:true}});
  const reset = JSON.parse(fs.readFileSync(f.control));
  assert.equal(reset.dlss5ResolutionScale,75);
  assert.equal(reset.dlss5Model,0);
  assert.equal(reset.dlss5Boost,false);
  assert.equal(reset.dlss5ToneIntensity,0.4);
  assert.equal(reset.dlss5CharacterMask,true);
  assert.equal(reset.dlss5LaterModel,1,'reset owns adapted settings only');
  const fg = [reset.mode,reset.multiplier,reset.followGame];
  await f.configure({mfgAdvanced:{model:1,structure:0.6,character:0.2}});
  const advanced = JSON.parse(fs.readFileSync(f.control));
  assert.deepEqual([advanced.mode,advanced.multiplier,advanced.followGame],fg);
  assert.equal(advanced.dlss5Model,1);
  assert.equal(wuwa.inspectProxy(f.bin).mfg.advanced.character,0.2);
  for (const value of [{model:3},{structure:NaN},{tone:3},{characterMask:1},{character:-2},{unknown:true},null])
    await assert.rejects(f.configure({mfgAdvanced:value}),/高级设置/);
  await assert.rejects(f.configure({mfgAdvanced:{diagnosticLogging:true}}),/不支持诊断日志/);
  assert.equal(fs.existsSync(path.join(f.bin,'RTX40MFG-UI.ini')),false);
});

function selectedEngine(t, f, {logging=true} = {}) {
  const engines = require('../src/core/engine-packages');
  const source = writePe(path.join(path.dirname(f.src),'selected/MFGUnlocker.dll'), {version:[1,7,1,177]});
  const sha256 = digest(source,'sha256'), packageId = 'e'.repeat(64);
  const metadata = {verified:true,compatible:true,version:'1.7.1',sha256,size:fs.statSync(source).size,
    recommended:true,capabilities:{neuralStrengths:true,diagnosticLogging:logging,neuralPresets:true}};
  const identify = engines.identify;
  t.mock.method(engines,'identify',(component,hash) => hash===sha256 ? {...metadata} : identify(component,hash));
  const resolve = t.mock.method(engines,'resolve', async options => {
    assert.ok(options.packageId === '' || options.packageId === packageId);
    return {...metadata,packageId:options.packageId || null,filePath:source};
  });
  return {source,sha256,packageId,metadata,resolve};
}

for (const missingIndex of [false,true]) test(`explicit engine selection upgrades a tracked loader, keeps it on reapply and restores the initial state (missing index ${missingIndex})`,async t=>{
  const f=fixture(t);
  if(missingIndex)fs.unlinkSync(path.join(f.root,'LocalGameResources.json'));
  await f.configure({mfgMode:'x3'});
  const next=selectedEngine(t,f);
  await f.configure({mfgMode:'x4'});
  assert.equal(next.resolve.mock.callCount(),0,'opening/reapplying does not opt in to latest');
  assert.equal(digest(path.join(f.bin,'version.dll'),'sha256'),f.srcHash);
  const request={kind:'enhanced',config:{mfgPackageId:next.packageId}};
  const work=()=>f.configure(request.config);
  const plan=await f.review.run(f.dir,request,work);
  assert.equal(digest(path.join(f.bin,'version.dll'),'sha256'),f.srcHash);
  await f.review.run(f.dir,request,work,plan.preview.token);
  const manifest=require('../src/core/backend-manager').readManifest(f.dir);
  assert.equal(manifest.mfgLoader.sha256,next.sha256);
  const inspected=wuwa.inspectProxy(f.bin,manifest);
  assert.equal(inspected.mfg.version,'1.7.1');
  assert.equal(inspected.mfg.packageId,next.packageId);
  assert.equal(inspected.mfg.mode,'x4');
  assert.match(inspected.mfg.backendName,/1\.7\.1/);
  await f.configure({mfgMode:'x2'});
  assert.equal(require('../src/core/backend-manager').readManifest(f.dir).mfgLoader.packageId,next.packageId);
  const restore=()=>apply.restore(f.dir);
  const removal=await f.review.run(f.dir,{kind:'restore'},restore);
  await f.review.run(f.dir,{kind:'restore'},restore,removal.preview.token);
  assert.equal(fs.existsSync(path.join(f.bin,'version.dll')),false);
  for(const item of f.resources)assert.equal(digest(path.join(f.root,item.dest),'md5'),item.md5);
});

for(const missingIndex of [false,true])test(`external verified loader and receipt upgrade together and restore byte-for-byte (missing index ${missingIndex})`,async t=>{
  const f=fixture(t);
  if(missingIndex)fs.unlinkSync(path.join(f.root,'LocalGameResources.json'));
  const proxy=path.join(f.bin,'version.dll'),receipt=path.join(f.bin,'.rtx-fg-v3/install.json');
  fs.copyFileSync(f.src,proxy);fs.mkdirSync(path.dirname(receipt));
  const original=JSON.stringify({backend:'rtx40mfg',proxy:'version.dll',hashes:{'version.dll':f.srcHash},other:'preserved'},null,4);
  fs.writeFileSync(receipt,original);
  linkLegacyProxy(f,{proxy,receipt});
  const next=selectedEngine(t,f);
  const request={kind:'enhanced',config:{mfgPackageId:'',mfgMode:'x3'}};
  const work=()=>f.configure(request.config);
  const plan=await f.review.run(f.dir,request,work);
  assert.equal(fs.readFileSync(receipt,'utf8'),original);
  await f.review.run(f.dir,request,work,plan.preview.token);
  assert.equal(JSON.parse(fs.readFileSync(receipt)).hashes['version.dll'],next.sha256);
  await f.configure({mfgMode:'x4'});
  const restore=()=>apply.restore(f.dir);
  const removal=await f.review.run(f.dir,{kind:'restore'},restore);
  await f.review.run(f.dir,{kind:'restore'},restore,removal.preview.token);
  assert.equal(fs.readFileSync(receipt,'utf8'),original);
  assert.equal(digest(proxy,'sha256'),f.srcHash);
  for(const item of f.resources)assert.equal(digest(path.join(f.root,item.dest),'md5'),item.md5);
});

test('diagnostics uses only its INI key, is previewed and restores external preferences; later UI edits are preserved',async t=>{
  for(const laterEdit of [false,true]){
    const f=fixture(t),next=selectedEngine(t,f);
    const ui=path.join(f.bin,'RTX40MFG-UI.ini'),control=path.join(f.bin,'RTXMFG-Universal.json');
    const original='[Overlay]\r\nHotkey=115\r\n[Diagnostics]\r\nLogging=0\r\nKeep=preserved\r\n';
    fs.writeFileSync(ui,original);
    const request={kind:'enhanced',config:{mfgMode:'x3',mfgPackageId:next.packageId,
      mfgAdvanced:{diagnosticLogging:true,model:2,tone:0.5,characterMask:true}}};
    const work=()=>f.configure(request.config);
    const plan=await f.review.run(f.dir,request,work);
    assert.equal(fs.readFileSync(ui,'utf8'),original);
    await f.review.run(f.dir,request,work,plan.preview.token);
    const actual=fs.readFileSync(ui,'utf8');
    assert.equal(actual,original.replace('Logging=0','Logging=1'));
    const settings=JSON.parse(fs.readFileSync(control));
    assert.equal(settings.dlss5Model,2);assert.equal(settings.dlss5ToneIntensity,0.5);
    assert.equal(settings.diagnosticLogging,undefined);assert.equal(settings.Logging,undefined);
    assert.equal(settings.dlss5,undefined,'advanced alone does not turn NR on');
    assert.equal(wuwa.inspectProxy(f.bin).mfg.advanced.diagnosticLogging,true);
    if(laterEdit)fs.appendFileSync(ui,'LiveEdit=1\r\n');
    await apply.restore(f.dir);
    assert.equal(fs.readFileSync(ui,'utf8'),laterEdit?actual+'LiveEdit=1\r\n':original);
  }
});

test('engine upgrade rejects changing sources and foreign loader identities without writing game files',async t=>{
  const f=fixture(t);await f.configure({mfgMode:'x3'});
  const next=selectedEngine(t,f);fs.appendFileSync(next.source,'tampered');
  await assert.rejects(f.configure({mfgPackageId:next.packageId}),/指纹不匹配/);
  assert.equal(digest(path.join(f.bin,'version.dll'),'sha256'),f.srcHash);
  fs.writeFileSync(path.join(f.bin,'version.dll'),'foreign proxy');
  await assert.rejects(f.configure({mfgPackageId:''}),/其他插件占用/);
  await apply.restore(f.dir);
  assert.equal(fs.readFileSync(path.join(f.bin,'version.dll'),'utf8'),'foreign proxy');
});

test('a failed proxy upgrade rolls back its external receipt and restore preserves a later external engine switch',async t=>{
  const f=fixture(t),proxy=path.join(f.bin,'version.dll'),receipt=path.join(f.bin,'.rtx-fg-v3/install.json');
  fs.copyFileSync(f.src,proxy);fs.mkdirSync(path.dirname(receipt));
  const original=JSON.stringify({backend:'rtx40mfg',proxy:'version.dll',hashes:{'version.dll':f.srcHash}});
  fs.writeFileSync(receipt,original);
  const initialManifest=linkLegacyProxy(f,{proxy,receipt});
  const next=selectedEngine(t,f),copy=apply.copyTracked;
  const failure=t.mock.method(apply,'copyTracked',async(...args)=>{
    if(args[3]===proxy)throw Error('injected proxy write error');
    return copy(...args);
  });
  await assert.rejects(f.configure({mfgPackageId:next.packageId,mfgMode:'x3'}),/injected proxy write/);
  failure.mock.restore();
  assert.equal(fs.readFileSync(receipt,'utf8'),original);
  assert.equal(digest(proxy,'sha256'),f.srcHash);
  assert.deepEqual(require('../src/core/backend-manager').readManifest(f.dir),initialManifest);
  await f.configure({mfgPackageId:next.packageId,mfgMode:'x3'});
  fs.writeFileSync(proxy,'later external engine');
  const later=JSON.stringify({backend:'rtx40mfg',proxy:'version.dll',hashes:{'version.dll':digest(proxy,'sha256')}});
  fs.writeFileSync(receipt,later);
  await apply.restore(f.dir);
  assert.equal(fs.readFileSync(receipt,'utf8'),later);
  assert.equal(fs.readFileSync(proxy,'utf8'),'later external engine');
});

test('diagnostic edits refuse unowned no-index settings, protected files and unreadable preferences',async t=>{
  const f=fixture(t),next=selectedEngine(t,f),ui=path.join(f.bin,'RTX40MFG-UI.ini');
  const original='[Overlay]\nHotkey=115\n';fs.writeFileSync(ui,original);
  const config={mfgPackageId:next.packageId,mfgMode:'x3',mfgAdvanced:{diagnosticLogging:true}};
  fs.unlinkSync(path.join(f.root,'LocalGameResources.json'));
  await assert.rejects(f.configure(config),/无法确认现有诊断设置的归属/);
  assert.equal(fs.readFileSync(ui,'utf8'),original);
  assert.equal(fs.existsSync(path.join(f.bin,'version.dll')),false);
  fs.writeFileSync(path.join(f.root,'LocalGameResources.json'),JSON.stringify({resource:[...f.resources,
    {dest:path.relative(f.root,ui),size:fs.statSync(ui).size,md5:digest(ui,'md5')}]}));
  await assert.rejects(f.configure(config),/加载位置属于鸣潮官方资源/);
  fs.writeFileSync(path.join(f.root,'LocalGameResources.json'),JSON.stringify({resource:f.resources}));
  const read=fs.readFileSync;
  t.mock.method(fs,'readFileSync',function(file,...args){
    if(String(file)===ui)throw Object.assign(Error('cannot read preferences'),{code:'EACCES'});
    return read.call(this,file,...args);
  });
  await assert.rejects(f.configure(config),/界面设置/);
  assert.equal(fs.existsSync(path.join(f.bin,'version.dll')),false,'the complete write transaction rolls back');
});

test('fresh install refuses RTXManager proxy, receipt, and shared configs with zero writes (with and without official index)', async t => {
  for (const missingIndex of [false, true]) {
    const f = fixture(t);
    if (missingIndex) fs.unlinkSync(path.join(f.root, 'LocalGameResources.json'));
    const proxy = path.join(f.bin, 'version.dll');
    const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
    const control = path.join(f.bin, 'RTXMFG-Universal.json');
    const ui = path.join(f.bin, 'RTX40MFG-UI.ini');
    fs.copyFileSync(f.src, proxy);
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    fs.writeFileSync(receipt, JSON.stringify({
      backend: 'rtx40mfg',
      proxy: 'version.dll',
      hashes: { 'version.dll': f.srcHash, 'RTXMFG-Universal.json': digest(fs.writeFileSync(control, '{"multiplier":4,"followGame":false,"mode":"fixed"}') || control, 'sha256') }
    }, null, 2));
    fs.writeFileSync(ui, '[Diagnostics]\nLogging=0\n');
    const before = snapshotTree(f.dir);
    const req = { kind: 'enhanced', config: { mfgMode: 'x3' } };
    const work = () => f.configure(req.config);
    // Same hash as NeuralFrame's own DLL still cannot bypass fresh-install conflict.
    await assert.rejects(work, /RTXManager/);
    await assert.rejects(f.review.run(f.dir, req, work), /RTXManager/);
    await assert.rejects(f.configure({ neuralMode: 'off', neuralModelId: '310.8.SF-v2', rememberNeuralModelOnly: true }), /RTXManager/);
    // Direct preview-layer write attempts to shared config/receipt are blocked.
    for (const target of [control, ui, proxy, receipt]) {
      await assert.rejects(f.review.run(f.dir, { kind: 'enhanced' }, () => preview.fs.writeFileSync(target, 'overwrite')), /RTXManager|归属记录/);
    }
    assert.deepEqual(snapshotTree(f.dir), before);
    assert.equal(fs.existsSync(path.join(f.dir, '_DLSS5_Backup')), false);
  }
});

test('fresh install refuses RTXManager model, ownership receipt, and shared control even with identical model hash', async t => {
  for (const missingIndex of [false, true]) {
    const f = externalNr(t, { link: false });
    if (missingIndex) fs.unlinkSync(path.join(f.root, 'LocalGameResources.json'));
    const sameModelId = 'custom-' + f.modelHash.slice(0, 12);
    const before = snapshotTree(f.dir);
    const config = { neuralMode: 'latest_compatible', neuralModelId: sameModelId, mfgMode: 'x3', gpuName: 'NVIDIA GeForce RTX 4070 Laptop GPU' };
    await assert.rejects(f.configure(config), /RTXManager/);
    await assert.rejects(f.review.run(f.dir, { kind: 'enhanced', config }, () => f.configure(config)), /RTXManager/);
    await assert.rejects(f.configure({ mfgMode: 'x3' }), /RTXManager/);
    await assert.rejects(f.review.run(f.dir, { kind: 'enhanced' }, () => preview.fs.writeFileSync(f.control, '{}')), /RTXManager/);
    await assert.rejects(f.review.run(f.dir, { kind: 'enhanced' }, () => preview.fs.writeFileSync(f.owner, '{}')), /RTXManager|归属记录/);
    assert.deepEqual(snapshotTree(f.dir), before);
    assert.equal(fs.existsSync(path.join(f.dir, '_DLSS5_Backup')), false);
  }
});

test('corrupt, unreadable, unknown, or incomplete RTXManager receipts and ordinary NeuralFrame manifests stay blocked', async t => {
  const f = fixture(t);
  const proxy = path.join(f.bin, 'version.dll');
  const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
  const control = path.join(f.bin, 'RTXMFG-Universal.json');
  fs.copyFileSync(f.src, proxy);
  fs.writeFileSync(control, '{"followGame":false,"mode":"fixed","multiplier":4}');
  fs.mkdirSync(path.dirname(receipt), { recursive: true });
  // 1. Corrupt engine receipt JSON
  fs.writeFileSync(receipt, '{broken');
  let before = snapshotTree(f.dir);
  await assert.rejects(f.configure({ mfgMode: 'x3' }), /RTXManager/);
  await assert.rejects(f.review.run(f.dir, { kind: 'enhanced' }, () => preview.fs.writeFileSync(control, '{}')), /RTXManager/);
  assert.deepEqual(snapshotTree(f.dir), before);
  // 2. Unknown backend / traversal hash key in engine receipt
  fs.writeFileSync(receipt, JSON.stringify({ backend: 'other', proxy: 'version.dll', hashes: { '../evil.dll': f.srcHash } }));
  before = snapshotTree(f.dir);
  await assert.rejects(f.configure({ mfgMode: 'x3' }), /RTXManager/);
  assert.deepEqual(snapshotTree(f.dir), before);
  // 3. Valid engine receipt + ordinary NeuralFrame manifest without rtxProxySwap
  const validReceipt = JSON.stringify({ backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } });
  fs.writeFileSync(receipt, validReceipt);
  const manifestPath = path.join(f.dir, '_DLSS5_Backup/manifest.json');
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify({
    version: 1,
    backupPrefix: 'originals/' + crypto.randomUUID(),
    route: 'wuwa-proxy',
    game: { dir: f.dir, exe: path.relative(f.dir, path.join(f.bin, 'Client-Win64-Shipping.exe')), api: 'dxgi' },
    added: [path.relative(f.dir, proxy)],
    replaced: [],
    addedDirs: [],
    reshade: { installedByUs: false, file: null, filesAdded: [] },
    mfgLoader: { version: mfg.MFG_UNLOCKERS.asiPlugin.version, packageId: null, sha256: f.srcHash },
    rtxControlHash: digest(control, 'sha256')
  }));
  before = snapshotTree(f.dir);
  await assert.rejects(f.configure({ mfgMode: 'x3' }), /RTXManager/);
  assert.deepEqual(snapshotTree(f.dir), before);
  // 4. Corrupt model receipt blocks writes with zero changes
  fs.unlinkSync(receipt);
  fs.unlinkSync(manifestPath);
  const owner = path.join(f.bin, '.rtx-fg-nr/ownership.json');
  const model = writeNr(path.join(f.bin, 'nvngx_dlssnr.dll'));
  fs.mkdirSync(path.dirname(owner), { recursive: true });
  fs.writeFileSync(owner, '{"schema":1,"installed":"bad"}');
  before = snapshotTree(f.dir);
  await assert.rejects(f.configure({ mfgMode: 'x3' }), /RTXManager/);
  await assert.rejects(f.review.run(f.dir, { kind: 'enhanced' }, () => preview.fs.writeFileSync(model, 'x')), /RTXManager/);
  assert.deepEqual(snapshotTree(f.dir), before);
});

test('signed RTXManager version.dll without receipt is blocked on fresh install', async t => {
  const f = fixture(t);
  const rtxHash = require('../src/core/wuwa-rtx-ownership').RTX_PROXY_HASH;
  const engines = require('../src/core/engine-packages');
  const proxy = path.join(f.bin, 'version.dll');
  fs.copyFileSync(f.src, proxy);
  const realIdentify = engines.identify;
  const realResolve = engines.resolve;
  t.mock.method(engines, 'identify', (component, hash, userDataDir) =>
    hash === rtxHash ? { verified: true, compatible: true, version: '1.7.0.1145', capabilities: { neuralStrengths: true } } : realIdentify(component, hash, userDataDir));
  t.mock.method(engines, 'resolve', async (options) => ({ ...(await realResolve(options)), sha256: rtxHash }));
  const origAsi = mfg.MFG_UNLOCKERS.asiPlugin;
  mfg.MFG_UNLOCKERS = { ...mfg.MFG_UNLOCKERS, asiPlugin: { ...origAsi, sha256: rtxHash } };
  const origHash = crypto.createHash;
  t.mock.method(crypto, 'createHash', (alg) => {
    const h = origHash.call(crypto, alg);
    if (alg === 'sha256') {
      const chunks = [];
      const realUpdate = h.update.bind(h);
      const realDigest = h.digest.bind(h);
      h.update = (data, enc) => { chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data, enc)); return realUpdate(data, enc); };
      h.digest = (enc) => Buffer.concat(chunks).equals(fs.readFileSync(f.src)) ? rtxHash : realDigest(enc);
    }
    return h;
  });
  await assert.rejects(f.configure({ mfgMode: 'x3' }), /RTXManager/);
  assert.equal(fs.existsSync(path.join(f.dir, '_DLSS5_Backup')), false);
});

test('legacy proxy linkage cannot expand to model and legacy model linkage cannot expand to proxy', async t => {
  // Part A: valid legacy proxy + unlinked external model receipt
  {
    const f = externalNr(t, { link: false });
    const proxy = path.join(f.bin, 'version.dll');
    const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    const originalReceipt = JSON.stringify({ backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }, null, 2);
    fs.writeFileSync(receipt, originalReceipt);
    linkLegacyProxy(f, { proxy, receipt, control: f.control });
    const ownerBefore = fs.readFileSync(f.owner, 'utf8');
    const modelBefore = digest(f.model, 'sha256');
    const controlBefore = fs.readFileSync(f.control, 'utf8');
    await assert.rejects(f.configure(f.config), /RTXManager/);
    assert.equal(fs.readFileSync(f.owner, 'utf8'), ownerBefore);
    assert.equal(digest(f.model, 'sha256'), modelBefore);
    assert.equal(fs.readFileSync(f.control, 'utf8'), controlBefore);
    await apply.restore(f.dir);
    assert.equal(fs.readFileSync(f.owner, 'utf8'), ownerBefore);
    assert.equal(digest(f.model, 'sha256'), modelBefore);
    assert.equal(fs.readFileSync(f.control, 'utf8'), controlBefore);
    assert.equal(fs.readFileSync(receipt, 'utf8'), originalReceipt);
  }
  // Part B: valid legacy model + unlinked external engine receipt
  {
    const f = externalNr(t, { link: true });
    const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
    const ui = path.join(f.bin, 'RTX40MFG-UI.ini');
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    const engineReceipt = JSON.stringify({ backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }, null, 2);
    fs.writeFileSync(receipt, engineReceipt);
    fs.writeFileSync(ui, '[Diagnostics]\nLogging=0\n');
    const next = selectedEngine(t, f);
    const controlBefore = fs.readFileSync(f.control, 'utf8');
    await assert.rejects(f.configure({ mfgPackageId: next.packageId, mfgMode: 'x3' }), /RTXManager/);
    await assert.rejects(f.configure({ mfgAdvanced: { diagnosticLogging: true } }), /RTXManager/);
    assert.equal(fs.readFileSync(receipt, 'utf8'), engineReceipt);
    assert.equal(fs.readFileSync(ui, 'utf8'), '[Diagnostics]\nLogging=0\n');
    assert.equal(fs.readFileSync(f.control, 'utf8'), controlBefore);
    await apply.restore(f.dir);
    assert.equal(fs.readFileSync(receipt, 'utf8'), engineReceipt);
    assert.equal(fs.readFileSync(ui, 'utf8'), '[Diagnostics]\nLogging=0\n');
    assert.equal(fs.readFileSync(f.control, 'utf8'), controlBefore);
  }
});

test('external RTXManager intervention between preview and confirm aborts with zero overwrites', async t => {
  // Fresh preview -> RTXManager drops engine receipt + loader before confirm
  {
    const f = fixture(t);
    const req = { kind: 'enhanced', config: { mfgMode: 'x3' } };
    const work = () => f.configure(req.config);
    const { preview: plan } = await f.review.run(f.dir, req, work);
    const proxy = path.join(f.bin, 'version.dll');
    const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
    const control = path.join(f.bin, 'RTXMFG-Universal.json');
    fs.copyFileSync(f.src, proxy);
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    fs.writeFileSync(receipt, JSON.stringify({ backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }));
    fs.writeFileSync(control, '{"followGame":false,"mode":"fixed","multiplier":4}');
    const afterExternal = snapshotTree(f.dir);
    await assert.rejects(f.review.run(f.dir, req, work, plan.token), /RTXManager/);
    assert.deepEqual(snapshotTree(f.dir), afterExternal);
  }
  // Legacy model-linked preview -> external tool modifies model + receipt before confirm
  {
    const f = externalNr(t, { link: true });
    const req = { kind: 'enhanced', config: f.config };
    const work = () => f.configure(req.config);
    const { preview: plan } = await f.review.run(f.dir, req, work);
    fs.writeFileSync(f.model, 'external update');
    fs.writeFileSync(f.owner, JSON.stringify({ ...f.record, installed: digest(f.model, 'sha256') }));
    const afterExternal = snapshotTree(f.dir);
    await assert.rejects(f.review.run(f.dir, req, work, plan.token), /归属记录已变化/);
    assert.deepEqual(snapshotTree(f.dir), afterExternal);
  }
});

test('wrong target manifest or scan exe never unlocks RTXManager legacy linkage', async t => {
  const f = externalNr(t, { link: false });
  const manifest = linkLegacyModel(f);
  manifest.game.exe = 'Wuthering Waves Game/Wuthering Waves.exe';
  fs.writeFileSync(path.join(f.dir, '_DLSS5_Backup/manifest.json'), JSON.stringify(manifest, null, 2));
  const before = snapshotTree(f.dir);
  await assert.rejects(f.configure(f.config), /RTXManager/);
  assert.deepEqual(snapshotTree(f.dir), before);
  // Restore must not touch RTXManager files when manifest targets a different exe
  await apply.restore(f.dir);
  assert.equal(digest(f.model, 'sha256'), f.modelHash);
  assert.equal(fs.readFileSync(f.owner, 'utf8'), f.originalReceipt);
  assert.equal(fs.readFileSync(f.control, 'utf8'), f.originalControl);
  // Wrong scan.chosen.path is also rejected before any writes
  const wrongScan = { chosen: { path: path.join(f.root, 'Wuthering Waves.exe'), bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12' } };
  await assert.rejects(wuwa.configure(f.dir, f.root, wrongScan, { hardwareProfile: 'rtx40_laptop', mfgMode: 'x3' }, () => {}), /Client-Win64-Shipping\.exe/);
});

test('unrelated files remain unaffected by RTXManager ownership checks and normal installs', async t => {
  const f = fixture(t);
  const unrelated = writePe(path.join(f.bin, 'custom-user-mod.dll'));
  const unrelatedHash = digest(unrelated, 'sha256');
  const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
  fs.mkdirSync(path.dirname(receipt), { recursive: true });
  fs.writeFileSync(receipt, '{invalid');
  const isProtected = wuwa.protectedComponentFiles(f.root);
  assert.equal(isProtected(unrelated), false);
  assert.equal(isProtected(path.join(f.bin, 'version.dll')), true);
  assert.equal(isProtected(path.join(f.bin, 'RTXMFG-Universal.json')), true);
  assert.equal(isProtected(path.join(f.bin, 'RTX40MFG-UI.ini')), true);
  assert.equal(isProtected(receipt), true);
  // Clean up corrupt receipt and verify normal conflict-free install/restore preserves unrelated file.
  fs.rmSync(path.dirname(receipt), { recursive: true, force: true });
  await f.configure({ mfgMode: 'x3' });
  assert.equal(digest(unrelated, 'sha256'), unrelatedHash);
  await apply.restore(f.dir);
  assert.equal(digest(unrelated, 'sha256'), unrelatedHash);
  // If RTXManager later drops a model receipt over an existing normal install, restore cleans only NeuralFrame's loader.
  await f.configure({ mfgMode: 'x3' });
  const control = path.join(f.bin, 'RTXMFG-Universal.json');
  const rtxControl = fs.readFileSync(control, 'utf8');
  const owner = path.join(f.bin, '.rtx-fg-nr/ownership.json');
  const model = writeNr(path.join(f.bin, 'nvngx_dlssnr.dll'));
  fs.mkdirSync(path.dirname(owner), { recursive: true });
  fs.writeFileSync(owner, '{}');
  await apply.restore(f.dir);
  assert.equal(fs.existsSync(path.join(f.bin, 'version.dll')), false);
  assert.equal(fs.readFileSync(control, 'utf8'), rtxControl);
  assert.equal(fs.existsSync(model), true);
  assert.equal(fs.existsSync(owner), true);
  assert.equal(digest(unrelated, 'sha256'), unrelatedHash);
});

function linkLegacyControlOnly(f, { proxy, receipt, control, proxyHash = digest(proxy, 'sha256') }) {
  const backupPrefix = 'originals/' + crypto.randomUUID();
  const exe = path.join(f.bin, 'Client-Win64-Shipping.exe');
  const controlRel = path.relative(f.dir, control);
  const replaced = [
    { rel: controlRel, kind: 'config', originalSha256: writeBackupFile(f.dir, backupPrefix, control, controlRel) }
  ];
  const manifest = {
    version: 1,
    backupPrefix,
    date: new Date().toISOString(),
    route: 'wuwa-proxy',
    game: { dir: f.dir, exe: path.relative(f.dir, exe), api: 'dxgi' },
    added: [],
    replaced,
    addedDirs: [],
    reshade: { installedByUs: false, file: null, filesAdded: [] },
    mfgLoader: { version: mfg.MFG_UNLOCKERS.asiPlugin.version, packageId: null, sha256: proxyHash },
    rtxControlHash: digest(control, 'sha256')
  };
  const manifestPath = path.join(f.dir, '_DLSS5_Backup/manifest.json');
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return manifest;
}

test('legacy control-only linkage allows control reconfigure and exact byte restore without touching proxy or receipt (with and without official index)', async t => {
  for (const missingIndex of [false, true]) {
    const f = fixture(t);
    if (missingIndex) fs.unlinkSync(path.join(f.root, 'LocalGameResources.json'));
    const proxy = path.join(f.bin, 'version.dll');
    const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
    const control = path.join(f.bin, 'RTXMFG-Universal.json');
    const ui = path.join(f.bin, 'RTX40MFG-UI.ini');
    fs.copyFileSync(f.src, proxy);
    const originalControl = '{"followGame":false,"mode":"fixed","multiplier":4,"custom":1}';
    fs.writeFileSync(control, originalControl);
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    const originalReceipt = JSON.stringify({ backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }, null, 2);
    fs.writeFileSync(receipt, originalReceipt);
    const originalUi = '[Diagnostics]\nLogging=0\n';
    fs.writeFileSync(ui, originalUi);
    linkLegacyControlOnly(f, { proxy, receipt, control });
    const next = selectedEngine(t, f);
    const modelSource = writeNr(path.join(path.dirname(f.src), 'streamline/nvngx_dlssnr.dll'));
    const modelId = 'custom-' + digest(modelSource, 'sha256').slice(0, 12);

    // Forbidden expansions stay blocked with zero writes.
    const beforeBlocked = snapshotTree(f.dir);
    await assert.rejects(f.configure({ mfgPackageId: next.packageId, mfgMode: 'x2' }), /RTXMFG-Universal\.json/);
    await assert.rejects(f.configure({ mfgAdvanced: { diagnosticLogging: true } }), /RTX40MFG-UI\.ini/);
    await assert.rejects(f.configure({ neuralMode: 'latest_compatible', neuralModelId: modelId, gpuName: 'NVIDIA GeForce RTX 4070 Laptop GPU' }), /nvngx_dlssnr\.dll/);
    assert.deepEqual(snapshotTree(f.dir), beforeBlocked);

    // Control reconfigure works via preview + confirm and leaves proxy/receipt/UI untouched.
    const req = { kind: 'enhanced', config: { mfgMode: 'x2' } };
    const work = () => f.configure(req.config);
    const { preview: plan } = await f.review.run(f.dir, req, work);
    assert.deepEqual(plan.rows.filter(r => r.action !== 'keep').map(r => path.basename(r.rel)), ['RTXMFG-Universal.json']);
    await f.review.run(f.dir, req, work, plan.token);
    assert.deepEqual(JSON.parse(fs.readFileSync(control, 'utf8')), { ...JSON.parse(originalControl), multiplier: 2 });
    assert.equal(digest(proxy, 'sha256'), f.srcHash);
    assert.equal(fs.readFileSync(receipt, 'utf8'), originalReceipt);
    assert.equal(fs.readFileSync(ui, 'utf8'), originalUi);

    // Direct control reconfigure also works.
    await f.configure({ mfgMode: 'x3' });
    assert.equal(JSON.parse(fs.readFileSync(control, 'utf8')).multiplier, 3);

    // Reviewed restore restores control byte-for-byte without touching proxy/receipt/UI.
    const restoreWork = () => apply.restore(f.dir);
    const removal = await f.review.run(f.dir, { kind: 'restore' }, restoreWork);
    assert.deepEqual(removal.preview.rows.filter(r => r.action !== 'keep').map(r => path.basename(r.rel)), ['RTXMFG-Universal.json']);
    await f.review.run(f.dir, { kind: 'restore' }, restoreWork, removal.preview.token);
    assert.equal(fs.readFileSync(control, 'utf8'), originalControl);
    assert.equal(digest(proxy, 'sha256'), f.srcHash);
    assert.equal(fs.readFileSync(receipt, 'utf8'), originalReceipt);
    assert.equal(fs.readFileSync(ui, 'utf8'), originalUi);
    assert.equal(require('../src/core/backend-manager').readManifest(f.dir), null);
  }
});

test('legacy control-only rejects external edits, bad backups, and wrong target without overwriting', async t => {
  const f = fixture(t);
  const proxy = path.join(f.bin, 'version.dll');
  const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
  const control = path.join(f.bin, 'RTXMFG-Universal.json');
  fs.copyFileSync(f.src, proxy);
  const originalControl = '{"followGame":false,"mode":"fixed","multiplier":4}';
  fs.writeFileSync(control, originalControl);
  fs.mkdirSync(path.dirname(receipt), { recursive: true });
  fs.writeFileSync(receipt, JSON.stringify({ backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }, null, 2));
  const manifest = linkLegacyControlOnly(f, { proxy, receipt, control });

  // External edit to control file blocks direct, preview, and preserves file on restore.
  const externalControl = '{"followGame":false,"mode":"fixed","multiplier":5,"external":true}';
  fs.writeFileSync(control, externalControl);
  let before = snapshotTree(f.dir);
  await assert.rejects(f.configure({ mfgMode: 'x2' }), /RTXMFG-Universal\.json 已被外部工具修改/);
  await assert.rejects(f.review.run(f.dir, { kind: 'enhanced', config: { mfgMode: 'x2' } }, () => f.configure({ mfgMode: 'x2' })), /RTXMFG-Universal\.json 已被外部工具修改/);
  assert.deepEqual(snapshotTree(f.dir), before);
  await apply.restore(f.dir);
  assert.equal(fs.readFileSync(control, 'utf8'), externalControl);

  // Missing backup disqualifies control-only linkage.
  fs.writeFileSync(control, originalControl);
  fs.mkdirSync(path.join(f.dir, '_DLSS5_Backup'), { recursive: true });
  fs.writeFileSync(path.join(f.dir, '_DLSS5_Backup/manifest.json'), JSON.stringify(manifest, null, 2));
  const backupFile = apply.originalPath(f.dir, manifest, manifest.replaced[0].rel);
  fs.unlinkSync(backupFile);
  before = snapshotTree(f.dir);
  await assert.rejects(f.configure({ mfgMode: 'x2' }), /RTXManager/);
  assert.deepEqual(snapshotTree(f.dir), before);
});

test('legacy rtxProxySwap rejects external RTXMFG-Universal.json edits on direct, preview, and confirm while restore keeps external change', async t => {
  const f = fixture(t);
  const proxy = path.join(f.bin, 'version.dll');
  const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
  const control = path.join(f.bin, 'RTXMFG-Universal.json');
  fs.copyFileSync(f.src, proxy);
  const initialControl = '{"followGame":false,"mode":"fixed","multiplier":4,"keep":1}';
  fs.writeFileSync(control, initialControl);
  fs.mkdirSync(path.dirname(receipt), { recursive: true });
  const initialReceipt = JSON.stringify({ backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }, null, 2);
  fs.writeFileSync(receipt, initialReceipt);
  linkLegacyProxy(f, { proxy, receipt, control });

  // Preview before external edit -> external edit -> confirm must reject.
  const req = { kind: 'enhanced', config: { mfgMode: 'x2' } };
  const work = () => f.configure(req.config);
  const { preview: plan } = await f.review.run(f.dir, req, work);
  const externalControl = '{"followGame":false,"mode":"fixed","multiplier":6,"externalEdit":true}';
  fs.writeFileSync(control, externalControl);
  const afterExternal = snapshotTree(f.dir);
  await assert.rejects(f.review.run(f.dir, req, work, plan.token), /RTXMFG-Universal\.json 已被外部工具修改/);
  await assert.rejects(f.review.run(f.dir, req, work), /RTXMFG-Universal\.json 已被外部工具修改/);
  await assert.rejects(f.configure({ mfgMode: 'x2' }), /RTXMFG-Universal\.json 已被外部工具修改/);
  assert.deepEqual(snapshotTree(f.dir), afterExternal);

  // Restore keeps externally modified control while restoring proxy & receipt.
  await apply.restore(f.dir);
  assert.equal(fs.readFileSync(control, 'utf8'), externalControl);
  assert.equal(digest(proxy, 'sha256'), f.srcHash);
  assert.equal(fs.readFileSync(receipt, 'utf8'), initialReceipt);
});

test('dual external receipts preserve exact restore for valid legacy model and control-only combinations', async t => {
  // Case A: valid rtxModelSwap + valid proxyControlOnly (no rtxProxySwap) -> restores model, owner, and control; preserves proxy/receipt/UI
  {
    const f = externalNr(t, { link: false });
    const proxy = path.join(f.bin, 'version.dll');
    const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
    const ui = path.join(f.bin, 'RTX40MFG-UI.ini');
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    const engineReceipt = JSON.stringify({ backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }, null, 2);
    fs.writeFileSync(receipt, engineReceipt);
    fs.writeFileSync(ui, '[Diagnostics]\nLogging=0\n');
    const modelManifest = linkLegacyModel(f, { withControl: true });
    modelManifest.mfgLoader = { version: mfg.MFG_UNLOCKERS.asiPlugin.version, packageId: null, sha256: f.srcHash };
    fs.writeFileSync(path.join(f.dir, '_DLSS5_Backup/manifest.json'), JSON.stringify(modelManifest, null, 2));

    const next = selectedEngine(t, f);
    await assert.rejects(f.configure({ mfgPackageId: next.packageId }), /RTXMFG-Universal\.json/);
    await f.configure({ mfgMode: 'x2' });
    assert.equal(JSON.parse(fs.readFileSync(f.control, 'utf8')).multiplier, 2);
    await apply.restore(f.dir);
    assert.equal(digest(f.model, 'sha256'), f.modelHash);
    assert.equal(fs.readFileSync(f.owner, 'utf8'), f.originalReceipt);
    assert.equal(fs.readFileSync(f.control, 'utf8'), f.originalControl);
    assert.equal(digest(proxy, 'sha256'), f.srcHash);
    assert.equal(fs.readFileSync(receipt, 'utf8'), engineReceipt);
    assert.equal(fs.readFileSync(ui, 'utf8'), '[Diagnostics]\nLogging=0\n');
  }
  // Case B: valid rtxModelSwap (no rtxProxySwap, no proxyControlOnly) + unrelated external engine receipt -> restores model & owner; preserves proxy/receipt/UI/control
  {
    const f = externalNr(t, { link: true });
    const proxy = path.join(f.bin, 'version.dll');
    const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
    const ui = path.join(f.bin, 'RTX40MFG-UI.ini');
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    const engineReceipt = JSON.stringify({ backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }, null, 2);
    fs.writeFileSync(receipt, engineReceipt);
    fs.writeFileSync(ui, '[Diagnostics]\nLogging=0\n');
    // Simulate a prior switched model so we verify exact restoration of model & ownership.
    const manifestPath = path.join(f.dir, '_DLSS5_Backup/manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    fs.copyFileSync(f.compatible, f.model);
    const updatedOwner = JSON.stringify({ ...f.record, installed: f.nextHash, previous: f.modelHash }, null, 2);
    fs.writeFileSync(f.owner, updatedOwner);
    manifest.rtxModelSwap = { ...manifest.rtxModelSwap, modelAfter: f.nextHash, receiptAfter: digest(f.owner, 'sha256') };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    await apply.restore(f.dir);
    assert.equal(digest(f.model, 'sha256'), f.modelHash);
    assert.equal(fs.readFileSync(f.owner, 'utf8'), f.originalReceipt);
    assert.equal(fs.readFileSync(f.control, 'utf8'), f.originalControl);
    assert.equal(digest(proxy, 'sha256'), f.srcHash);
    assert.equal(fs.readFileSync(receipt, 'utf8'), engineReceipt);
    assert.equal(fs.readFileSync(ui, 'utf8'), '[Diagnostics]\nLogging=0\n');
  }
});

test('legacy rtxModelSwap rejects external RTXMFG-Universal.json edits and missing control hash without overwriting', async t => {
  const f = externalNr(t, { link: true });
  // No engine receipt exists — protection must not depend on engine.present.
  const externalControl = '{"followGame":false,"mode":"fixed","multiplier":6,"externalModelEdit":true}';
  fs.writeFileSync(f.control, externalControl);
  let before = snapshotTree(f.dir);
  await assert.rejects(f.configure({ mfgMode: 'x2' }), /RTXMFG-Universal\.json 已被外部工具修改/);
  await assert.rejects(f.review.run(f.dir, { kind: 'enhanced', config: { mfgMode: 'x2' } }, () => f.configure({ mfgMode: 'x2' })), /RTXMFG-Universal\.json 已被外部工具修改/);
  assert.deepEqual(snapshotTree(f.dir), before);
  await apply.restore(f.dir);
  assert.equal(fs.readFileSync(f.control, 'utf8'), externalControl);
  assert.equal(digest(f.model, 'sha256'), f.modelHash);
  assert.equal(fs.readFileSync(f.owner, 'utf8'), f.originalReceipt);

  // Missing rtxControlHash on an existing RTXManager-owned control file must not allow silent overwrite.
  const manifest = linkLegacyModel(f, { withControl: true });
  delete manifest.rtxControlHash;
  fs.writeFileSync(path.join(f.dir, '_DLSS5_Backup/manifest.json'), JSON.stringify(manifest, null, 2));
  before = snapshotTree(f.dir);
  await assert.rejects(f.configure({ mfgMode: 'x2' }), /缺少归属摘要/);
  assert.deepEqual(snapshotTree(f.dir), before);
});

test('externally deleted paired receipt after legacy rtxModelSwap or rtxProxySwap rejects configure before any write', async t => {
  // Model receipt deleted after legacy rtxModelSwap.
  {
    const f = externalNr(t, { link: true });
    fs.unlinkSync(f.owner);
    const before = snapshotTree(f.dir);
    await assert.rejects(f.configure({ mfgMode: 'x2' }), /归属记录已变化/);
    await assert.rejects(f.review.run(f.dir, { kind: 'enhanced', config: { mfgMode: 'x2' } }, () => f.configure({ mfgMode: 'x2' })), /归属记录已变化/);
    assert.deepEqual(snapshotTree(f.dir), before);
    // Restore stays safe and does not overwrite existing files or recreate deleted receipt.
    await apply.restore(f.dir);
    assert.equal(fs.existsSync(f.owner), false);
    assert.equal(digest(f.model, 'sha256'), f.modelHash);
    assert.equal(fs.readFileSync(f.control, 'utf8'), f.originalControl);
  }
  // Engine receipt deleted after legacy rtxProxySwap.
  {
    const f = fixture(t);
    const proxy = path.join(f.bin, 'version.dll');
    const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
    const control = path.join(f.bin, 'RTXMFG-Universal.json');
    fs.copyFileSync(f.src, proxy);
    fs.writeFileSync(control, '{"followGame":false,"mode":"fixed","multiplier":4}');
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    fs.writeFileSync(receipt, JSON.stringify({ backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }));
    linkLegacyProxy(f, { proxy, receipt, control });
    fs.unlinkSync(receipt);
    const before = snapshotTree(f.dir);
    await assert.rejects(f.configure({ mfgMode: 'x2' }), /归属记录已变化/);
    await assert.rejects(f.review.run(f.dir, { kind: 'enhanced', config: { mfgMode: 'x2' } }, () => f.configure({ mfgMode: 'x2' })), /归属记录已变化/);
    assert.deepEqual(snapshotTree(f.dir), before);
    await apply.restore(f.dir);
    assert.equal(fs.existsSync(receipt), false);
    assert.equal(digest(proxy, 'sha256'), f.srcHash);
    assert.equal(fs.readFileSync(control, 'utf8'), '{"followGame":false,"mode":"fixed","multiplier":4}');
  }
});

test('engine receipt validates schema=3 and explicit absolute game_exe while remaining compatible without them', async t => {
  const f = fixture(t);
  const proxy = path.join(f.bin, 'version.dll');
  const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
  const control = path.join(f.bin, 'RTXMFG-Universal.json');
  const exe = path.join(f.bin, 'Client-Win64-Shipping.exe');
  fs.copyFileSync(f.src, proxy);
  const originalControl = '{"followGame":false,"mode":"fixed","multiplier":4}';
  fs.writeFileSync(control, originalControl);
  fs.mkdirSync(path.dirname(receipt), { recursive: true });
  linkLegacyControlOnly(f, { proxy, receipt, control });

  // Valid schema=3 and matching absolute game_exe works.
  fs.writeFileSync(receipt, JSON.stringify({ schema: 3, game_exe: exe, backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }));
  await f.configure({ mfgMode: 'x2' });
  assert.equal(JSON.parse(fs.readFileSync(control, 'utf8')).multiplier, 2);

  // Cross-game game_exe must be rejected with zero writes.
  fs.writeFileSync(receipt, JSON.stringify({ schema: 3, game_exe: path.join(path.dirname(f.dir), 'OtherGame/Client-Win64-Shipping.exe'), backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }));
  let before = snapshotTree(f.dir);
  await assert.rejects(f.configure({ mfgMode: 'x3' }), /格式版本或目标游戏路径/);
  await assert.rejects(f.review.run(f.dir, { kind: 'enhanced', config: { mfgMode: 'x3' } }, () => f.configure({ mfgMode: 'x3' })), /格式版本或目标游戏路径/);
  assert.deepEqual(snapshotTree(f.dir), before);

  // Unknown schema values must be rejected with zero writes.
  for (const badSchema of [2, 4, '3', null]) {
    fs.writeFileSync(receipt, JSON.stringify({ schema: badSchema, game_exe: exe, backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }));
    before = snapshotTree(f.dir);
    await assert.rejects(f.configure({ mfgMode: 'x3' }), /格式版本或目标游戏路径/);
    assert.deepEqual(snapshotTree(f.dir), before);
  }

  // Restore historical receipt without schema or game_exe -> still compatible and restores control byte-for-byte.
  fs.writeFileSync(receipt, JSON.stringify({ backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }));
  await apply.restore(f.dir);
  assert.equal(fs.readFileSync(control, 'utf8'), originalControl);
});

test('legacy control-only with added control allows own config reconfigure and exact delete on restore, but keeps externally changed file', async t => {
  for (const missingIndex of [false, true]) {
    const f = fixture(t);
    if (missingIndex) fs.unlinkSync(path.join(f.root, 'LocalGameResources.json'));
    const proxy = path.join(f.bin, 'version.dll');
    const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
    const control = path.join(f.bin, 'RTXMFG-Universal.json');
    const ui = path.join(f.bin, 'RTX40MFG-UI.ini');
    const exe = path.join(f.bin, 'Client-Win64-Shipping.exe');
    fs.copyFileSync(f.src, proxy);
    fs.writeFileSync(control, '{"followGame":false,"mode":"fixed","multiplier":4}');
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    const engineReceipt = JSON.stringify({ schema: 3, game_exe: exe, backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } });
    fs.writeFileSync(receipt, engineReceipt);
    fs.writeFileSync(ui, '[Diagnostics]\nLogging=0\n');
    const manifestPath = path.join(f.dir, '_DLSS5_Backup/manifest.json');
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify({
      version: 1,
      backupPrefix: 'originals/' + crypto.randomUUID(),
      date: new Date().toISOString(),
      route: 'wuwa-proxy',
      game: { dir: f.dir, exe: path.relative(f.dir, exe), api: 'dxgi' },
      added: [path.relative(f.dir, control)],
      replaced: [],
      addedDirs: [],
      reshade: { installedByUs: false, file: null, filesAdded: [] },
      mfgLoader: { version: mfg.MFG_UNLOCKERS.asiPlugin.version, packageId: null, sha256: f.srcHash },
      rtxControlHash: digest(control, 'sha256')
    }, null, 2));

    // Proxy/UI/model expansion stays blocked.
    const next = selectedEngine(t, f);
    const modelSource = writeNr(path.join(path.dirname(f.src), 'streamline/nvngx_dlssnr.dll'));
    const modelId = 'custom-' + digest(modelSource, 'sha256').slice(0, 12);
    const beforeBlocked = snapshotTree(f.dir);
    await assert.rejects(f.configure({ mfgPackageId: next.packageId }), /RTXMFG-Universal\.json/);
    await assert.rejects(f.configure({ mfgAdvanced: { diagnosticLogging: true } }), /RTX40MFG-UI\.ini/);
    await assert.rejects(f.configure({ neuralMode: 'latest_compatible', neuralModelId: modelId, gpuName: 'NVIDIA GeForce RTX 4070 Laptop GPU' }), /nvngx_dlssnr\.dll/);
    assert.deepEqual(snapshotTree(f.dir), beforeBlocked);

    // Reconfigure works via preview + confirm without touching proxy/receipt/UI.
    const req = { kind: 'enhanced', config: { mfgMode: 'x2' } };
    const work = () => f.configure(req.config);
    const { preview: plan } = await f.review.run(f.dir, req, work);
    assert.deepEqual(plan.rows.filter(r => r.action !== 'keep').map(r => path.basename(r.rel)), ['RTXMFG-Universal.json']);
    await f.review.run(f.dir, req, work, plan.token);
    assert.equal(JSON.parse(fs.readFileSync(control, 'utf8')).multiplier, 2);
    assert.equal(digest(proxy, 'sha256'), f.srcHash);
    assert.equal(fs.readFileSync(receipt, 'utf8'), engineReceipt);

    // Unmodified owned control is deleted on previewed restore.
    const restoreWork = () => apply.restore(f.dir);
    const removal = await f.review.run(f.dir, { kind: 'restore' }, restoreWork);
    assert.deepEqual(removal.preview.rows.filter(r => r.action !== 'keep').map(r => [path.basename(r.rel), r.action]), [['RTXMFG-Universal.json', 'remove']]);
    await f.review.run(f.dir, { kind: 'restore' }, restoreWork, removal.preview.token);
    assert.equal(fs.existsSync(control), false);
    assert.equal(digest(proxy, 'sha256'), f.srcHash);
    assert.equal(fs.readFileSync(receipt, 'utf8'), engineReceipt);
    assert.equal(fs.readFileSync(ui, 'utf8'), '[Diagnostics]\nLogging=0\n');
  }

  // Externally modified added control cannot be overwritten or deleted.
  {
    const f = fixture(t);
    const proxy = path.join(f.bin, 'version.dll');
    const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
    const control = path.join(f.bin, 'RTXMFG-Universal.json');
    const exe = path.join(f.bin, 'Client-Win64-Shipping.exe');
    fs.copyFileSync(f.src, proxy);
    fs.writeFileSync(control, '{"followGame":false,"mode":"fixed","multiplier":4}');
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    fs.writeFileSync(receipt, JSON.stringify({ schema: 3, game_exe: exe, backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }));
    const manifestPath = path.join(f.dir, '_DLSS5_Backup/manifest.json');
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify({
      version: 1,
      backupPrefix: 'originals/' + crypto.randomUUID(),
      route: 'wuwa-proxy',
      game: { dir: f.dir, exe: path.relative(f.dir, exe), api: 'dxgi' },
      added: [path.relative(f.dir, control)],
      replaced: [],
      addedDirs: [],
      reshade: { installedByUs: false, file: null, filesAdded: [] },
      mfgLoader: { version: mfg.MFG_UNLOCKERS.asiPlugin.version, packageId: null, sha256: f.srcHash },
      rtxControlHash: digest(control, 'sha256')
    }, null, 2));
    const edited = '{"followGame":false,"mode":"fixed","multiplier":5,"userEdit":true}';
    fs.writeFileSync(control, edited);
    const before = snapshotTree(f.dir);
    await assert.rejects(f.configure({ mfgMode: 'x2' }), /RTXMFG-Universal\.json 已被外部工具修改/);
    assert.deepEqual(snapshotTree(f.dir), before);
    await apply.restore(f.dir);
    assert.equal(fs.readFileSync(control, 'utf8'), edited);
  }
});

test('async prep mutations during requirePayload or engine resolution abort before write and preserve external files and manifest', async t => {
  const cases = [
    ...['.rtx-fg-v3', '.rtx-fg-nr'].map(folder => ({
      name: 'receipt directory replaced with a regular file during requirePayload ' + folder,
      setup(t) {
        const f = fixture(t);
        return {
          f,
          config: { mfgMode: 'x3' },
          mutate() { fs.writeFileSync(path.join(f.bin, folder), 'external file'); }
        };
      }
    })),
    {
      name: 'recognized version.dll without receipt gets matching install.json during requirePayload',
      setup(t) {
        const f = fixture(t);
        const proxy = path.join(f.bin, 'version.dll');
        fs.copyFileSync(f.src, proxy);
        const next = selectedEngine(t, f);
        return {
          f,
          config: { mfgPackageId: next.packageId, mfgMode: 'x3' },
          mutate() {
            const receipt = path.join(f.bin, '.rtx-fg-v3/install.json');
            fs.mkdirSync(path.dirname(receipt), { recursive: true });
            fs.writeFileSync(receipt, JSON.stringify({ backend: 'rtx40mfg', proxy: 'version.dll', hashes: { 'version.dll': f.srcHash } }));
          }
        };
      }
    },
    {
      name: 'new model install gets nvngx_dlssnr.dll and ownership.json during requirePayload',
      setup(t) {
        const f = fixture(t);
        const source = writeNr(path.join(path.dirname(f.src), 'streamline/nvngx_dlssnr.dll'));
        const modelId = 'custom-' + digest(source, 'sha256').slice(0, 12);
        return {
          f,
          config: { neuralMode: 'latest_compatible', neuralModelId: modelId, mfgMode: 'x3', gpuName: 'NVIDIA GeForce RTX 4070 Laptop GPU' },
          mutate() {
            const model = path.join(f.bin, 'nvngx_dlssnr.dll');
            const owner = path.join(f.bin, '.rtx-fg-nr/ownership.json');
            fs.copyFileSync(source, model);
            fs.mkdirSync(path.dirname(owner), { recursive: true });
            fs.writeFileSync(owner, JSON.stringify({
              schema: 1,
              game: path.join(f.bin, 'Client-Win64-Shipping.exe'),
              directory: f.bin,
              installed: digest(model, 'sha256'),
              previous: null,
              original: null
            }));
          }
        };
      }
    },
    {
      name: 'legacy rtxModelSwap gets RTXMFG-Universal.json edited during requirePayload',
      setup(t) {
        const f = externalNr(t, { link: true });
        return {
          f,
          config: f.config,
          mutate() {
            fs.writeFileSync(f.control, JSON.stringify({ ...JSON.parse(f.originalControl), multiplier: 6, externalRace: true }));
          }
        };
      }
    },
    {
      name: 'clean install gets external version.dll during requirePayload',
      setup(t) {
        const f = fixture(t);
        return {
          f,
          config: { mfgMode: 'x3' },
          mutate() {
            fs.writeFileSync(path.join(f.bin, 'version.dll'), 'external loader');
          }
        };
      }
    },
    {
      name: 'clean install gets external version.dll during engine resolution',
      setup(t) {
        const f = fixture(t);
        const engines = require('../src/core/engine-packages');
        const origResolve = engines.resolve;
        let injected = false;
        t.mock.method(engines, 'resolve', async (options) => {
          const resolved = await origResolve(options);
          if (!injected) {
            injected = true;
            fs.writeFileSync(path.join(f.bin, 'version.dll'), 'external loader during resolve');
            afterResolveMutation = snapshotTree(f.dir);
          }
          return resolved;
        });
        let afterResolveMutation = null;
        return {
          f,
          config: { mfgMode: 'x3' },
          mutate: null,
          getSnapshot: () => afterResolveMutation
        };
      }
    }
  ];

  for (const item of cases) {
    await t.test(item.name, async (st) => {
      const { f, config, mutate, getSnapshot } = item.setup(st);
      const manifestPath = path.join(f.dir, '_DLSS5_Backup/manifest.json');
      const manifestBefore = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, 'utf8') : null;
      let afterMutation = null;
      const requirePayload = async () => {
        if (mutate) {
          mutate();
          afterMutation = snapshotTree(f.dir);
        }
      };
      await assert.rejects(f.configure({ ...config, requirePayload }), /准备期间已变化|请重新预览/);
      const expected = getSnapshot ? getSnapshot() : afterMutation;
      assert.ok(expected, 'expected post-mutation snapshot');
      assert.deepEqual(snapshotTree(f.dir), expected);
      const manifestAfter = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, 'utf8') : null;
      assert.equal(manifestAfter, manifestBefore);
      if (!mutate) assert.equal(fs.readFileSync(path.join(f.bin, 'version.dll'), 'utf8'), 'external loader during resolve');
    });
  }
});
