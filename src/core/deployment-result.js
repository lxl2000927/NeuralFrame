'use strict';

const path = require('node:path');
const phases = new Set(['preflight','beforeCommit','afterCommit']);
const kinds = new Set(['notWritable','unreadable','missing','changed']);
const outcomes = new Set(['notStarted','rolledBack','recoveryPending','changedAfterCommit']);
const actions = new Set(['perApp','scheduling','vcRuntime']);
const priority = {block:0, warn:1, info:2};
const denied = new Set(['EACCES','EPERM','EROFS','EBUSY','ETXTBSY']);
function text(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\0\r\n]/.test(value);
}
function relative(value) {
  return text(value) && !path.win32.isAbsolute(value) && !value.includes(':') && !value.split(/[\\/]/).includes('..');
}

// The renderer and the batch report get only the public evidence. Never
// forward Error.cause, native paths, journal snapshots or a complete request.
function deploymentDetails(value) {
  const result = {};
  if (outcomes.has(value?.outcome)) result.outcome = value.outcome;
  if (Array.isArray(value?.issues)) {
    const issues = value.issues.filter(i => relative(i?.rel) && phases.has(i.phase) && kinds.has(i.kind))
      .map(({rel,kind,phase}) => ({rel,kind,phase}));
    if (issues.length) result.issues = issues;
  }
  if (Array.isArray(value?.checks)) {
    const checks = value.checks.filter(c => text(c?.id) && text(c.feature) && text(c.reason) && ['block','info','warn'].includes(c.level))
      .map(({id,feature,reason,level,files,action}) => ({
        id,feature,reason,level,...(actions.has(action) && {action}),
        ...(Array.isArray(files) && {files:files.filter(relative)})
      }));
    if (checks.length) result.checks = checks.sort((a,b)=>priority[a.level]-priority[b.level]);
  }
  return result;
}

function writeFailure(rel, cause, phase = 'preflight') {
  return Object.assign(new Error('无法写入目标位置，请检查目录权限或文件占用。', {cause}), {
    code:'errNoWriteAccess', issues:[{rel, phase, kind:'notWritable'}],
    ...(phase === 'preflight' && {outcome:'notStarted'})
  });
}
// A lock/ACL can change after probing. Keep the native error code, and only
// attribute it to a particular file if it refers to a game-local destination.
function describeWriteFailure(dir, failure, native, started) {
  if (!failure || failure.issues?.length || !denied.has(native?.code)) return;
  const file = native.dest || native.path;
  if (typeof file !== 'string' || !path.isAbsolute(file)) return;
  const rel = path.relative(dir, file) || '.';
  if (!relative(rel) || /^(?:read|stat|lstat|scandir|access)$/.test(native.syscall)) return;
  const detail = writeFailure(rel,native,started ? 'beforeCommit' : 'preflight');
  failure.message = detail.message;
  failure.issues = detail.issues;
  if (detail.outcome) failure.outcome = detail.outcome;
}
module.exports = {deploymentDetails, writeFailure, describeWriteFailure, denied};
