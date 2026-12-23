import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {writePe} from './fixtures/pe.js';
import combined from '../src/core/combined-manager.js';
import backend from '../src/core/backend-manager.js';
import apply from '../src/core/apply.js';
import builds from '../src/core/sm86-builds.js';
import guards from '../src/core/install-guards.js';
import {inspect as inspectGraphics} from '../src/core/optional-graphics.js';

test('sm86 maintenance stays on the installed executable and can migrate to stock and restore',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nf-legacy-sm86-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const game=path.join(root,'Game');
  const exe=writePe(path.join(game,'Game.exe'),{bitness:64,text:'D3D12CreateDevice'});
  const other=writePe(path.join(game,'Other.exe'),{bitness:64,text:'D3D12CreateDevice'});
  const native=writePe(path.join(game,'nvngx_dlssg.dll'),{bitness:64,version:[3,7,0,0],text:'nvngx_dlssg.pdb'});
  const original=fs.readFileSync(native);
  t.mock.method(guards,'assertGameClosed',async()=>{});
  t.mock.method(guards,'queryNvidiaSmi',async()=>'NVIDIA GeForce RTX 4080, 590.00, 16384, 2048, 14336, 300, 330');
  await combined.detectHardwareEnvironment(true);
  // Use the catalog layouts with tiny test files. Exercise actual receipt, file
  // ownership, INI editing and restore code without distributing driver files.
  const payloadDir=path.join(root,'payload'),userDataDir=path.join(root,'profile');
  const stock='sm86-043-bugfix2-stock';
  const packs=new Map(['sm86',stock].map(id=>{
    const pack=builds.sm86Pack('sm86',id);
    const files=pack.files.map(item=>{
      const file=path.join(payloadDir,item.path);
      const bytes=Buffer.from(file.endsWith('.ini')?'[FrameGeneration]\r\nEngine=DLSS\r\n':item.path);
      fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.writeFileSync(file,bytes);
      return {...item,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
    });
    return [id,{...pack,files}];
  }));
  t.mock.method(builds,'sm86Pack',(route,id)=>{assert.equal(route,'sm86');assert.ok(packs.has(id));return packs.get(id);});
  const requested=[];
  const configure=(exePath,graphics)=>combined.applyCombinedConfiguration(game,{
    route:'sm86',exePath,graphics,apiOverride:'d3d12',userDataDir,payloadDir,
    requirePayload:async ({config})=>{requested.push(config.graphics.buildId);}
  });
  await assert.rejects(configure(exe,{buildId:'sm86'}),/仅供已安装/);
  // Recreate the 0.4.2 receipt written before the buildId field existed.
  await backend.install({gameDir:game,route:'sm86',exePath:exe,api:'dxgi',apiLabel:'DirectX 12',bitness:64,
    gpuName:'NVIDIA GeForce RTX 4080',target:{hasNativeDlssFg:true},userDataDir,payloadDir,graphics:{buildId:'sm86'}});
  const manifest=backend.readManifest(game);
  delete manifest.graphicsRoute.buildId;
  await apply.saveActiveManifest(game,manifest);
  await assert.rejects(configure(other,{buildId:'sm86'}),/仅供已安装/);
  await assert.rejects(configure(exe,{buildId:'sm86-043'}),/仅供已安装/);
  assert.deepEqual(requested,[]);
  assert.deepEqual(backend.readManifest(game),manifest);
  const inspect=()=>inspectGraphics(game,backend.readManifest(game),userDataDir);
  assert.equal(inspect().buildId,'sm86');
  assert.ok((await configure(exe,{multiplier:3})).ok);
  assert.equal(inspect().buildId,'sm86');
  assert.equal(inspect().multiplier,3);
  assert.ok((await configure(exe,{buildId:stock})).ok);
  assert.equal(inspect().buildId,stock);
  assert.equal(inspect().multiplier,3);
  await assert.rejects(configure(exe,{buildId:'sm86'}),/仅供已安装/);
  assert.deepEqual(requested,['sm86',stock]);
  await backend.restore(game);
  assert.equal(backend.readManifest(game),null);
  for (const rel of ['version.dll','dlssg_sm86.ini','dlssg_sm86/rr/nvngx_dlssd.dll'])
    assert.equal(fs.existsSync(path.join(game,rel)),false,rel);
  assert.deepEqual(fs.readFileSync(native),original);
});
