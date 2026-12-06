'use strict';
const classic = ['Off','M-INT8','L-INT8','M-FP16','L-FP16'];
const extended = [...classic,'Auto-PERF','Auto-INT8','M-PERF','L-PERF'];
function srModes(route,buildId) {
  return buildId && buildId !== route ? extended : classic;
}
module.exports = {srModes};
