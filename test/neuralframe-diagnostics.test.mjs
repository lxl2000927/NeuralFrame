import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnosticChecks, diagnosticSummary, diagnosticErrorLogs, graphicsBlockers, vramMeter } from '../ui/src/diagnostics.ts';
import { estimateVramBudget } from '../src/core/combined-manager.js';

test('graphics notices separate draft requirements, installed DLL evidence, and another executable', () => {
  const hags={id:'dlssg-hags-disabled',level:'block',reason:'HAGS'};
  const vc={id:'vc-feeder-x64-missing',level:'block',reason:'VC'};
  const note={id:'overlay',level:'warn'};
  const report=diagnosticSummary({checks:[hags,vc,note],coExecution:{dllConflicts:[
    {severity:'warning',code:'DUPLICATE_MFG_UNLOCKER'},
    {severity:'error',code:'UNSUPPORTED_API_FOR_MFG'},
    {severity:'error',code:'CONFLICT_DLSSG_TO_FSR3'},
    {severity:'error',code:'CONFLICT_FAKE_DLSSG'},
  ]}});
  const selected={sameTarget:true,sameRoute:true,route:'feeder',dlssG:true,apiChanged:false};
  assert.equal(graphicsBlockers(report,selected,[hags,vc,note]).count,5);
  assert.equal(graphicsBlockers(report,{...selected,apiChanged:true},[]).count,4);
  assert.deepEqual(graphicsBlockers(report,{...selected,dlssG:false},[]),{count:1,checks:[vc],conflicts:[]});
  assert.equal(graphicsBlockers(report,{...selected,sameRoute:false,route:'xemfg',dlssG:false},[]).count,0);
  const other={...vc,reason:'other'};
  assert.deepEqual(graphicsBlockers(report,{...selected,sameTarget:false},[other]),{count:1,checks:[other],conflicts:[]});
  assert.equal(report.preflightBlockers,2);
  assert.equal(report.blockers,3);
});

test('VRAM band positions use the actual strict headroom limits, not rounded usage', () => {
  const full = {resourceTier:'full',mfgMode:'x3'};
  const caution = estimateVramBudget({...full, vramTotalMB:8192});
  assert.equal(caution.usagePercent,91);
  assert.equal(caution.level,'caution');
  const {basePct,mfgPct,thresholds} = vramMeter(caution);
  assert.deepEqual(thresholds.map(limit => limit.mb), [800, 400]);
  assert.ok(basePct + mfgPct > thresholds[0].position && basePct + mfgPct < thresholds[1].position);
  for (const [free,level] of [[800,'safe'],[799,'caution'],[400,'caution'],[399,'critical']]) {
    assert.equal(estimateVramBudget({...full,vramTotalMB:caution.estimatedTotalMB+free}).level,level);
  }
  const saving = {resourceTier:'saving', vramTotalMB:7168, mfgMode:'x3'};
  assert.deepEqual(vramMeter(estimateVramBudget(saving)).thresholds.map(item=>item.mb),[400]);
  assert.deepEqual(vramMeter(estimateVramBudget({...saving,neuralMode:'on'})).thresholds.map(item=>item.mb),[1000,400]);
  assert.deepEqual(vramMeter({vramTotalMB:8192,usagePercent:96}).thresholds,[]);
  assert.equal(vramMeter(estimateVramBudget({...full,mfgMode:'dynamic',vramTotalMB:8192})),null);
  assert.equal(vramMeter(estimateVramBudget(full)),null);
});

test('a budget beyond capacity clips later segments without shrinking the game baseline', () => {
  const budget = {vramTotalMB:8000,baseGame1080pMB:6800,neuralOverheadMB:920,mfgOverheadMB:820,
    estimatedTotalMB:8540,usagePercent:107,warningHeadroomMB:800,criticalHeadroomMB:400};
  const bar = vramMeter(budget);
  assert.equal(bar.usage,107);
  assert.equal(bar.basePct,85);
  assert.equal(bar.basePct+bar.nrPct+bar.mfgPct,100);
  assert.ok(bar.basePct+bar.nrPct > bar.thresholds[1].position);
  assert.equal(vramMeter({...budget,neuralOverheadMB:Infinity}),null);
  assert.equal(vramMeter({...budget,usagePercent:-1}),null);
});

test('duplicate DLL conflict log lines are counted once without hiding other errors', () => {
  const dllConflicts = [{severity:'warning',message:'duplicate file'}];
  const errorLogs = ['[Conflict:WARNING] duplicate file','[MFG Manager] duplicate file','[Conflict:WARNING] other file'];
  assert.deepEqual(diagnosticErrorLogs({dllConflicts,errorLogs}),errorLogs.slice(1));
  assert.deepEqual(diagnosticErrorLogs({errorLogs}),errorLogs);
  assert.equal(diagnosticErrorLogs({}),undefined);
});

test('missing diagnostics never produce a passing check', () => {
  const checks = diagnosticChecks({});
  assert.equal(checks.length, 7);
  assert.ok(checks.every(check => check.state === 'unknown'));
});
test('the tab, card and jump agree on missing, clear, advisory and mixed DLL evidence', () => {
  const info = {severity:'warning',code:'NOTE'}, blocker = {severity:'error',code:'DUPLICATE_HOOK'};
  for (const [rows, state, tone] of [[undefined,'unknown'],[[],'pass'],[[info],'warn','warn'],
    [[blocker],'danger','danger'],[[info,blocker,info],'danger','danger']]) {
    const report = diagnosticSummary({coExecution:{dllConflicts:rows}, combinedStatus:'verified'});
    assert.equal(report.checks.find(item=>item.id==='conflicts').state, state);
    assert.equal(report.tone, tone);
    assert.equal(report.firstBlocker, tone==='danger' ? blocker : undefined);
    assert.equal(report.blockers, tone==='danger' ? 1 : 0);
  }
});
test('inactive collaboration and original files are not displayed as runtime success', () => {
  const checks = diagnosticChecks({coExecution:{bothActive:false,
    motionVectorCheck:{ok:true,message:'old optimistic label'},
    reflexCheck:{ok:true,hasReflexDll:false,message:'hardware supported'},
    backupCheck:{ok:true,hasManifest:false,message:'Original files'}}});
  assert.equal(checks[2].state, 'idle');
  assert.equal(checks[5].state, 'unknown');
  assert.equal(checks[6].state, 'idle');
});
test('missing mitigation, HDR advisory, full VRAM budget and damaged backup require attention', () => {
  const checks = diagnosticChecks({dllConflicts:[{message:'conflict'}],coExecution:{bothActive:true,
    motionVectorCheck:{ok:true,mitigationActive:false,message:''},
    hudFlickerCheck:{ok:true,hdrGameNeedsGuard:true,message:''},
    vramBudget:{usagePercent:96,vramTotalMB:8192},
    backupCheck:{ok:false,hasManifest:true,message:'missing backup'}}});
  for (const index of [0,2,3,4,6]) assert.equal(checks[index].state, 'warn');
});
test('zero or absent VRAM capacity cannot pass a budget check', () => {
  for (const vramBudget of [{usagePercent:0},{usagePercent:0,vramTotalMB:0}])
    assert.equal(diagnosticChecks({coExecution:{vramBudget}})[4].state,'unknown');
});

test('VRAM headroom is an estimate; the backend budget level determines warnings', () => {
  const check = level => diagnosticChecks({coExecution: {vramBudget: {vramTotalMB:8188, usagePercent:80, level}}})[4];
  assert.equal(check('safe').state, 'estimate');
  assert.equal(check('caution').state, 'warn');
});

test('invalid VRAM samples cannot look safe and an overage keeps its sign', () => {
  const budget={vramTotalMB:8192,estimatedTotalMB:9216,usagePercent:113,level:'critical'};
  assert.equal(vramMeter(budget).headroom,-1024);
  assert.equal(vramMeter({vramTotalMB:8192,usagePercent:70}).headroom,undefined);
  for (const bad of [{usagePercent:NaN},{neuralOverheadMB:Infinity},{estimatedTotalMB:-1},{level:'other'}]) {
    const checks = diagnosticChecks({coExecution:{vramBudget:{...budget,level:'safe',...bad}}});
    assert.equal(checks.find(item=>item.id==='memory').state,'unknown');
  }
});

test('standalone routes do not report a missing RenoDX setting as a failure or a passing HUD check', () => {
  const checks = diagnosticChecks({coExecution:{bothActive:true,
    motionVectorCheck:{ok:true,configurationSupported:false,mitigationActive:false,message:'Standalone motion input requires runtime verification'},
    hudFlickerCheck:{ok:true,configurationSupported:false,qualityGuardMode:'0',message:'Standalone route has no RenoDX QualityGuard'}}});
  assert.equal(checks[2].state,'unknown');
  assert.match(checks[2].message,/Standalone/);
  assert.equal(checks[3].state,'unknown');
  assert.match(checks[3].message,/no RenoDX/);
});

test('preflight checks drive diagnosticSummary tone and blocker counts without disturbing DLL checks', () => {
  const blockCheck = { id: 'dlssg-hags-disabled', level: 'block', feature: 'DLSS-G', reason: 'HAGS disabled', action: 'scheduling' };
  const warnCheck = { id: 'hybrid-graphics', level: 'warn', feature: '多显卡', reason: 'Hybrid GPU', action: 'perApp' };
  const infoCheck = { id: 'dlssg-hags-unknown', level: 'info', feature: 'DLSS-G', reason: 'HAGS unknown' };

  const blocked = diagnosticSummary({ coExecution: { dllConflicts: [] }, combinedStatus: 'verified', checks: [warnCheck, blockCheck] });
  assert.equal(blocked.tone, 'danger');
  assert.equal(blocked.attention, true);
  assert.equal(blocked.preflightBlockers, 1);
  assert.equal(blocked.firstPreflightBlocker, blockCheck);
  assert.equal(blocked.blockers, 0);

  const warned = diagnosticSummary({ coExecution: { dllConflicts: [] }, combinedStatus: 'verified', checks: [warnCheck] });
  assert.equal(warned.tone, 'warn');
  assert.equal(warned.attention, true);
  assert.equal(warned.preflightBlockers, 0);

  const infoOnly = diagnosticSummary({ coExecution: { dllConflicts: [] }, combinedStatus: 'verified', checks: [infoCheck] });
  assert.equal(infoOnly.tone, undefined);
  assert.equal(infoOnly.attention, false);
});
