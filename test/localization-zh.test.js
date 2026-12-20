'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.join(__dirname,'..'),read=file=>fs.readFileSync(path.join(root,file),'utf8');
const placeholders = text => (String(text).match(/\{\d+\}/g) || []).sort();
test('Chinese shared and desktop catalogs cover every English key and preserve placeholders',()=>{
 const features = require('../src/shared/feature-i18n');
 const zhStrings = features.strings('zh');
 for(const key of features.keys) {
  const en = features.catalog.en[key];
  const zh = zhStrings[key];
  assert.equal(typeof zh, 'string', key);
  assert.ok(zh.trim(), key);
  assert.deepEqual(placeholders(zh), placeholders(en), key);
 }
 const desktopCatalog = JSON.parse(read('ui/src/locales/en.json'));
 const entries = Object.entries(desktopCatalog);
 assert.ok(entries.length > 100);
 for (const [zh, en] of entries) {
  assert.equal(typeof en, 'string', zh);
  assert.ok(en.trim(), zh);
  assert.deepEqual(placeholders(en), placeholders(zh), zh);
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

test('all backend job event codes and SessionLog labels localize in zh and en', async () => {
  const { appendJobEvent, presentJobLog } = await import('../ui/src/useJobLog.ts');
  const { gamePathKey } = await import('../ui/src/domain.ts');
  const { setLanguage, locale } = await import('../ui/src/i18n.ts');
  const enLocale = JSON.parse(read('ui/src/locales/en.json'));

  const sources = [
    'main.js',
    ...fs.readdirSync(path.join(root, 'src/core'))
      .filter(name => name.endsWith('.js'))
      .map(name => path.join('src/core', name)),
  ];
  const emittedCodes = new Set();
  for (const rel of sources) {
    const content = read(rel);
    for (const match of content.matchAll(/\b(?:log|onLog|send)\(\s*(?:\{\s*code:\s*['"]([a-zA-Z0-9_]+)['"]|['"]([a-zA-Z0-9_]+)['"])/g)) {
      const code = match[1] || match[2];
      if (code !== 'job') emittedCodes.add(code);
    }
  }
  for (const expected of ['neuralModelInstalled', 'neuralModelDisabled', 'neuralModelRestoredOriginal', 'mfgDlssgPrepared', 'mfgConfigured', 'overlayNotForRoute', 'overlaySkipped']) {
    assert.ok(emittedCodes.has(expected), `expected emitted code present: ${expected}`);
  }

  const dir = 'D:\\Games\\JobLogAudit';
  let byGame = new Map();
  let seq = 0;
  for (const code of [...emittedCodes].sort()) {
    byGame = appendJobEvent(byGame, { dir, code, params: { rel: 'nvngx_dlssnr.dll' } }, ++seq, Date.UTC(2026, 11, 19, 12, 0, 0));
  }
  const entries = byGame.get(gamePathKey(dir)) || [];
  assert.equal(entries.length, emittedCodes.size);

  try {
    setLanguage('zh', false);
    const zhRows = presentJobLog(entries, locale()).rows;
    setLanguage('en', false);
    const enRows = presentJobLog(entries, locale()).rows;
    for (let i = 0; i < entries.length; i++) {
      const code = entries[i].code;
      assert.notEqual(zhRows[i].title, code, `zh title missing for job code: ${code}`);
      assert.ok(zhRows[i].title.trim(), `zh title empty for job code: ${code}`);
      assert.equal(typeof enLocale[zhRows[i].title], 'string', `en.json missing job label: ${zhRows[i].title}`);
      assert.notEqual(enRows[i].title, code, `en title missing for job code: ${code}`);
      assert.notEqual(enRows[i].title, zhRows[i].title, `en title untranslated for job code: ${code}`);
    }
  } finally {
    setLanguage('zh', false);
  }

  const sessionLog = read('ui/src/features/SessionLog.tsx');
  const fieldBlock = sessionLog.match(/const fieldLabels:[\s\S]*?\n\};/);
  const reasonBlock = sessionLog.match(/const overlayReasons:[\s\S]*?\n\};/);
  assert.ok(fieldBlock && reasonBlock, 'SessionLog label maps exist');
  for (const block of [fieldBlock[0], reasonBlock[0]]) {
    for (const [, zh] of block.matchAll(/\w+:\s*"([^"]+)"/g)) {
      assert.equal(typeof enLocale[zh], 'string', `en.json missing SessionLog label: ${zh}`);
    }
  }
});
