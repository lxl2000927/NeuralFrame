'use strict';
// Run after scripts/build-overlay.ps1 -Smoke, using only the disposable test hosts.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const {execFileSync, execFile} = require('node:child_process');
const run = require('node:util').promisify(execFile);
const {WIDTH, frame} = require('../src/overlay-protocol');
const profile = require('../package.json').distribution.userDataDirectory;
const root = path.join(__dirname,'..');

async function verify(api, withoutFence = false, tcp = false) {
  const dir = fs.mkdtempSync(path.join(root,'build-output/nf-repaint-'));
  const token = crypto.randomBytes(16).toString('hex');
  const server = net.createServer();
  const colors = [[12,25,240,255],[200,30,90,255],[42,184,66,255]];
  let received = 0;
  try {
    const host = path.join(dir,'host.exe');
    const source = api === 'd3d11' ? 'smoke-host.cpp' : 'smoke-host-dx12.cpp';
    execFileSync(process.env.NEURALFRAME_ZIG,['c++','-O2','-static','-fms-extensions',
      path.join(root,'overlay',source),'-o',host,'-l'+api,'-ldxgi','-luuid','-luser32'],{windowsHide:true});
    fs.copyFileSync(path.join(root,'payload/reshade-vulkan/ReShade64.dll'),path.join(dir,'ReShade64.dll'));
    fs.copyFileSync(path.join(root,'dist/overlay-smoke/dlss5-lab-overlay.addon64'),path.join(dir,'panel.addon64'));
    fs.writeFileSync(path.join(dir,'ReShade.ini'),'[GENERAL]\n');
    server.on('connection', socket => {
      let input = Buffer.alloc(0);
      let authenticated = !tcp;
      function send(index) {
        const height = index === 0 ? 140 : 240;
        socket.write(frame(Buffer.alloc(WIDTH*height*4,Buffer.from(colors[index])),WIDTH,height,index+1));
      }
      socket.on('error',()=>{});
      socket.on('data', bytes => {
        input = Buffer.concat([input,bytes]);
        if (!authenticated) {
          if (input.length < 32) return;
          if (input.subarray(0,32).toString() !== token) return socket.destroy();
          authenticated = true;
          input = input.subarray(32);
          send(0);
        }
        while (input.length >= 20) {
          const action = input.readUInt32LE(4), sequence = input.readUInt32LE(16);
          input = input.subarray(20);
          if (action !== 0 || sequence !== received+1) continue;
          received++;
          if (received < colors.length) {
            const index = received;
            setTimeout(()=>{if (!socket.destroyed) send(index);},100);
          }
        }
      });
      if (authenticated) send(0);
    });
    const address = tcp ? {host:'127.0.0.1',port:0} : '\\\\.\\pipe\\'+profile+'-overlay-'+token;
    await new Promise((resolve,reject)=>server.once('error',reject).listen(address,resolve));
    fs.writeFileSync(path.join(dir,'overlay-bridge.endpoint'),tcp ? 'tcp4 '+server.address().port+' '+token : token);
    const env = {...process.env, DLSS_LAB_SMOKE_PROFILE:dir, DLSS_LAB_SMOKE_LIVE:'1'};
    if (withoutFence) env.DLSS_LAB_SMOKE_NO_FENCE = '1';
    else delete env.DLSS_LAB_SMOKE_NO_FENCE;
    await run(host,[],{cwd:dir,windowsHide:true,timeout:45000,env});
    assert.equal(received,3,api+' frame acknowledgments');
    const bmp = fs.readFileSync(path.join(dir,'native-overlay.bmp'));
    const offset = bmp.readUInt32LE(10) + (195*bmp.readInt32LE(18)+160)*4;
    const actual = [...bmp.subarray(offset,offset+4)];
    assert.ok(actual.every((value,i)=>Math.abs(value-colors[2][i])<=1),api+' final pixels: '+actual);
    if (withoutFence) {
      const log = fs.readdirSync(dir).find(name=>name.toLowerCase().endsWith('.log'));
      assert.match(fs.readFileSync(path.join(dir,log),'utf8'), /LAB_SMOKE_FENCE_UNAVAILABLE/);
    }
    console.log('PASS '+api+(tcp?' authenticated TCP':' pipe')+(withoutFence?' without an upload fence':'')+' resize and same-size repaint reached the captured game surface');
  } catch (error) {
    const log = fs.readdirSync(dir).find(name=>name.toLowerCase().endsWith('.log'));
    if (log) console.error(fs.readFileSync(path.join(dir,log),'utf8').split(/\r?\n/).slice(-12).join('\n'));
    throw error;
  } finally {
    if (server.listening) await new Promise(resolve=>server.close(resolve));
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
}
(async()=>{await verify('d3d11');await verify('d3d12');await verify('d3d12',true);await verify('d3d11',false,true);})().catch(error=>{console.error(error);process.exitCode=1;});
