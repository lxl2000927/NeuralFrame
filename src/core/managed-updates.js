'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const journal = require('./file-journal');
const backends = require('./backend-manager');
const compatibility = require('./compatibility');
const guards = require('./install-guards');
const { hasBackup } = require('./game-menu');
const { pathKey } = require('./path-key');
const { deploymentDetails } = require('./deployment-result');

// Components safe to auto-upgrade across already-deployed games without changing
// route, neural model architecture choice, or in-game user tuning.
const SAFE_AUTO_COMPONENTS = [
  'dlss-sr',
  'dlss-fg',
  'dlss-rr',
  'renodx-nr',
  'renodx-multipass',
  'mfg-renodx',
  'feeder'
];

function parseNumericVersion(version) {
  const m = String(version || '').match(/(\d+(?:\.\d+){1,3})/);
  return m ? m[1] : String(version || '');
}

function comparePackagesDesc(a, b, targets) {
  const fileVersion = pkg => pkg.files.find(file => targets.has(file.rel.toLowerCase() + '/' + file.bitness) &&
    /^\d+\.\d+\.\d+(?:\.\d+)?$/.test(file.version))?.version;
  const left = fileVersion(a), right = fileVersion(b);
  if (!!left !== !!right) return left ? -1 : 1;
  if (left && right) {
    const binaryOrder = require('./apply').compareVersions(right,left);
    if (binaryOrder) return binaryOrder;
  }
  const byVersion = parseNumericVersion(b.version).localeCompare(parseNumericVersion(a.version), undefined, { numeric: true });
  if (byVersion !== 0) return byVersion;
  return String(b.at || '').localeCompare(String(a.at || ''));
}

function recommendedSelectionForGame(library, dir, availablePackages, rows, saved = library.profile(dir).selected) {
  // Batch mode has no per-game cache preparation step. Respect a pending
  // pin, and leave unresolved/latest targets to the explicit game preview.
  const policies = library.profile(dir).policies || {};
  const protectedComponents = new Set();
  saved = {...saved};
  for (const [component, policy] of Object.entries(policies)) {
    if (policy.mode === 'pinned' && policy.packageId && !['encore','mfg-universal','optiscaler'].includes(component)) {
      saved[component] = policy.packageId;
    } else if (policy.mode !== 'recommended') {
      protectedComponents.add(component);
      delete saved[component];
    } else delete saved[component];
  }
  const selection = {};
  const targetFiles = new Set(rows.filter(row => row.present && row.selectionTarget)
    .map(row => row.name.toLowerCase() + '/' + row.bitness));
  const nativeFiles = new Set(rows.filter(row=>row.present && row.selectionTarget && row.nativeRuntimeTarget)
    .map(row=>row.name.toLowerCase()+'/'+row.bitness));
  const applicable = availablePackages.filter(pkg => pkg.present && pkg.compatibility?.ready &&
    pkg.files?.some(file => (pkg.compatibility.nativeOnly ? nativeFiles : targetFiles).has(file.rel.toLowerCase() + '/' + file.bitness)));

  for (const component of SAFE_AUTO_COMPONENTS) {
    if (protectedComponents.has(component)) continue;
    if (saved[component]) {
      if (applicable.some(pkg => pkg.component === component && pkg.id === saved[component])) selection[component] = saved[component];
      continue;
    }
    const candidates = applicable
      .filter(pkg => pkg.component === component)
      .filter(pkg => component !== 'dlss-fg' || pkg.compatibility.nativeOnly || /^310\.9\.(0|1|16)\.0$/.test(pkg.files?.[0]?.version || ''))
      .sort((a,b)=>comparePackagesDesc(a,b,targetFiles));
    if (candidates[0]) selection[component] = candidates[0].id;
  }

  // Respect explicit user overrides on other non-pinned components (except dlss-nr if invalid).
  for (const [component, id] of Object.entries(saved)) {
    if (!id || selection[component]) continue;
    const pkg = applicable.find(item => item.id === id && item.component === component);
    if (pkg) selection[component] = id;
  }
  return selection;
}

class ManagedGameUpdates {
  constructor({ discoverGames, getLibrary, getReviews, onApplied, withdrawnPackages = () => new Set() }) {
    this.discoverGames = discoverGames;
    this.getLibrary = getLibrary;
    this.getReviews = getReviews;
    this.onApplied = onApplied;
    this.withdrawnPackages = withdrawnPackages;
    this.pending = null;
  }

  async preview() {
    this.pending = null;
    const library = this.getLibrary();
    const reviews = this.getReviews();
    const listed = await library.list();
    const withdrawn = this.withdrawnPackages();
    const packages = (listed.packages || []).filter(pkg => !withdrawn.has(pkg.id));
    const candidates = this.discoverGames();
    const rows = [];

    for (const game of candidates) {
      const { dir, name } = game;
      if (!dir || !path.isAbsolute(dir) || !fs.existsSync(dir)) continue;
      if (!hasBackup(dir) && !fs.existsSync(path.join(dir, '_DLSS5_Backup', 'manifest.json'))) continue;

      if (journal.hasPendingRecovery(dir)) {
        rows.push({ dir, name, status: 'skipped', reason: '有中断的操作待恢复，请先在单游戏页处理。' });
        continue;
      }
      let manifest = null;
      try { manifest = backends.readManifest(dir); }
      catch (error) {
        rows.push({ dir, name, status: 'skipped', reason: error.message || '读取部署清单失败。' });
        continue;
      }
      if (!manifest) continue;

      const route = manifest.route || 'native';
      let exePath = null;
      if (manifest.game?.exe) {
        try { exePath = journal.safePath(dir, manifest.game.exe); }
        catch {
          rows.push({ dir, name, route, status: 'skipped', reason: '部署记录中的游戏主程序路径无效。' });
          continue;
        }
      }
      try {
        const record = reviews.read(dir);
        if (record.lock) {
          rows.push({ dir, name, route, status: 'skipped', reason: '已开启组件版本锁定，已跳过自动升级。' });
          continue;
        }
      } catch (error) {
        rows.push({ dir, name, route, status: 'skipped', reason: error.message });
        continue;
      }

      if (compatibility.hasAntiCheat(dir, exePath)) {
        rows.push({ dir, name, route, status: 'skipped', reason: '检测到反作弊组件，请在单游戏页单独确认。' });
        continue;
      }
      try {
        if (await guards.gameImagesInUse(dir, exePath)) {
          rows.push({ dir, name, route, status: 'skipped', reason: '游戏正在运行，请先关闭游戏。' });
          continue;
        }
        const inventory = await reviews.inventory(dir);
        const {selected:previousSelection,policies:previousPolicies} = library.profile(dir);
        const selection = recommendedSelectionForGame(library, dir, packages, inventory.rows, previousSelection);
        if (!Object.keys(selection).length) {
          rows.push({ dir, name, route, status: 'up-to-date', files: 0, changes: [] });
          continue;
        }
        const request = { kind: 'managed-batch-update', selection, previousPolicies };
        const work = () => library.apply(dir, selection, { upgradeOnly: true, previousSelection });
        const plan = await reviews.plan(dir, request, work);
        const blockers = plan.checks?.filter(check => check.level === 'block').map(check => check.reason) || [];
        if (plan.conflicts.length || blockers.length) {
          rows.push({ dir, name, route, status: 'skipped', reason: [...plan.conflicts,...blockers].join('；'), ...deploymentDetails(plan) });
          continue;
        }
        const changed = plan.rows.filter(row => row.scope === 'game' && row.action !== 'keep');
        if (!changed.length) {
          rows.push({ dir, name, route, status: 'up-to-date', files: 0, changes: [] });
          continue;
        }
        const bytes = changed.reduce((sum, row) => sum + (row.after?.size || 0), 0);
        rows.push({
          dir,
          name,
          route,
          status: 'ready',
          ...deploymentDetails(plan),
          files: changed.length,
          bytes,
          changes: changed.map(row => ({
            rel: row.rel,
            action: row.action,
            beforeVersion: row.before?.version || (row.before?.sha256 ? row.before.sha256.slice(0, 10) : null),
            afterVersion: row.after?.version || (row.after?.sha256 ? row.after.sha256.slice(0, 10) : null),
            size: row.after?.size || 0
          })),
          request,
          selection,
          previousSelection,
          signature: plan.signature
        });
      } catch (error) {
        rows.push({ dir, name, route, status: 'skipped', reason: error.message || '预览失败', ...deploymentDetails(error) });
      }
    }

    const token = crypto.randomUUID();
    this.pending = { token, rows, expires: Date.now() + 10 * 60 * 1000 };
    return {
      ok: true,
      token,
      games: rows.map(({ request: _req, selection: _sel, previousSelection: _prev, signature: _sig, ...publicRow }) => publicRow)
    };
  }

  async apply(token, selectedDirs, progress = () => {}) {
    const plan = this.pending;
    if (!plan || plan.token !== token || plan.expires < Date.now()) {
      return { ok: false, message: '批量升级预览已过期，请重新检查。' };
    }
    const reviewedDirs = new Set(plan.rows.map(row => pathKey(row.dir)));
    if (!Array.isArray(selectedDirs) ||
        !selectedDirs.every(dir => typeof dir === 'string' && path.isAbsolute(dir) && reviewedDirs.has(pathKey(dir)))) {
      return { ok: false, message: '所选游戏目录与批量升级预览不符，请重新检查。' };
    }
    this.pending = null;
    const wanted = new Set(selectedDirs.map(pathKey));
    const targets = plan.rows.filter(row => row.status === 'ready' && wanted.has(pathKey(row.dir)));
    if (!targets.length) {
      return { ok: true, games: [], updatedCount: 0 };
    }

    const library = this.getLibrary();
    const reviews = this.getReviews();
    const results = [];
    let updatedCount = 0;

    for (const [index, row] of targets.entries()) {
      const { dir, name, route, request, selection, previousSelection, signature } = row;
      progress({ dir, name, index: index + 1, total: targets.length });
      try {
        const installed = backends.readManifest(dir)?.game?.exe;
        const exePath = installed && journal.safePath(dir, installed);
        const applyChecked = async () => {
          const withdrawn = this.withdrawnPackages();
          if (Object.values(selection).some(id => withdrawn.has(id))) throw Error('所选版本已被上游撤回，请重新检查。');
          const profile = library.profile(dir);
          if (!isDeepStrictEqual(profile.selected, previousSelection) || !isDeepStrictEqual(profile.policies, request.previousPolicies))
            throw Error('游戏的组件版本选择已变化，请重新检查。');
          compatibility.assertBatchUpdateAllowed(dir, exePath);
          if (await guards.gameImagesInUse(dir, exePath)) throw Error('游戏正在运行，请先关闭游戏。');
          if (journal.hasPendingRecovery(dir)) throw Error('有中断的操作待恢复，请先在单游戏页处理。');
          return library.apply(dir, selection, { upgradeOnly: true, previousSelection });
        };
        const result = await reviews.confirmReviewed(
          dir,
          request,
          applyChecked,
          signature
        );
        if (!result?.ok) {
          results.push({dir, name, route, updated:false, error:result?.message || result?.code || '升级失败', ...deploymentDetails(result)});
          continue;
        }
        if (this.onApplied) this.onApplied(dir, result);
        updatedCount++;
        results.push({
          dir,
          name,
          route,
          updated: true,
          files: result.changed ?? row.files,
          warning: result.recordWarning
        });
      } catch (error) {
        if (error.code === 'errBatchAntiCheat') {
          results.push({dir, name, route, updated:false, status:'skipped', reason:error.message});
        } else results.push({ dir, name, route, updated: false, error: error.message || '升级失败', ...deploymentDetails(error) });
      }
    }

    const ok = results.every(item => item.updated && !item.warning);
    return {
      ok,
      updatedCount,
      games: results,
      ...(!ok && { message: '部分游戏未能完成升级，请查看列表详情。' })
    };
  }
}

module.exports = { ManagedGameUpdates, recommendedSelectionForGame };
