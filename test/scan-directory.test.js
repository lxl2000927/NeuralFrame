'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {scanGame} = require('../src/core/scan');
const {writePe} = require('./fixtures/pe');

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nf-scan-directory-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return root;
}

test('renderer, ASI and Xbox probes reuse the walk and ignore a large mixed asset list',async t=>{
  const root = temp(t);
  const content = path.join(root,'Content');
  fs.mkdirSync(content);
  writePe(path.join(content,'NotAGame.exe'),{text:'D3D12CreateDevice'});
  writePe(path.join(root,'Game.ExE'),{text:'D3D12CreateDevice'});
  writePe(path.join(root,'D3d12.DlL'),{text:'vkd3d vkGetInstanceProcAddr'});
  const plugin = writePe(path.join(root,'Plugin.aSi'),{version:'6.8.0.0',text:'Searching for add-ons'});
  const bytes = fs.readFileSync(plugin);
  bytes.write('ReShade',0x320,'utf16le');
  fs.writeFileSync(plugin,bytes);
  const real = fs.promises.readdir, sync = fs.readdirSync;
  let asyncRoot = 0, syncRoot = 0, contentLists = 0;
  const assets = Array.from({length:50000},(_,i)=>({name:'asset'+i+(i%2?'.OGG':'.dds'),isDirectory:()=>false,isFile:()=>true}));
  t.mock.method(fs.promises,'readdir',async(dir,opts)=>{
    if(dir===content) contentLists++;
    const files = await real(dir,opts);
    if(dir!==root) return files;
    asyncRoot++;
    return assets.concat(files);
  });
  t.mock.method(fs,'readdirSync',(dir,opts)=>{
    if(dir===content) contentLists++;
    if(dir===root) syncRoot++;
    return sync(dir,opts);
  });
  const result = await scanGame(root);
  assert.equal(result.chosen.name,'Game.ExE');
  assert.equal(result.chosen.api,'vulkan');
  assert.equal(result.reshade.file,'Plugin.aSi');
  assert.equal(asyncRoot,1);
  assert.equal(syncRoot,0);
  if (process.platform==='win32') assert.equal(contentLists,0);
  assert.deepEqual(result.exeCandidates.map(e=>e.name),['Game.ExE']);
});

test('a directory summary is per scan and still distinguishes installers from empty resource folders',async t=>{
  const root = temp(t);
  fs.writeFileSync(path.join(root,'Data.PART12'),'');
  assert.equal((await scanGame(root)).emptyReason,'no-exe');
  fs.writeFileSync(path.join(root,'SetUP.eXE'),'');
  assert.equal((await scanGame(root)).emptyReason,'installer');
  writePe(path.join(root,'MyGame.exe'),{text:'D3D11CreateDevice'});
  assert.equal((await scanGame(root)).chosen.apiLabel,'DirectX 11');
});
