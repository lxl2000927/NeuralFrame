'use strict';
const test = require('node:test');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const compiler = process.env.NEURALFRAME_ZIG;
for (const [name, flag] of [
  ['F8 reuses textures across repaints and allocates on resize', 'TEST_TEXTURE'],
  ['NR edits coalesce until release, closure or idle', 'TEST_SAVE'],
]) {
  test(name, {skip:!compiler}, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'nf-overlay-compile-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    execFileSync(compiler, ['c++','-std=c++17','-c','-D'+flag,
      path.join(__dirname,'fixtures/overlay-scheduling.cpp'),'-o',path.join(dir,'probe.obj')], {windowsHide:true});
  });
}

test('native NR tuner persistence',
  {skip:process.platform !== 'win32' || !compiler}, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'nf-tuner-restart-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const host = path.join(dir,'probe.exe');
    execFileSync(compiler, ['c++','-std=c++17','-O2','-static','-fms-extensions',
      '-DWIN32_LEAN_AND_MEAN','-DNOMINMAX','-Wno-ignored-attributes',
      '-I',path.join(__dirname,'../tools/reshade-6.8.0'),
      path.join(__dirname,'fixtures/tuner-persistence.cpp'),'-lbcrypt','-o',host],
    {windowsHide:true});
    const run = args => execFileSync(host,args,{cwd:dir,windowsHide:true});
    await t.test('closing the tuner saves the final drag value for the next process', () => {
      run([]);
      run(['reload']);
    });
    await t.test('editing F8 intensity preserves managed and custom worksets in both save paths', () => {
      const assert = require('node:assert/strict');
      const {getIni} = require('../src/core/feeder-config');
      const file = path.join(dir,'ReShade.ini');
      for (const [scale,budget] of [['0.75','4'],['1','8'],['0.67','5']]) {
        fs.writeFileSync(file,`[RenoDX.DLSS5]\nNRResolutionScale=${scale}\nNRMaxWorksets=${budget}\n`);
        run(['budget']);
        const text = fs.readFileSync(file,'utf8');
        assert.equal(getIni(text,'RenoDX.DLSS5','NRIntensity'),'1.25');
        assert.equal(getIni(text,'RenoDX.DLSS5','NRMaxWorksets'),budget);
      }
    });
  });
