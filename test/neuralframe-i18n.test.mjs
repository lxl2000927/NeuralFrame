import test from 'node:test';
import assert from 'node:assert/strict';
import { t, tWithLiterals, setLanguage, dateTime, locale } from '../ui/src/i18n.ts';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const parser = require('prettier/plugins/typescript').parsers.typescript;
const uiRoot = path.resolve(import.meta.dirname, '../ui/src');
const catalog = JSON.parse(fs.readFileSync(path.join(uiRoot, 'locales/en.json')));

test('user preset names remain literal in translated buttons and rollback summaries',()=>{
  const name='Installed 5×';
  try {
    setLanguage('zh');
    assert.equal(tWithLiterals('导出预设 {0}', [name]), '导出预设 Installed 5×');
    assert.equal(tWithLiterals('删除预设 {0}', [name]), '删除预设 Installed 5×');
    assert.equal(tWithLiterals('{0} · 已替换 {1} 个组件文件', [name, 2]), 'Installed 5× · 已替换 2 个组件文件');
    setLanguage('en');
    assert.equal(tWithLiterals('导出预设 {0}', ['已装 5× $& {0}']), 'Export preset 已装 5× $& {0}');
    assert.equal(tWithLiterals('删除预设 {0}', ['设置']), 'Delete preset 设置');
  } finally {setLanguage('zh');}
});

test('every UI source phrase has an English translation with the same placeholders', () => {
  const missing = [];
  const scan = directory => {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, item.name);
      if (item.isDirectory()) { scan(file); continue; }
      if (!/\.tsx?$/.test(item.name) || item.name === 'i18n.ts') continue;
      const walk = node => {
        if (!node || typeof node !== 'object') return;
        const value = node.type === 'Literal' ? node.value : node.type === 'JSXText' ? node.value.trim() : null;
        if (typeof value === 'string' && /[\u3400-\u9fff]/.test(value) && value !== '简体中文' && !catalog[value]) missing.push(`${item.name}: ${value}`);
        for (const [key, child] of Object.entries(node)) {
          if (['loc', 'range', 'comments', 'tokens'].includes(key)) continue;
          if (Array.isArray(child)) child.forEach(walk); else if (child && typeof child === 'object') walk(child);
        }
      };
      walk(parser.parse(fs.readFileSync(file, 'utf8')));
    }
  };
  scan(uiRoot);
  assert.deepEqual(missing, []);
  for (const [source, target] of Object.entries(catalog)) {
    assert.deepEqual([...(target.match(/\{\d+\}/g) || [])].sort(), [...(source.match(/\{\d+\}/g) || [])].sort(), source);
  }
});

test('live language switching translates UI text and preserves opaque paths and game names', () => {
  setLanguage('en');
  assert.equal(t('设置'), 'Settings');
  assert.equal(t('更换封面：{0}', ['鸣潮']), 'Change cover: 鸣潮');
  assert.equal(t('需要 64 位组件：D:\\Games\\mod.dll'), 'A 64-bit component is required: D:\\Games\\mod.dll');
  setLanguage('zh');
  assert.equal(t('Settings'), '设置');
  assert.equal(t('Change cover: 鸣潮'), '更换封面：鸣潮');
});
test('software update errors translate integrity failures and preserve HTTP details', () => {
  setLanguage('en');
  try {
    assert.equal(t('下载服务返回 HTTP 503'),'The download server returned HTTP 503.');
    assert.equal(t('下载服务返回 HTTP 429，请在 45 秒后重试。'),'The download server returned HTTP 429. Try again in 45 seconds.');
    assert.equal(t('运行 {0} · 待应用 {1}',['Game.exe','Alt\\Game.exe']),'Running Game.exe · Pending Alt\\Game.exe');
    assert.equal(t('发布缺少 latest-linux.yml 校验元数据'),'The release is missing checksum metadata for latest-linux.yml.');
    assert.equal(t('更新文件缺失或校验失败，请重新下载'),'The update file is missing or failed verification. Download it again.');
  } finally { setLanguage('zh'); }
});
test('exact Chinese catalog keys bypass dynamic message pattern matching', () => {
  setLanguage('zh');
  const original = RegExp.prototype[Symbol.match];
  let calls = 0;
  RegExp.prototype[Symbol.match] = function (...args) {
    calls++;
    return original.call(this, ...args);
  };
  try {
    assert.equal(t('游戏'), '游戏');
    assert.equal(calls, 0);
    assert.equal(t('恢复 2 个 · 移除 8 个'), '恢复 2 个 · 移除 8 个');
    assert.ok(calls > 0);
  } finally {
    RegExp.prototype[Symbol.match] = original;
  }
});
test('interpolated messages translate in both directions without losing quantities', () => {
  setLanguage('en');
  assert.equal(t('恢复 {0} 个 · 移除 {1} 个', [2, 8]), '2 restored · 8 removed');
  assert.equal(t('恢复 2 个 · 移除 8 个'), '2 restored · 8 removed');
  setLanguage('zh');
  assert.equal(t('2 restored · 8 removed'), '恢复 2 个 · 移除 8 个');
});
test('component fallback, ownership and cache errors translate without dropping paths or reasons', () => {
  const messages = [
    ['「MFG 多帧生成插件 · RenoDX」无法单独替换（未验证）。', /Cannot replace .*RenoDX separately \(Unverified\)/],
    ['「Intel XeSS 帧生成与 XeLL」无法单独替换（验证未通过）。', /Cannot replace .*XeLL separately/],
    ['请在游戏页通过对应安装路线应用「Feeder」。', /Apply Feeder through its installation route/],
    ['「sm86」由安装路线成组管理，不能单独替换。', /manages sm86 as part of a set/],
    ['公共索引 v3 已过期，已回退 v2', /Using v2.*v3.*expired/i],
    ['为保护 version.dll，已停止写入。无法读取 RTXManager 归属记录（.rtx-fg-v3/install.json）。请检查权限，或在 RTXManager 中修复或还原后重试。', /version\.dll.*RTXManager.*\.rtx-fg-v3\/install\.json/],
    ['游戏文件或归属记录在准备期间已变化，请重新预览后再应用。', /preview again/i],
    ['私有运行库或许可文件不能为共享链接：OptiScaler/streamline/sl.pcl.dll', /OptiScaler\/streamline\/sl\.pcl\.dll/],
  ];
  for (const [message, pattern] of messages) {
    setLanguage('en');
    const translated = t(message);
    assert.doesNotMatch(translated, /[\u4e00-\u9fff]/);
    assert.match(translated, pattern);
    setLanguage('zh');
    assert.equal(t(translated), message);
  }
});
test('dates follow the selected language and invalid legacy timestamps remain safe', () => {
  const value = '2026-11-06T12:34:56Z';
  for (const language of ['en', 'zh']) {
    setLanguage(language);
    assert.equal(dateTime(value), new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value)));
    assert.equal(dateTime('2026-12-12'),new Intl.DateTimeFormat(locale(),{dateStyle:'medium',timeZone:'UTC'}).format(new Date('2026-12-12')));
    assert.equal(t('3×'),'3×');
    assert.equal(t('{0} 次',[3]),language==='en' ? '3 passes' : '3 次');
    assert.equal(dateTime('invalid'), '—');
  }
});
