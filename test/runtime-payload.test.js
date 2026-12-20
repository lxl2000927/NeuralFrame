'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto');
const {RuntimePayload,requiredPacks}=require('../src/core/runtime-payload');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
// The staging container may itself be gone: an empty one is removed as well.
const stagingLeftovers=r=>{const dir=path.join(r.root,'staging');return fs.existsSync(dir)?fs.readdirSync(dir):[];};
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'runtime-packs-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const src=path.join(root,'bootstrap');fs.mkdirSync(src);const bytes=Buffer.from('verified runtime bytes'),file={path:'runtime/plugin.dll',size:bytes.length,sha256:sha(bytes)},p={id:'test',name:'Test',component:'test',version:'1',bundled:true,files:[file],contentId:sha('test')};fs.mkdirSync(path.join(src,'runtime'));fs.writeFileSync(path.join(src,file.path),bytes);return{root,src,bytes,p,manifest:{schema:1,repository:'owner/repo',packs:[p]}};}
test('packaged notices retain the complete Lucide and Feather license and catalog notice paths', () => {
  const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
  const notices = read('THIRD_PARTY_NOTICES.md');
  assert.ok(require('../package.json').build.files.includes('THIRD_PARTY_NOTICES.md'));
  assert.ok(notices.includes(read('node_modules/lucide-react/LICENSE').trim()));
  const {packs} = require('../src/core/runtime-catalog.json');
  for (const id of ['feeder', 'renodx-nr', 'renodx-multipass', 'mfg-renodx', 'mfg-license']) {
    const pack = packs.find(p => p.id === id);
    assert.equal(pack.bundled, id === 'mfg-license');
    const paths = pack.files.filter(f => id.startsWith('renodx-')
      ? f.path.endsWith('/THIRD_PARTY_NOTICES.md') : f.path.includes('/licenses/'));
    assert.ok(paths.length, id);
    for (const file of paths) assert.ok(notices.includes('`' + file.path + '`'), file.path);
  }
});

test('runtime status rechecks missing files and redirected parents on the next listing', async t => {
  const f = fixture(t);
  const pack = {...f.p, bundled:false, size:4, sha256:sha('good'), url:'https://github.com/owner/repo/releases/download/1/a.zip'};
  const runtime = new RuntimePayload(path.join(f.root,'profile'), {bundledRoot:f.src, manifest:{...f.manifest,packs:[pack]}});
  await runtime.prepare([pack.id]);
  assert.equal(runtime.list()[0].downloaded, true);
  const parent = path.join(runtime.payloadDir, 'runtime');
  fs.renameSync(parent, parent + '-original');
  assert.equal(runtime.list()[0].downloaded, false);
  fs.symlinkSync(path.join(f.src,'runtime'),parent,'junction');
  assert.equal(runtime.list()[0].downloaded, false);
});

test('a catalog upgrade keeps unchanged packs visible and revalidates the stored copy before offline reuse',async t=>{
  const f=fixture(t),profile=path.join(f.root,'profile');
  const first={...f.p,bundled:false,size:4,sha256:sha('good'),url:'https://github.com/owner/repo/releases/download/1/a.zip'};
  const manifest={...f.manifest,packs:[first]};
  const prior=new RuntimePayload(profile,{manifest,bundledRoot:f.src});
  await prior.prepare([first.id]);
  const added={...f.p,id:'added',contentId:sha('added')};
  let attempts=0;
  const upgraded=new RuntimePayload(profile,{manifest:{...manifest,packs:[first,added]},fetcher:async()=>{attempts++;throw Error('offline');}});
  assert.notEqual(prior.payloadDir,upgraded.payloadDir);
  const status=()=>upgraded.list().find(p=>p.id===first.id);
  assert.equal(status().downloaded,false);
  assert.equal(status().stored,true);
  assert.equal(status().cacheRoot,upgraded.directory(first));
  await assert.rejects(upgraded.require([first.id]),err=>err.dependencies?.includes('runtime:test')&&err.downloads.length===0);
  const file=path.join(upgraded.directory(first),first.files[0].path);
  fs.writeFileSync(file,Buffer.alloc(f.bytes.length,42));
  await assert.rejects(upgraded.require([first.id]),err=>err.downloads?.length===1);
  assert(!fs.existsSync(path.join(upgraded.payloadDir,first.files[0].path)));
  fs.writeFileSync(file,'incomplete');
  assert.equal(status().stored,false);
  fs.writeFileSync(file,f.bytes);
  await upgraded.prepare([first.id]);
  assert.equal(attempts,0);
  await upgraded.require([first.id]);
  assert.equal(status().downloaded,true);
  assert.equal(status().cacheRoot,upgraded.payloadDir);
});
test('deleting one downloaded version removes its stored and published copies while preserving shared runtime files', async t => {
  const f = fixture(t);
  const specs = ['older','newer'].map(id => {
    const bytes = Buffer.from(id);
    const file = {path:'runtime/'+id+'.dll',size:bytes.length,sha256:sha(bytes)};
    fs.writeFileSync(path.join(f.src,file.path),bytes);
    return {...f.p,id,version:id,bundled:false,files:[...f.p.files,file],size:4,
      sha256:sha(id),contentId:sha(id),url:'https://github.com/owner/repo/releases/download/1/'+id+'.zip'};
  });
  const runtime = new RuntimePayload(path.join(f.root,'profile'),{bundledRoot:f.src,manifest:{...f.manifest,packs:specs}});
  const library = new (require('../src/core/component-library').ComponentLibrary)(runtime.userData);
  const manage = ids => require('../src/core/component-version-removal').manageVersions(library,runtime,{},ids);
  await runtime.prepare(['older','newer']);
  assert.equal((await manage()).versions.length,2);
  await manage(['runtime:older']);
  assert.equal(fs.existsSync(runtime.directory(specs[0])),false);
  assert.equal(fs.existsSync(path.join(runtime.payloadDir,'runtime/older.dll')),false);
  assert.deepEqual(runtime.list().map(row=>row.downloaded),[false,true]);
  await runtime.require(['newer']);
  assert.deepEqual((await manage()).versions.map(v=>v.id),['runtime:newer']);
  await runtime.prepare(['older']);
  await runtime.require(['older','newer']);
});

test('MFG-only does not request neural model, SR or Streamline; off and restore need no packs',()=>{
 const ids=requiredPacks({kind:'enhanced',config:{mfgMode:'x4'},target:{api:'dxgi',apiLabel:'DirectX 12',bitness:64}});
 assert.deepEqual(ids,['localization','mfg-renodx','fg-baseline','reshade']);
 assert.deepEqual(requiredPacks({kind:'enhanced',config:{mfgMode:'x4',runtimeStack:'oct2026-310.9.16'}}),
   ['localization','mfg-renodx','fg-modern','reshade']);
 assert.deepEqual(requiredPacks({kind:'enhanced',config:{mfgMode:'off',neuralMode:'off'}}),[]);
 assert.deepEqual(requiredPacks({kind:'restore'}),[]);
 assert.deepEqual(requiredPacks({kind:'enhanced',config:{mfgMode:'x3'},target:{bitness:32}}),[]);
 assert.deepEqual(requiredPacks({kind:'enhanced',config:{mfgMode:'x3'},scan:{chosen:{api:'dxgi',apiLabel:'DirectX 11',bitness:64}}}),[]);
 assert.deepEqual(requiredPacks({kind:'enhanced',config:{mfgMode:'x3'},target:{api:'dxgi',apiLabel:'DirectX 12'}}),[]);
});
test('route planner includes feeder bootstrap and supports custom model and OptiScaler',()=>{
 const request={kind:'enhanced',config:{neuralMode:'latest_compatible',runtimeStack:'oct2026-310.9.16'},customModel:true};
 const renodx=requiredPacks({...request,route:'renodx'});
 for (const pack of ['sr-modern','sl-baseline','renodx-multipass']) assert.ok(renodx.includes(pack),pack);
 assert.ok(!renodx.includes('sl-modern'));
 const ids=requiredPacks({...request,route:'feeder'});
 for(const id of ['sr-modern','feeder','sr-baseline','renodx-nr','reshade'])assert.ok(ids.includes(id),id);
 for(const id of ['sl-modern','sl-baseline','fg-modern','fg-baseline'])assert.ok(!ids.includes(id),id);
 const native=requiredPacks({...request,route:'native',scan:{dlssFiles:[{name:'nvngx_dlssd.dll'}]}});
 assert.deepEqual(native,['localization','sr-modern','renodx-nr','reshade']);
 const installed=requiredPacks({kind:'install',route:'native',scan:{dlssFiles:[{name:'nvngx_dlssg.dll'},{name:'nvngx_dlssd.dll'}]}});
 assert.deepEqual(installed,['localization','nr-3108','sr-baseline','renodx-nr','reshade']);
 const existingSl=requiredPacks({...request,route:'renodx',target:{bitness:64},scan:{streamlineFiles:[{name:'sl.interposer.dll',bitness:64}]}});
 for(const id of ['sl-baseline','sl-modern','feeder','fg-baseline','fg-modern'])assert.ok(!existingSl.includes(id),id);
 const switching=requiredPacks({kind:'install',route:'renodx',target:{bitness:64},scan:{install:{route:'native'},streamlineFiles:[{name:'sl.interposer.dll',bitness:64}]}});
 assert.ok(switching.includes('sl-baseline'));
 assert.ok(!ids.includes('nr-3108'));
 const opti=requiredPacks({kind:'enhanced',route:'optiscaler',config:{mfgMode:'x3'}});
 assert.ok(opti.includes('mfg-optiscaler-170')&&opti.includes('mfg-license'));
 assert.ok(!opti.includes('mfg-universal'),'OptiScaler keeps its separately adapted ASI engine');
 const mixed=requiredPacks({kind:'enhanced',route:'native',mfgRoute:'optiscaler',config:{mfgMode:'x3',neuralMode:'latest_compatible'}});
 assert.ok(mixed.includes('mfg-optiscaler-170')&&mixed.includes('mfg-license')&&mixed.includes('mfg-renodx')&&mixed.includes('renodx-nr'));
 assert.deepEqual(requiredPacks({kind:'install',route:'optiscaler'}),['localization','nr-3108']);
});

test('XeMFG requires only its standalone engine, notices and pinned Intel runtime', t => {
  for (const kind of ['install', 'enhanced']) {
    assert.deepEqual(requiredPacks({kind, route:'xemfg', config:{neuralMode:'latest_compatible',mfgMode:'x4'}}),
      ['mfg-universal', 'mfg-license', 'xemfg-intel']);
  }
  assert.deepEqual(requiredPacks({kind:'restore', route:'xemfg'}), []);
  assert.deepEqual(requiredPacks({kind:'install',route:'xemfg-optiscaler'}), ['mfg-universal','mfg-license']);
  assert.deepEqual(requiredPacks({kind:'enhanced',route:'xemfg-optiscaler',config:{graphics:{upgradeHost:true}}}), ['mfg-universal','mfg-license','xemfg-opti-host']);
  const {root} = fixture(t);
  const runtime = new RuntimePayload(root);
  const pack = runtime.pack('xemfg-intel');
  assert.equal(pack.url, 'https://github.com/intel/xess/releases/download/v3.0.2/XeSS_SDK_3.0.2.zip');
  assert.equal(sha(JSON.stringify(pack.files)), pack.contentId);
  assert.deepEqual(pack.files.map(f => f.archivePath).sort(), ['LICENSE.txt', 'bin/libxell.dll', 'bin/libxess_fg.dll', 'third-party-programs.txt']);
  for (const file of pack.files) assert.equal(file.path, 'enhanced/xemfg-intel/' + path.basename(file.archivePath));
  assert.equal(runtime.list().find(p => p.id === pack.id).compatibility.kind, 'route');
});

test('preserving or choosing a local engine does not prepare the new recommendation',()=>{
 const id='a'.repeat(64);
 assert.deepEqual(requiredPacks({route:'wuwa-proxy',config:{neuralMode:'off'}}),['mfg-universal','mfg-license']);
 assert.deepEqual(requiredPacks({route:'wuwa-proxy',reuseProxy:true,config:{neuralMode:'off'}}),[]);
 assert.deepEqual(requiredPacks({route:'wuwa-proxy',config:{neuralMode:'off',mfgPackageId:id}}),['mfg-license']);
 assert.deepEqual(requiredPacks({route:'wuwa-proxy',config:{neuralMode:'off',mfgPackageId:''}}),['mfg-universal','mfg-license']);
 const base={route:'encore',config:{neuralMode:'off'}};
 assert.deepEqual(requiredPacks(base),['encore','sl-modern','fg-modern']);
 assert.deepEqual(requiredPacks({...base,reuseProxy:true}),['sl-modern','fg-modern']);
 assert.deepEqual(requiredPacks({...base,config:{...base.config,encorePackageId:id}}),['sl-modern','fg-modern']);
 assert.deepEqual(requiredPacks({...base,config:{...base.config,encorePackageId:''}}),['encore','sl-modern','fg-modern']);
});
test('status and missing-dependency inspection never create cache or fetch',async t=>{const f=fixture(t);let fetches=0;const r=new RuntimePayload(path.join(f.root,'profile'),{manifest:f.manifest,bundledRoot:f.src,fetcher:()=>{fetches++;throw Error('unexpected');}});r.list();await assert.rejects(r.require(['test']),e=>e.dependencies[0]==='runtime:test');assert.equal(fetches,0);assert.equal(fs.existsSync(r.root),false);});
test('prepare is explicit, cache survives application restart and uses no network',async t=>{const f=fixture(t),options={manifest:f.manifest,bundledRoot:f.src,fetcher:()=>{throw Error('no network');}},r=new RuntimePayload(path.join(f.root,'profile'),options);await r.prepare(['test']);await r.require(['test']);fs.unlinkSync(path.join(f.src,f.p.files[0].path));const next=new RuntimePayload(r.userData,options);await next.prepare(['test']);await next.require(['test']);assert.equal(next.payloadDir,r.payloadDir);});
test('hash verification detects same-sized corruption and repairs from immutable store',async t=>{const f=fixture(t),r=new RuntimePayload(path.join(f.root,'profile'),{manifest:f.manifest,bundledRoot:f.src});await r.prepare(['test']);const file=path.join(r.payloadDir,f.p.files[0].path);fs.unlinkSync(file);fs.writeFileSync(file,Buffer.alloc(f.bytes.length,1));await assert.rejects(r.require(['test']));await r.prepare(['test']);assert.deepEqual(fs.readFileSync(file),f.bytes);});
test('a replacement runtime file cannot inherit the previous file hash proof at the same timestamp', async t=>{
  const f=fixture(t), cache=new RuntimePayload(path.join(f.root,'profile'),{manifest:f.manifest,bundledRoot:f.src});
  await cache.prepare(['test']);await cache.require(['test']);
  const target=path.join(cache.payloadDir,f.p.files[0].path);
  const before={plain:fs.statSync(target),bigint:fs.statSync(target,{bigint:true})};
  const replacement=path.join(path.dirname(target),'replacement.dll');
  fs.writeFileSync(replacement,Buffer.alloc(f.bytes.length,1));
  fs.unlinkSync(target);fs.renameSync(replacement,target);
  const lstat=fs.promises.lstat;
  t.mock.method(fs.promises,'lstat',async (file,options)=>{
    const stat=await lstat(file,options);
    if (file===target) {
      const original=options?.bigint ? before.bigint : before.plain;
      for (const key of ['mtimeMs','ctimeMs','mtimeNs','ctimeNs']) stat[key]=original[key];
    }
    return stat;
  });
  await assert.rejects(cache.require(['test']));
  await cache.prepare(['test']);assert.deepEqual(fs.readFileSync(target),f.bytes);
});
test('runtime cache repair tolerates a transient Windows file lock', {skip:process.platform!=='win32'}, async t=>{
  const f=fixture(t), cache=new RuntimePayload(path.join(f.root,'profile'),{manifest:f.manifest,bundledRoot:f.src});
  await cache.prepare(['test']);
  const target=path.join(cache.payloadDir,f.p.files[0].path);
  fs.unlinkSync(target);fs.writeFileSync(target,Buffer.alloc(f.bytes.length,1));
  const rename=fs.promises.rename;
  let busy=true;
  t.mock.method(fs.promises,'rename',async (from,to)=>{
    if (to===target && busy) {busy=false;throw Object.assign(Error('file in use'),{code:'EBUSY'});}
    return rename(from,to);
  });
  await cache.prepare(['test']);
  assert.equal(busy,false);
  assert.deepEqual(fs.readFileSync(target),f.bytes);
});
test('legacy library is reused by hash with locally retained licenses',async t=>{const f=fixture(t),profile=path.join(f.root,'profile'),id=sha('old'),dir=path.join(profile,'component-library-v1/packages',id);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'plugin.dll'),f.bytes);fs.unlinkSync(path.join(f.src,f.p.files[0].path));fs.writeFileSync(path.join(profile,'component-library-v1/catalog.json'),JSON.stringify({packages:[{id,files:[{rel:'plugin.dll',sha256:sha(f.bytes)}]}]}));const r=new RuntimePayload(profile,{manifest:f.manifest,bundledRoot:f.src,fetcher:()=>{throw Error('must reuse');}});await r.prepare(['test']);await r.require(['test']);});
test('a stale duplicate record cannot hide a verified local source and force another download', async t => {
  const f = fixture(t), profile = path.join(f.root,'profile'), id = sha('valid package');
  const dir = path.join(profile,'component-library-v1/packages',id);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'plugin.dll'),f.bytes);
  fs.writeFileSync(path.join(profile,'component-library-v1/catalog.json'),JSON.stringify({packages:[
    {id,files:[{rel:'plugin.dll',sha256:sha(f.bytes)}]},
    {id:sha('missing package'),files:[{rel:'plugin.dll',sha256:sha(f.bytes)}]}
  ]}));
  const legacy = path.join(profile,'neural-models');
  fs.mkdirSync(legacy);
  const corrupt = path.join(legacy,'old.dll');
  fs.writeFileSync(corrupt,Buffer.alloc(f.bytes.length,1));
  fs.writeFileSync(path.join(legacy,'index.json'),JSON.stringify([{filePath:corrupt,sha256:sha(f.bytes)}]));
  let fetches = 0;
  const pack = {...f.p,bundled:false,url:'https://github.com/owner/repo/releases/download/1/a.zip',size:4,sha256:sha('good')};
  const runtime = new RuntimePayload(profile,{manifest:{...f.manifest,packs:[pack]},fetcher:async()=>{
    fetches++; throw Error('verified local files should be reused');
  }});
  await runtime.prepare(['test']);
  await runtime.require(['test']);
  assert.equal(fetches,0);
  assert.deepEqual(fs.readFileSync(path.join(runtime.payloadDir,f.p.files[0].path)),f.bytes);
});
test('manifest rejects traversal and untrusted download URLs',t=>{const f=fixture(t);assert.throws(()=>new RuntimePayload(f.root,{manifest:{...f.manifest,packs:[{...f.p,files:[{...f.p.files[0],path:'../escape'}]}]}}));assert.throws(()=>new RuntimePayload(f.root,{manifest:{...f.manifest,packs:[{...f.p,bundled:false,url:'https://evil.example/file',size:10,sha256:sha('file')} ]}}));});
test('a second route reuses identical files across pack paths and a new catalog view', async t => {
  const f = fixture(t);
  const profile = path.join(f.root,'profile');
  const pack = {...f.p,bundled:false,url:'https://github.com/owner/repo/releases/download/1/a.zip',size:4,sha256:sha('good')};
  const options = {fetcher:() => assert.fail('unexpected network request'), bundledRoot:f.src};
  const first = new RuntimePayload(profile,{...options,manifest:{...f.manifest,packs:[pack]}});
  await first.prepare([pack.id]);
  fs.unlinkSync(path.join(f.src,pack.files[0].path));
  const renamed = {...pack,id:'second',contentId:sha('second'),files:[{...pack.files[0],path:'other/plugin.dll'}]};
  const missing = {...pack,id:'missing',name:'Different build',contentId:sha('missing'),
    files:[{...pack.files[0],path:'third/plugin.dll',sha256:sha(Buffer.alloc(f.bytes.length,1))}]};
  const next = new RuntimePayload(profile,{...options,manifest:{...f.manifest,packs:[pack,renamed,missing]}});
  await assert.rejects(next.require([pack.id,renamed.id,missing.id]), e => {
    assert.deepEqual(e.dependencies,['runtime:test','runtime:second','runtime:missing']);
    assert.deepEqual(e.downloads,[{name:missing.name,size:missing.size}]);
    return true;
  });
  assert.equal(fs.existsSync(next.payloadDir),false);
  await next.prepare([pack.id,renamed.id]);
  await next.require([renamed.id]);
  assert.deepEqual(fs.readFileSync(path.join(next.payloadDir,renamed.files[0].path)),f.bytes);
});
test('download mismatch and cancellation never activate files; staging is removed',async t=>{const f=fixture(t);const p={...f.p,bundled:false,url:'https://github.com/owner/repo/releases/download/1/a.zip',size:4,sha256:sha('good')},manifest={...f.manifest,packs:[p]};let r=new RuntimePayload(path.join(f.root,'bad'),{manifest,fetcher:async()=>new Response('bad!')});await assert.rejects(r.prepare(['test']),/SHA-256/);assert.equal(fs.existsSync(r.payloadDir),false);assert.deepEqual(stagingLeftovers(r),[]);
 r=new RuntimePayload(path.join(f.root,'cancel'),{manifest,fetcher:async(_url,{signal})=>new Promise((_resolve,reject)=>{signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true});setTimeout(()=>r.cancel(),10);})});const stopped=await r.prepare(['test']);assert.equal(stopped.cancelled,true);assert.equal(r.controller,null);assert.equal(fs.existsSync(r.payloadDir),false);assert.deepEqual(stagingLeftovers(r),[]);
});

test('cancelling cache verification does not activate the runtime and a retry still succeeds', async t => {
  for (const stage of ['staging', 'stored', 'view']) await t.test(stage, async t => {
    const f = fixture(t);
    const r = new RuntimePayload(path.join(f.root, 'profile'), {
      manifest: f.manifest, bundledRoot: f.src, fetcher: () => assert.fail('unexpected download')
    });
    const stored = r.directory(f.p);
    if (stage !== 'staging') {
      const file = path.join(stored, f.p.files[0].path);
      fs.mkdirSync(path.dirname(file), {recursive: true});
      fs.writeFileSync(file, f.bytes);
    }
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    const complete = r.complete.bind(r);
    const valid = r.valid.bind(r);
    let viewChecks = 0;
    const viewProbe = t.mock.method(r, 'valid', async (file, expected) => {
      const ready = await valid(file, expected);
      if (stage === 'view' && file === path.join(r.payloadDir, f.p.files[0].path) && ++viewChecks === 2) {
        entered.resolve();
        await resume.promise;
      }
      return ready;
    });
    const probe = t.mock.method(r, 'complete', async (base, pack) => {
      const ready = await complete(base, pack);
      if ((stage === 'stored' && base === stored) ||
          (stage === 'staging' && base.startsWith(path.join(r.root, 'staging') + path.sep))) {
        entered.resolve();
        await resume.promise;
      }
      return ready;
    });
    const preparing = r.prepare(['test']);
    await entered.promise;
    r.cancel();
    resume.resolve();
    const result = await preparing;
    assert.equal(result.cancelled, true);
    assert.equal(r.controller, null);
    assert.equal(fs.existsSync(r.payloadDir), false);
    assert.deepEqual(stagingLeftovers(r), []);
    if (stage === 'staging') assert.equal(fs.existsSync(stored), false);
    probe.mock.restore();
    viewProbe.mock.restore();
    assert.equal((await r.prepare(['test'])).ok, true);
    await r.require(['test']);
  });
});

test('a late cancellation reports the stopped operation while retaining already published cache bytes', async t => {
  for (const stage of ['publication', 'empty request']) await t.test(stage, async t => {
    const f = fixture(t), events = [];
    const r = new RuntimePayload(path.join(f.root, 'profile'), {
      manifest: f.manifest, bundledRoot: f.src, onProgress: event => events.push(event),
      fetcher: () => assert.fail('unexpected download')
    });
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    const target = path.join(r.payloadDir, f.p.files[0].path);
    const rename = fs.promises.rename;
    const candidates = r.localCandidates.bind(r);
    const probe = stage === 'publication'
      ? t.mock.method(fs.promises, 'rename', async (source, destination) => {
        const result = await rename(source, destination);
        if (destination === target) { entered.resolve(); await resume.promise; }
        return result;
      })
      : t.mock.method(r, 'localCandidates', async () => {
        const result = await candidates();
        entered.resolve(); await resume.promise;
        return result;
      });
    const ids = stage === 'publication' ? ['test'] : [];
    const preparing = r.prepare(ids);
    await entered.promise;
    r.cancel();
    resume.resolve();
    assert.equal((await preparing).cancelled, true);
    assert.equal(events.some(event => event.stage === 'ready'), false);
    assert.equal(r.controller, null);
    assert.deepEqual(stagingLeftovers(r), []);
    if (stage === 'publication') {
      assert.deepEqual(fs.readFileSync(target), f.bytes);
      await r.require(ids);
    } else assert.equal(fs.existsSync(r.payloadDir), false);
    probe.mock.restore();
    assert.equal((await r.prepare(ids)).ok, true);
  });
});
