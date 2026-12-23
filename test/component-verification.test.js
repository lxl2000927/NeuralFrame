'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {componentCompatibility: assess} = require('../src/core/component-compatibility');
const engines = require('../src/core/engine-packages');

test('component labels separate lack of evidence from an actual failed check and a known issue', () => {
  const hash = 'f'.repeat(64);
  const release = {component:'mfg-universal', provider:'universal', tag:'v1.7.9',
    name:'MFGUnlocker-v1.7.9.zip', sha256:hash, size:77,
    url:'https://github.com/dashdogy/MFG-Unlocker/releases/download/v1.7.9/MFGUnlocker-v1.7.9.zip'};
  for (const state of ['stale','withdrawn','prerelease']) {
    const row = assess({...release,[state]:true});
    assert.equal(row.label,'未验证');
    assert.equal(row.verificationIssue,undefined);
    assert.ok(!row.gameSelectable);
  }
  const unknown = assess({component:'mfg-universal',files:[{rel:'MFGUnlocker.dll',sha256:hash}]});
  assert.equal(unknown.label,'未验证');
  assert.equal(unknown.verificationIssue,undefined);
  const failed = assess(release,undefined,{claims:{get:()=>({issue:'layout'})}});
  assert.equal(failed.verificationIssue,'failed');
  assert.match(failed.reason,/布局/);
  const known = assess({component:'sm86',version:'0.4.3-bugfix'});
  assert.equal(known.verificationIssue,'known-issue');
  assert.match(known.reason,/加载问题/);
  for (const row of [unknown,failed,known]) {
    assert.equal(row.assessment,'unsupported');
    assert.ok(!row.ready && !row.gameSelectable);
  }
});

test('preset validation and deployment report the same reason without attempting file writes', async () => {
  const {ComponentLibrary} = require('../src/core/component-library');
  const {prepare} = require('../src/core/component-deploy');
  const pkg = {component:'sm86', version:'0.4.3-bugfix'};
  const lib = {package:() => pkg, verify:() => assert.fail('blocked selection reached verification')};
  const knownIssue = assess(pkg);
  for (const [component, state, expected] of [
    ['sm86', knownIssue, /已知加载问题/],
    ['sm86', {kind:'pending',ready:false,label:'未验证'}, /无法单独替换（未验证）/],
    ['sm86', {kind:'pending',ready:false,label:'验证未通过'}, /无法单独替换（验证未通过）/],
    ['sm86', {kind:'route',ready:false,gameSelectable:true}, /请在游戏页通过对应安装路线/],
    ['sm86', {kind:'route',ready:false,assessment:'route-version'}, /成组管理，不能单独替换/],
    ['dlss-sr', {ready:true}, /所选包与目标组件不匹配/],
  ]) {
    lib.compatibility = () => state;
    const selection = {[component]:'sample'};
    let message;
    await assert.rejects(ComponentLibrary.prototype.validateSelection.call(lib,selection), error => {
      message = error.message;
      assert.match(message, expected);
      return true;
    });
    await assert.rejects(prepare(lib, selection), {message});
  }
});

test('an engine with a mismatched notice or companion preserves its actual failure reason', () => {
  const version = engines.byVersion('mfg-universal','1.8.0');
  const dll = {rel:'MFGUnlocker.dll',sha256:version.sha256,size:version.size};
  for (const name of ['MFG-Unlocker-LICENSE.txt',version.streamlineFiles[0].name]) {
    const row = assess({component:'mfg-universal',files:[dll,{rel:name,sha256:'f'.repeat(64)}]});
    assert.equal(row.verificationIssue,'failed');
    assert.equal(row.reason,row.engine.reason);
    assert.equal(row.gameSelectable,false);
  }
  const valid = assess({component:'mfg-universal',files:[dll]});
  assert.equal(valid.gameSelectable,true);
  assert.equal(valid.verificationIssue,undefined);
});
