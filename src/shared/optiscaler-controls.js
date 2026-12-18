'use strict';
// The two distributions have byte-identical INI templates at each pinned version.
// Keep the model switch separate. Editing a quality option must never enable NR.
const fields = Object.freeze({
  RunBeforeSR:Object.freeze(['auto','true','false']),
  WorkingScale:Object.freeze(['auto','0.5','0.67','0.75','0.85','1']),
  Passes:Object.freeze(['auto','1','2','3']),
  Intensity:Object.freeze(['auto','0.25','0.5','0.75','1'])
});
const presetsSupported=version=>version==='0.10.11' || version==='0.10.11+rtxfg';
// The translated package ships a different sm86 host. Only pair the upstream
// add-on with the exact host against which the author released it.
const accelerationFields=Object.freeze({
  AmpereMfgSrMode:Object.freeze(['Off','Auto-PERF','Auto-INT8','M-PERF','L-PERF','M-INT8','L-INT8','M-FP16','L-FP16']),
  AmpereMfgRrMode:Object.freeze(['Off','Performance','Mixed'])
});
const accelerationSupported=version=>version==='0.10.11';
function accelerationSupport(version,windows,gpu) {
  const sr=accelerationSupported(version) && windows===true && gpu?.nvidiaPresent!==false &&
    /\bRTX\s*(?:20[5-8]0|30[5-9]0)(?=\b|Ti\b|Super\b)/i.test(gpu?.name || '');
  const driver=/^(\d{3})(?:\.\d+){0,2}$/.exec(String(gpu?.driver || '').trim());
  return {sr,rr:sr && !!driver && Number(driver[1])>=580};
}
function accelerationChanges(change) {
  if (!accelerationSupported(change?.version)) return [];
  return Object.keys(accelerationFields).filter(key=>Object.hasOwn(change.values,key));
}
const checked=new Set(['0.10.11','0.10.11+rtxfg','0.10.10','0.10.10+rtxfg','0.10.0+shyvortex','0.10.0','0.9.97+shyvortex','0.9.97']);
const supported=version=>checked.has(version);
function valid(change,version) {
  const values=change?.values;
  return supported(version) && change?.version===version && !Array.isArray(change) &&
    Object.keys(change).length===2 && !!values && typeof values==='object' && !Array.isArray(values) &&
    Object.keys(values).length>0 && Object.entries(values).every(([key,value])=>
      (Object.hasOwn(fields,key) && fields[key].includes(value)) ||
      (accelerationSupported(version) && Object.hasOwn(accelerationFields,key) && accelerationFields[key].includes(value)));
}
module.exports={fields,supported,valid,presetsSupported,accelerationFields,accelerationSupported,accelerationSupport,accelerationChanges};
