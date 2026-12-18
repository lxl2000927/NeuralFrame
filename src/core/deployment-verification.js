'use strict';

const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { pathKey } = require('./path-key');
const journal = require('./file-journal');

const binary = file => /\.(dll|addon(?:32|64)?|asi|exe)$/i.test(file);
const deployKinds = new Set(['install', 'enhanced', 'component-update', 'managed-batch-update']);
const isDeployment = kind => deployKinds.has(kind);
const retryable = new Set(['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY']);

// Only verified, reviewed game-local writes belong here. A skipped dependency
// has no add/replace row. An optional file actually written must still match.
function buildVerificationTargets(dir, rows) {
  const targets = new Map();
  for (const row of rows) {
    if (row.scope !== 'game' || row.purpose === 'reuse' || !binary(row.rel) ||
        !['add', 'replace'].includes(row.action) || /^_DLSS5_Backup[\\/]/i.test(row.rel)) continue;
    const key = pathKey(journal.safePath(dir, row.rel));
    const expected = row.after?.sha256;
    if (!/^[a-f0-9]{64}$/.test(expected) || (targets.has(key) && targets.get(key).expected !== expected))
      throw Object.assign(new Error('组件校验信息不完整或不一致，请重新预览。'), {code:'errPreviewChanged'});
    targets.set(key, { rel: row.rel, expected, key });
  }
  return targets;
}

function verificationError(issues) {
  const after = issues[0].phase === 'afterCommit';
  const message = after ? '部署已提交，复查时发现文件异常。请重新检查组件清单。' :
    '部署文件校验未通过，请检查文件占用或系统保护历史。';
  return Object.assign(new Error(message), {
    code: 'errDeploymentVerification', issues, ...(after && {outcome:'changedAfterCommit'})
  });
}

async function readTarget(dir, target, read, phase) {
  const {rel, expected} = target;
  for (let attempt = 0; ; attempt++) {
    try {
      const actual = await read(journal.safePath(dir, rel));
      if (actual?.sha256 === expected) return { actual };
      return { issue:{rel, phase, kind:actual ? 'changed' : 'missing'} };
    } catch (cause) {
      if (!attempt && retryable.has(cause.code)) {
        await delay(50);
        continue;
      }
      const kind = cause.code === 'ENOENT' ? 'missing' : cause.code === 'errPreviewChanged' ? 'changed' : 'unreadable';
      return { issue:{rel, phase, kind} };
    }
  }
}

async function verifyDeployment(dir, targets, captured, read, wait = delay) {
  if (!targets.size) return;
  // One grace period for the entire composite operation, never per file.
  await wait(500);
  const pending = targets.values();
  const issues = [];
  async function inspect() {
    for (const target of pending) {
      const intent = captured.get(target.key)?.expected;
      if (intent && intent !== target.expected) {
        issues.push({rel:target.rel, phase:'beforeCommit', kind:'changed'});
        continue;
      }
      const {issue} = await readTarget(dir, target, read, 'beforeCommit');
      if (issue) issues.push(issue);
    }
  }
  // Let all reads settle before recovery can start changing these files.
  await Promise.all([inspect(), inspect()]);
  if (issues.length) throw verificationError(issues.sort((a,b) => a.rel.localeCompare(b.rel)));
}

module.exports = { binary, isDeployment, buildVerificationTargets, verifyDeployment, readTarget, verificationError };
