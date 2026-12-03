'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { routesFor, recommendedRoute } = require('../src/shared/install-routes');

test('the recommendation explains its selected executable and the route that survives compatibility checks', () => {
  const {routeRecommendation,availableRecommendation} = require('../src/shared/install-routes');
  const main = {rel:'Game.exe',api:'dxgi',apiLabel:'DirectX 12',bitness:64,hasNativeDlss:true};
  const scan = {chosen:main,install:{exe:'game.exe',route:'feeder'}};
  const sameExe = routeRecommendation(scan);
  assert.equal(sameExe.route,'feeder');assert.match(sameExe.reason,/已部署 Feeder/);
  const alternate = {...main,rel:'Alt/Game.exe'};
  const native = routeRecommendation(scan,alternate);
  assert.equal(native.route,'native');assert.match(native.reason,/原生 DLSS 超分/);
  assert.deepEqual(availableRecommendation(['native','feeder'],native.route,native.reason),native);
  const dx11 = routeRecommendation(scan,{...alternate,apiLabel:'DirectX 11'});
  assert.equal(dx11.route,'feeder');assert.match(dx11.reason,/渲染 API/);
  const noDlss = routeRecommendation(scan,{...alternate,hasNativeDlss:false});
  assert.equal(noDlss.route,'feeder');assert.match(noDlss.reason,/未检测到原生/);
  const amd = availableRecommendation(['anr','xemfg-optiscaler'],native.route,native.reason);
  assert.equal(amd.route,'xemfg-optiscaler');assert.match(amd.reason,/OptiScaler 10/);
  assert.deepEqual(availableRecommendation([],native.route,native.reason),{route:'',reason:null});
});

test('route card labels reflect F8 installation and the selected executable’s frame generation input', async () => {
  const {getRouteCardMeta} = await import('../ui/src/domain.ts');
  const game = {bitness:64, api:'dxgi', apiLabel:'DirectX 12', hasNativeDlssFg:true};
  const labels = (route, target) => getRouteCardMeta(route, target).tags;
  assert.ok(labels('native',game).includes('画质 + 补帧'));
  assert.ok(labels('native',game).includes('可选 F8 面板'));
  assert.ok(!labels('native',{...game,classicMfgIssue:'missing input'}).includes('画质 + 补帧'));
  assert.ok(!labels('optiscaler',{...game,classicMfgBackend:'renodx-mfgunlock',classicMfgIssue:null}).includes('画质 + 补帧'));
  assert.ok(labels('optiscaler',{...game,classicMfgBackend:'mfg-unlocker-asi',classicMfgIssue:null}).includes('画质 + 补帧'));
  for (const target of [{...game,apiLabel:'DirectX 11'}, {...game,api:'d3d9',apiLabel:'DirectX 9'}])
    assert.ok(!labels('renodx',target).includes('画质 + 补帧'));
  for (const target of [{...game,bitness:32}, {...game,api:'vulkan'}, {...game,apiLabel:'DirectX 10'}])
    assert.ok(!labels('feeder',target).includes('可选 F8 面板'));
});

test('OptiFG and standalone XeMFG respect the selected host and its DX12 input', () => {
  const {componentRoutesFor} = require('../src/shared/install-routes');
  const {requiredPacks} = require('../src/core/runtime-payload');
  const target = {api:'dxgi', apiLabel:'DirectX 12', bitness:64, optiFgHost:true, hasOptiFgDx12Upscaler:true};
  assert.deepEqual(componentRoutesFor(target), ['optifg']);
  assert.deepEqual(componentRoutesFor({...target, hasOptiFgDx12Upscaler:false, hasNativeDlss:true}), []);
  assert.deepEqual(requiredPacks({kind:'install', route:'optifg'}), []);
  for (const change of [{optiFgHost:false}, {hasOptiFgDx12Upscaler:false}, {bitness:32},
    {api:'vulkan'}, {apiLabel:'DirectX 11'}, {antiCheatWarning:true}, {emulator:{}}])
    assert.deepEqual(componentRoutesFor({...target, ...change}), []);
  const xess = {...target, optiFgHost:false, hasOptiFgDx12Upscaler:false, hasXeMfgDx12Upscaler:true};
  assert.deepEqual(componentRoutesFor(xess), ['xemfg']);
  assert.deepEqual(componentRoutesFor({...xess, hasOptiScalerConfig:true}), []);
});

test('native MFG requires a confirmed DX12 or Vulkan renderer and Feeder preferences follow their executable', () => {
  const {supportsMfg} = require('../src/shared/install-routes');
  const target={bitness:64,api:'dxgi',apiLabel:'DirectX 12',hasNativeDlss:true,rel:'Main/Game.exe'};
  assert.equal(supportsMfg(target),true);
  for (const apiLabel of ['DirectX 11/12','DirectX (DXGI)','DirectX 11',null]) assert.equal(supportsMfg({...target,apiLabel}),false);
  assert.equal(supportsMfg({...target,api:'vulkan'}),true);
  assert.equal(supportsMfg({...target,bitness:32}),false);
  const scan={chosen:target,install:{route:'feeder',exe:'Main\\Game.exe'}};
  assert.equal(recommendedRoute(scan),'feeder');
  assert.equal(recommendedRoute(scan,{...target,rel:'Alt/Game.exe'}),'native');
  assert.deepEqual(routesFor({...target,launcherProtected:true}),[]);
  assert.equal(recommendedRoute(scan,{...target,launcherProtected:true}),'wuwa-proxy');
});

test('SWTOR x64 DX9 always uses Feeder even with old injected DLSS DLLs', () => {
  const chosen = { bitness: 64, api: 'd3d9', apiLabel: 'DirectX 9' };
  // The DLSS Tool joins it here: it presents on D3D9 through its own D3D12
  // endpoint rather than through dgVoodoo. Feeder is still what a DX9 game
  // gets recommended, and still the only route with the translation layer.
  assert.deepEqual(routesFor(chosen), ['feeder', 'renodx']);
  assert.equal(recommendedRoute({ chosen, primaryDlss: { rel: 'nvngx_dlss.dll' }, install: { route: 'native' } }), 'feeder');
});
test('DX8 x86, DX10 and DX11 use Feeder', () => {
  assert.deepEqual(routesFor({ bitness: 32, api: 'd3d8' }), ['feeder']);
  assert.deepEqual(routesFor({ bitness: 64, api: 'd3d8' }), []);
  assert.deepEqual(routesFor({ bitness: 64, api: 'dxgi', apiLabel: 'DirectX 11' }), ['feeder', 'renodx']);
  for (const bitness of [32, 64]) {
    assert.deepEqual(routesFor({ bitness, api: 'd3d10' }), ['feeder']);
    assert.deepEqual(routesFor({ bitness, api: 'dxgi', apiLabel: 'DirectX 10' }), ['feeder']);
  }
});
test('real native DX12 stays available; injected DLLs never select native by themselves', () => {
  const chosen = { bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12' };
  const primaryDlss = { rel: 'Engine\\nvngx_dlss.dll' };
  assert.deepEqual(routesFor(chosen), ['native', 'feeder', 'renodx']);
  assert.equal(recommendedRoute({ chosen, primaryDlss }), 'native');
  assert.equal(recommendedRoute({ chosen, primaryDlss, install: { added: ['engine/nvngx_dlss.dll'] } }), 'feeder');
  assert.deepEqual(routesFor({ ...chosen, emulator: { key: 'xenia' } }), ['feeder', 'renodx']);
});
