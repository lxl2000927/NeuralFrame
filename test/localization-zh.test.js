'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'..'),read=file=>fs.readFileSync(path.join(root,file),'utf8');
const ctx={window:{},console};vm.createContext(ctx);
for(const file of ['src/renderer/i18n.js','src/shared/feature-i18n.js','src/renderer/i18n-zh-complete.js','src/renderer/zh-cn-sections.js']) vm.runInContext(read(file),ctx);
test('Chinese root catalog covers every English key and preserves argument counts',()=>{
 for(const [key,en] of Object.entries(ctx.window.i18n.S.en)) {
  const zh=ctx.window.i18n.S.zh[key];assert.notEqual(zh,undefined,key);assert.equal(typeof zh,typeof en,key);
  if(typeof en==='function') assert.equal(zh.length,en.length,key);
 }
});
test('native translation placeholders preserve type, width, precision and order',()=>{
 const entries=JSON.parse(read('overlay/zh-cn-extra.json'));
 const specs=s=>[...s.matchAll(/%(?:%|[-+ #0]*(?:\*|\d+)?(?:\.(?:\*|\d*))?(?:hh|ll|I32|I64|[hlLjzt])?[diuoxXfFeEgGaAcspn])/g)].map(m=>m[0]).filter(s=>s!=='%%');
 for(const[en,zh]of Object.entries(entries)){assert.deepEqual(specs(en),specs(zh),en);assert.ok(!specs(zh).some(s=>s.endsWith('n')),en);}
});
test('Overlay dialog localization keeps button actions, file types and user paths intact',()=>{
 const zh=require('../src/shared/overlay-zh');
 const input={title:'Add a custom ReShade overlay',message:'Remove Custom name.addon64?',detail:'D:\\Custom Folder\\My File.exe\n\nYour original imported file is kept.',buttons:['Cancel','Remove'],defaultId:0,cancelId:0,filters:[{name:'ReShade native add-ons',extensions:['addon64','addon32']}]};
 const result=zh.dialog(input);
 assert.equal(result.title,'添加自定义 ReShade 叠加层');assert.equal(result.message,'移除 Custom name.addon64？');
 assert.deepEqual(result.buttons,['取消','移除']);assert.equal(result.defaultId,0);assert.equal(result.cancelId,0);
 assert.match(result.detail,/^D:\\Custom Folder\\My File.exe\n\n/);assert.deepEqual(result.filters[0].extensions,input.filters[0].extensions);
 assert.equal(input.buttons[0],'Cancel');assert.equal(zh.text('Custom file name'),'Custom file name');
});

test('a matching archive hash cannot hide a stale 32-bit or 64-bit native dictionary', t => {
  const { createHash } = require('node:crypto');
  const { spawnSync } = require('node:child_process');
  const fixture = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'nf-bootstrap-zh-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  for (const folder of ['scripts', 'overlay', 'src/core', 'dist/runtime-bootstrap']) {
    fs.mkdirSync(path.join(fixture, folder), { recursive: true });
  }
  const verifier = path.join(fixture, 'scripts/verify-runtime-bootstrap.js');
  fs.copyFileSync(path.join(root, 'scripts/verify-runtime-bootstrap.js'), verifier);
  fs.writeFileSync(path.join(fixture, 'package.json'), JSON.stringify({ build: { extraResources: [] } }));
  fs.writeFileSync(path.join(fixture, 'overlay/zh-cn-dict.hpp'), [
    'inline constexpr dict_entry kExactEntries[] = {',
    '  { "Old help", "旧提示" },',
    '  { "New help", "新提示" },',
    '};',
  ].join('\n'));

  for (const stale of [32, 64, null]) {
    const files = [32, 64].map(bits => {
      const filename = `dlss5-zh-cn.addon${bits}`;
      const bytes = Buffer.from(bits === stale ? 'Old help\0' : 'Old help\0New help\0');
      fs.writeFileSync(path.join(fixture, 'dist/runtime-bootstrap', filename), bytes);
      return { path: filename, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    });
    const catalog = { packs: [{ id: 'localization', bundled: true, files }] };
    fs.writeFileSync(path.join(fixture, 'src/core/runtime-catalog.json'), JSON.stringify(catalog));
    const result = spawnSync(process.execPath, [verifier], { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, stale ? 1 : 0, result.stderr);
    if (stale) assert.ok(result.stderr.includes(`Stale localization in dlss5-zh-cn.addon${stale}: "New help"`), result.stderr);
  }
});
