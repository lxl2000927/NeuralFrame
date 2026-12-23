'use strict';
// The two distributions have byte-identical INI templates at each pinned version.
// Keep the model switch separate. Editing a quality option must never enable NR.
const fields = Object.freeze({
  RunBeforeSR:Object.freeze(['auto','true','false']),
  WorkingScale:Object.freeze(['auto','0.5','0.67','0.75','0.85','1']),
  Passes:Object.freeze(['auto','1','2','3']),
  Intensity:Object.freeze(['auto','0.25','0.5','0.75','1'])
});
const { getOptiBuild } = require('./optiscaler-builds');
const capability = (version, name) => getOptiBuild(version)?.capabilities[name] === true;
const passesSupported = version => capability(version, 'passes');
const presetsSupported = version => capability(version, 'presets');
const options=(...values)=>Object.freeze(['auto',...values.map(String)]);
const toggle=options('true','false');
const strength=options(0,0.25,0.5,0.75,1,1.25,1.5,1.75,2);
// Even a single explicit layout field opts the entire active chain into
// independent resolutions. Keep all eight axes visible to conflict checks.
const resolutionOptions=Object.freeze({
  WorkingScale:options(0.25,0.33,0.5,0.58,0.67,0.75,0.85,1,1.25,1.5,1.75,2),
  ScalingDownscaler:options(0,1,2,3,4,5,6,7),
  Transfer:options(0,1,2,3,4,5),
  PrivateUpscaler:options(0,1,2,3),
  SpatialCompression:toggle,
  SpatialCenterX:options(60,70,80), SpatialCenterY:options(60,70,80),
  SpatialWorkX:options(80,85,90), SpatialWorkY:options(80,85,90),
  SpatialOffsetX:options(0), SpatialOffsetY:options(0),
  SpatialShiftX:options(0), SpatialShiftY:options(0)
});
const passOptions=Object.freeze({
  Reapply:toggle, BorrowTransformer:toggle, BorrowBelow:toggle, BorrowLevel:options(32,16,8,4,2),
  Preset:options(0,1,2), Style:options(0,1,2), Intensity:strength, LocalStructure:strength,
  LocalTone:strength, SkinStructure:options(-1,...strength.slice(1)), AutoMask:toggle,
  ...resolutionOptions
});
const passFields=Object.freeze(Object.fromEntries([2,3].flatMap(n=>
  Object.entries(passOptions).map(([key,values])=>['Pass'+n+key,values]))));
const extendedFields=Object.freeze({...fields,...passFields});
const nrFields=version=>passesSupported(version) ? extendedFields : fields;
function passState(values) {
  const count=Number(values.Passes) || 1;
  const active=[2,3].filter(n=>n<=count && values['Pass'+n+'Reapply']!=='true');
  const independent=active.some(n=>Object.keys(resolutionOptions).some(suffix=>{
    const value=values['Pass'+n+suffix];
    return value!=null && value!=='auto';
  }));
  const borrowing=active.some(n=>values['Pass'+n+'BorrowBelow']==='true' || values['Pass'+n+'BorrowTransformer']==='true');
  return {count,independent,borrowing};
}
// The translated package ships a different sm86 host. Only pair the upstream
// add-on with the exact host against which the author released it.
const accelerationFields=Object.freeze({
  AmpereMfgSrMode:Object.freeze(['Off','Auto-PERF','Auto-INT8','M-PERF','L-PERF','M-INT8','L-INT8','M-FP16','L-FP16']),
  AmpereMfgRrMode:Object.freeze(['Off','Performance','Mixed'])
});
const accelerationSupported = version => capability(version, 'acceleration');
const xemfgGameMaxFramesSupported = version => capability(version, 'xemfgGameMaxFrames');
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
const supported = version => capability(version, 'controls');
function valid(change,version) {
  const values=change?.values;
  const allowed=nrFields(version);
  return supported(version) && change?.version===version && !Array.isArray(change) &&
    Object.keys(change).length===2 && !!values && typeof values==='object' && !Array.isArray(values) &&
    Object.keys(values).length>0 && Object.entries(values).every(([key,value])=>
      (Object.hasOwn(allowed,key) && allowed[key].includes(value)) ||
      (accelerationSupported(version) && Object.hasOwn(accelerationFields,key) && accelerationFields[key].includes(value)));
}
module.exports={fields,nrFields,passesSupported,passState,passOptions,resolutionOptions,supported,valid,presetsSupported,
  accelerationFields,accelerationSupported,accelerationSupport,accelerationChanges,xemfgGameMaxFramesSupported};
