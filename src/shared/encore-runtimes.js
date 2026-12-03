'use strict';
const {spatialOnly} = require('./encore-spatial');
const kinds = ['fg','sr','nr'];
const valid = value => Array.isArray(value) && value.length <= kinds.length &&
  value.every(kind=>kinds.includes(kind)) && new Set(value).size === value.length;

function selected(settings) {
  if (settings.runtimeFiles !== undefined) {
    if (!valid(settings.runtimeFiles)) throw Error('Encore 配套运行库选择无效。');
    return kinds.filter(kind=>settings.runtimeFiles.includes(kind));
  }
  return kinds.filter(kind=>kind === 'fg' ? !spatialOnly(settings) :
    kind === 'sr' ? settings.upscaling === 'dlss' : !!settings.neuralMode && settings.neuralMode !== 'off');
}
function issue(settings) {
  const files = selected(settings);
  if ((settings.mfgMode && settings.mfgMode !== 'off' && !files.includes('fg')) ||
      (settings.upscaling === 'dlss' && !files.includes('sr')) ||
      (settings.neuralMode && settings.neuralMode !== 'off' && !files.includes('nr')))
    return '当前 Encore 功能缺少对应的配套运行库，请调整选择。';
  return null;
}
module.exports = {kinds,valid,selected,issue};
