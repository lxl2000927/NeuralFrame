'use strict';

// These references are derived from the validated settings. The optional
// evidence carried by a preset can never add or change an installation target.
const key = ({kind,component,packageId}) => JSON.stringify([kind,component,packageId]);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const versionLabel = value => typeof value === 'string' && /^[a-z0-9][a-z0-9 ._+()-]{0,79}$/i.test(value) &&
  /\d/.test(value) && !/github_pat_|gh[pousr]_|token|secret/i.test(value);
const fileName = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._+-]{0,94}\.(?:dll|asi|addon32|addon64|zip)$/i.test(value) &&
  !/github_pat_|gh[pousr]_|token|secret/i.test(value);

function presetReferences({route, settings}) {
  const refs = new Map();
  function add(component, packageId, kind='package') {
    if (typeof packageId !== 'string') return;
    const row = {kind, component, packageId};
    refs.set(key(row), row);
  }
  for (const [component,value] of Object.entries(settings.components || {})) add(component,value);
  add('encore',settings.encorePackageId);
  add('mfg-universal',settings.mfgPackageId);
  add('mfg-universal',settings.graphics?.mfgPackageId);
  add('xemfg-intel',settings.graphics?.intelPackageId);
  if (route==='sm86' || route==='sm86-delta') add(route,settings.graphics?.buildId,'runtime');
  return [...refs.values()];
}

// No source URLs, absolute or relative directories, log paths, cache times,
// release descriptions or free-form package labels cross the preset boundary.
function parseBuilds(preset, input) {
  if (input === undefined) return preset;
  function invalid() { throw Error('预设组件信息无效'); }
  if (!Array.isArray(input) || input.length>32) invalid();
  const refs = new Map(presetReferences(preset).filter(r=>r.packageId).map(r=>[key(r), r]));
  const builds = input.map(item => {
    const ref = item && refs.get(key(item));
    if (!ref) invalid();
    refs.delete(key(item));
    const row = {...ref};
    if (item.version !== undefined) {
      if (!versionLabel(item.version)) invalid();
      row.version = item.version;
    }
    if (item.archiveSha256 !== undefined) {
      if (ref.kind !== 'runtime' || !digest(item.archiveSha256)) invalid();
      row.archiveSha256 = item.archiveSha256.toLowerCase();
    }
    if (item.files !== undefined) {
      if (!Array.isArray(item.files) || item.files.length>24) invalid();
      const names = new Set();
      row.files = item.files.map(file => {
        if (!fileName(file?.name) || !digest(file.sha256)) invalid();
        const name = file.name.toLowerCase();
        if (names.has(name)) invalid();
        names.add(name);
        return {name,sha256:file.sha256.toLowerCase()};
      });
    }
    return row;
  });
  return builds.length ? {...preset,builds} : preset;
}

function localEntries(library, ref) {
  const runtime = ref.kind === 'runtime';
  const items = runtime ? library.runtimePacks : library.packages;
  return (items || []).filter(p=>p.component===ref.component).map(p=>{
    const hashes = new Map();
    for (const file of p.files || []) {
      const name = (runtime ? file.path : file.rel)?.split(/[\\/]/).pop()?.toLowerCase();
      if (!fileName(name) || !digest(file.sha256)) continue;
      // Several runtime folders may contain different binaries with the same
      // basename. Do not use one arbitrarily as evidence for the other.
      hashes.set(name, hashes.has(name) ? null : file.sha256.toLowerCase());
    }
    const files = [...hashes].filter(([,sha])=>sha).map(([name,sha256])=>({name,sha256}));
    return {kind:ref.kind,component:p.component,packageId:p.id,
      available:runtime ? !!(p.downloaded || p.stored) : !!p.present,
      ...(versionLabel(p.version) && {version:p.version}),
      ...(runtime && digest(p.sha256) && {archiveSha256:p.sha256.toLowerCase()}),
      ...(files.length && files.length<=24 && {files})};
  });
}

function describeBuilds(preset, library) {
  if (!library?.ok) return preset;
  const builds = [];
  for (const ref of presetReferences(preset)) {
    if (!ref.packageId) continue;
    const match = localEntries(library,ref).find(row=>row.packageId===ref.packageId);
    if (match) builds.push(match);
  }
  return parseBuilds(preset,builds);
}

function compareBuild(wanted, local) {
  if (!wanted.packageId) return 'default';
  if (!local) return 'missing';
  if (key(wanted)!==key(local)) return 'different-package';
  // Compare like with like. A ZIP digest is never the digest of a DLL.
  const checks = [];
  if (wanted.archiveSha256) checks.push([wanted.archiveSha256,local.archiveSha256]);
  for (const file of wanted.files || []) {
    checks.push([file.sha256,local.files?.find(f=>f.name===file.name)?.sha256]);
  }
  if (checks.some(([a,b])=>b && a!==b)) return 'different-files';
  if (!checks.length || checks.some(([,b])=>!b)) return 'unknown';
  return 'match';
}

function comparePreset(preset, library, selected={}) {
  const refs = presetReferences(preset);
  if (preset.settings.componentsComplete) {
    for (const component of Object.keys(selected)) {
      if (selected[component] && !Object.hasOwn(preset.settings.components || {},component))
        refs.push({kind:'package',component,packageId:''});
    }
  }
  return refs.map(ref=>{
    const wanted = preset.builds?.find(row=>key(row)===key(ref)) || ref;
    const available = library?.ok ? localEntries(library,ref).filter(p=>p.available) : [];
    const exact = available.find(p=>p.packageId===ref.packageId);
    const local = exact || available.find(p=>p.packageId===selected[ref.component]) ||
      available.find(p=>wanted.version && p.version===wanted.version) || available[0];
    return {wanted,local,count:available.length,
      state:library?.ok ? compareBuild(wanted,local) : 'unknown'};
  });
}
module.exports = {parseBuilds,describeBuilds,comparePreset};
