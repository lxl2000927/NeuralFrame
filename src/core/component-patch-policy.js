'use strict';
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {PROVIDERS} = require('./component-definitions');
const pe = require('./pe');
const packs = require('./runtime-catalog.json').packs;
const opti = require('./optiscaler-0100.json');
const companion = require('./optiscaler-0997.json').streamline;
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const digestPattern = /^[a-f0-9]{64}$/;
const commonSm = {branch:'0.4',patch:3,markers:['sm86_backend'],abi:'2a61969de2adb468e52e6f8f8167040e49687b82a396f0afbcd5c80ff41b253a'};
const bundleShape = '70fbe09e744554983219dd066bd228f2f0428c8d552a5e7a833c1c022eb7d4f2';
// These are loader interfaces and archive layouts of the reviewed reference
// builds. Future bytes are never added to the bundled recommended versions.
const rules = {
  universal:{component:'mfg-universal',branch:'1.7',patch:3,host:'MFGUnlocker.dll',name:/^MFGUnlocker-v(\d+\.\d+\.\d+)\.zip$/,
    shape:'cbb6d296431d5f2e48f8a2c24e45c8667cb8173a91081408c3dd54ffbd7590e0',abi:'3bcd688efda48cf1f1decaff59380d7e00878e28868347a04a84ac1dabd6b4d6',
    markers:['MFGUnlocker','xemfgStandalone','xemfgStreamline','xemfgFrames','followGame','sl.interposer.dll','dlss5Preset','dlss5BlendStrength','dlss5ColorStrength','intervalLogging']},
  encore:{component:'encore',branch:'2.5',patch:2,host:'rtx-encore.dll',name:/^RTX-Encore-v(\d+\.\d+\.\d+)\.zip$/,
    shape:'05d92b370a47447296d023dcc819f330d57e1d5ffbb56c084d484c406abcac3a',abi:'f3e82fd6779b8919845a18a83bbb0758504f316d51ddddba76db360c29c23449',
    markers:['RTX Encore','configVersion','nrPass1Placement','nrPass4Placement','spatialAaQuality','dlssCustomScale','sl.interposer.dll']},
  sm86:{...commonSm,component:'sm86',template:'sm86-043-stock',host:'version.dll',name:/^dlssg-release-(\d+\.\d+\.\d+)-x64\.zip$/,
    shape:'ef7352b835889c68ae18c524a7901ead5e28d3308d8d6345dcd1712822c32f12'},
  'sm86-complete':{...commonSm,component:'sm86',template:'sm86-043',host:'entry-version/version.dll',name:/^dlssg-(\d+\.\d+\.\d+)-complete-([a-f0-9]{12})\.zip$/,shape:bundleShape},
  'sm86-delta':{...commonSm,component:'sm86-delta',template:'sm86-delta-043',host:'entry-version/version.dll',
    name:/^rtxfg-(\d+\.\d+\.\d+)-dx12-vulkan-r(\d+)(?:-hf(\d+))?-complete-([a-f0-9]{12})\.zip$/,shape:bundleShape,
    markers:['sm86_backend','DeltaForce','sl.interposer.dll'],abi:'cb20c10eef88b3cbeb8044a1f24b12cfa5d19645cbef480e8cab2f6a29636f90'},
  'optiscaler-presr':{component:'optiscaler',branch:'0.10',patch:0,host:'dxgi.dll',name:/^optiscaler-nr-(\d+\.\d+\.\d+)-base-([a-f0-9]{12})\.zip$/,
    shape:'cf440d63543c0fc57a14895a6ab76947618202a5e4f2f8b941ef125c3e3a5693',abi:'c46a1508df6d561c4a9dc0207b7388aca3c7eceff42928515fe4d0d325c985db',
    markers:['DlssNr','OptiScaler.ini','ProcessFilter','EnableDlssInputs','sl.interposer.dll']}
};
function publishedBuild(c) {
  const rule = Object.hasOwn(rules,c.provider) && rules[c.provider];
  if (!rule || c.component!==rule.component || c.prerelease || c.stale || c.withdrawn || !digestPattern.test(c.sha256) ||
      !Number.isSafeInteger(c.size) || c.size<=0 || c.size>512*1024*1024) return null;
  const match = rule.name.exec(c.name), repo = PROVIDERS[c.provider].repo;
  if (!match || (c.repo && c.repo!==repo) || !match[1].startsWith(rule.branch+'.')) return null;
  const version=match[1], patch=version.split('.').pop();
  if (!/^(?:0|[1-9]\d{0,5})$/.test(patch)) return null;
  const delta=c.provider==='sm86-delta', grouped=!!PROVIDERS[c.provider].releaseTag;
  const revision=delta ? '+rtxfg.'+match[2]+(match[3]?'.hf'+match[3]:'') : '';
  if (+patch<rule.patch || (delta && (!/^[1-9]\d{0,3}$/.test(match[2]) || (match[3] && !/^[1-9]\d{0,3}$/.test(match[3]))))) return null;
  const tag=grouped?'payloads':c.provider==='sm86'?version:'v'+version;
  if (c.tag!==tag || c.url!=='https://github.com/'+repo+'/releases/download/'+tag+'/'+c.name ||
      (grouped && match.at(-1)!==c.sha256.slice(0,12)) || (c.version && c.version!==version+revision)) return null;
  const prefix=c.provider==='sm86-complete' ? 'dlssg-'+version : delta ? c.name.split('-complete-')[0] : '';
  const newer=+patch>rule.patch || (delta && (+match[2]>1 || (+match[2]===1 && +match[3]>0)));
  return {rule,version:version+revision,baseVersion:version,prefix,newer};
}
function offer(c) {
  const runtime = require('./runtime-release-policy').offer(c);
  if (runtime) return runtime;
  const build=publishedBuild(c);
  return build?.newer ? build : null;
}
function bundledMember(name,prefix) {
  if (!prefix) return name;
  if (!name.startsWith(prefix+'-')) return null;
  const match=/^([a-z0-9_-]+)-[a-f0-9]{12}\/(.+)$/.exec(name.slice(prefix.length+1));
  return match && match[1]+'/'+match[2];
}
function expectedFiles(rule) {
  if (rule.template) {
    const pack=packs.find(p=>p.id===rule.template);
    const prefix=rule.template==='sm86-043'?'dlssg-0.4.3':rule.template==='sm86-delta-043'?'rtxfg-0.4.3-dx12-vulkan-r1':'';
    return pack.files.map(f=>({...f,key:bundledMember(f.archivePath,prefix),dest:f.path.slice(('enhanced/'+pack.id+'/').length)}));
  }
  if (rule.component==='optiscaler') return opti.files.map(f=>({...f,key:f.path,dest:f.path}));
  return [{key:rule.host,dest:rule.host}];
}
const reasons = {
  layout:'发布包的文件布局或依赖有变化，需要核对部署方式。',
  binary:'组件的架构、加载接口、配置协议或文件版本与已适配系列不一致。',
  files:'配套配置、声明或运行库发生变化，需要核对后再应用。',
  plugin:'插件指纹已变化，需要核对宿主、控制接口及驱动兼容性。',
  signer:'未能验证该发行渠道的发布者签名。',
  companion:'尚未确认此 OptiScaler 构建使用已适配的私有 Streamline 组合。',
  preparation:'主包已下载，配套运行库尚未通过完整校验，可重新核验。'
};
async function publisherMatches(file,signal,publicKey='AlBkq8AM888tdZBoPjeJrhyqB7ndqa/zI+wE8lBW7B4=') {
  if (process.platform!=='win32') return false;
  const shell=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script="$s=Get-AuthenticodeSignature -LiteralPath $env:NF_PATCH_SIGNED_FILE; if ($s.Status -ne 'Valid') {exit 1}; " +
    "$key=[Convert]::ToBase64String([Security.Cryptography.SHA256]::Create().ComputeHash($s.SignerCertificate.GetPublicKey())); " +
    "if ($key -ceq $env:NF_PATCH_SIGNER_KEY) {exit 0}; exit 1";
  try {
    // A parent PowerShell 7 session can export an incompatible security module.
    await promisify(execFile)(shell,['-NoProfile','-NonInteractive','-Command',script],{
      env:{...process.env,PSModulePath:path.join(path.dirname(shell),'Modules'),NF_PATCH_SIGNED_FILE:file,NF_PATCH_SIGNER_KEY:publicKey},windowsHide:true,timeout:20000,signal});
    return true;
  } catch { signal?.throwIfAborted(); return false; }
}
// The distribution pairs this base with the private Encore FG runtime. Read
// both official manifests, then verify the companion ZIP itself on preparation.
async function matchesCompanion(c,fetcher,signal) {
  const get=async file=>{
    const res=await fetcher('https://raw.githubusercontent.com/pandaligx/RTX-FG-Manager/main/rust/'+file,
      {signal:signal?AbortSignal.any([signal,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000)});
    if (!res.ok || Number(res.headers.get('content-length'))>2*1024*1024) throw Error('catalog unavailable');
    return (await require('./download-sources').bounded(res,2*1024*1024)).toString('utf8');
  };
  try {
    // The base ZIP omits its private runtime and has no dependency manifest.
    // The distributor defines that pairing in these two small source files.
    // Ignore formatting, commentary and tests when comparing the reviewed wiring.
    const wiring=async (file,expected)=>{
      const source=(await get(file)).split('#[cfg(test)]')[0].replace(/^\s*\/\/.*$/gm,'').replace(/\s+/g,'');
      return hash(source)===expected;
    };
    const [catalog,runtimes,assembly,binding]=await Promise.all([get('cloud-catalog.json').then(JSON.parse),
      get('assets/runtime-files.json').then(JSON.parse),wiring('src/cloud/opti_distribution.rs','d96d6fd8c409e21fa64eaa5b8fc4985226470b49123880743924a0daf08c707a'),
      wiring('src/runtime_files/opti_streamline.rs','362b148db8b683207e841475b31c20b60670590a58fdb9b87152bc36bf223197')]);
    const scheme='optiscaler-nr-presr-mfg',policy=catalog?.scheme_policies?.[scheme];
    return assembly && binding && policy?.ini_policy==='optiscaler_nr' && policy.parameter_profile==='optiscaler_nr_ini' &&
      catalog.packages?.some(p=>p.scheme_id===scheme && p.proxy==='dxgi.dll' && p.archive===c.name && p.sha256===c.sha256 && p.bytes===c.size && p.version===c.version) &&
      runtimes?.some(p=>p.kind==='encorefg' && p.sha256===companion.sha256 && p.bytes===companion.size);
  } catch { signal?.throwIfAborted(); return false; }
}
async function assess(c,root,{signal,fetcher=globalThis.fetch}={}) {
  const runtimes=require('./runtime-release-policy');
  const runtime=runtimes.offer(c);
  if (runtime) return runtimes.assess(runtime,root,signal,publisherMatches);
  const plan=publishedBuild(c);
  if (!plan) return null;
  const {rule,prefix}=plan, files=new Map();
  const {filesIn}=require('./component-archive'), {digest}=require('./component-library');
  for (const file of filesIn(root)) {
    const rel=path.relative(root,file).split(path.sep).join('/');
    const key=bundledMember(rel,prefix);
    if (!key || files.has(key)) return {issue:'layout'};
    files.set(key,{rel,file});
  }
  const layout=[...files.keys()].filter(p=>!(/\.(md|png|svg|html)$/i.test(p)&&!/license|notice/i.test(p))).sort();
  if (hash(JSON.stringify(layout))!==rule.shape) return {issue:'layout'};
  const host=files.get(rule.host).file;
  if (pe.interfaceDigest(host)!==rule.abi || pe.findMarkers(host,rule.markers).size!==rule.markers.length ||
      (!rule.template && pe.getFileVersion(host)?.split('.').slice(0,3).join('.')!==plan.baseVersion)) return {issue:'binary'};
  let declared;
  if (c.provider==='sm86') {
    const manifest=files.get('manifest.json').file;
    if (fs.statSync(manifest).size>1024*1024) return {issue:'files'};
    let data;
    try { data=JSON.parse(await fs.promises.readFile(manifest,'utf8')); } catch { return {issue:'files'}; }
    const bundle=data?.bundle;
    if (data?.project!=='dlssg' || data.configuration!=='Release' || bundle?.version!==plan.baseVersion ||
        bundle.runtime_packaged!==true || bundle.runtime_path!=='dlssg_sm86/runtime/nvngx_dlssg.dll' ||
        bundle.backend_path!=='dlssg_sm86/backend/sm86_backend.dll' || bundle.kernel_pack_path!=='dlssg_sm86/kernels/fg_kernels.dll' ||
        data.build_checks?.passed!==true || !Array.isArray(data.files)) return {issue:'files'};
    declared=new Map(data.files.map(f=>[f?.path,f]));
    if (declared.size!==data.files.length || declared.get(bundle.runtime_path)?.sha256!==bundle.runtime_sha256 ||
        declared.get('dlssg_sm86/sr/nvngx_dlss.dll')?.sha256!==bundle.sr_runtime_sha256) return {issue:'files'};
  }
  if (PROVIDERS[c.provider].releaseTag && !await publisherMatches(host,signal)) return {issue:'signer'};
  const members=[];
  for (const f of expectedFiles(rule)) {
    signal?.throwIfAborted();
    const {file,rel}=files.get(f.key);
    const sha256=await digest(file),size=(await fs.promises.stat(file)).size;
    if (declared && (declared.get(rel)?.sha256!==sha256 || declared.get(rel)?.size!==size)) return {issue:'files'};
    if (f.sha256 && f.sha256!==sha256 && f.key!==rule.host &&
        !(rule.template && f.dest==='dlssg_sm86/backend/sm86_backend.dll' && pe.interfaceDigest(file)==='50004b6f677d5896f48a5776b8e71469252b196ef32dd96ecc7f07f1c80a369e')) return {issue:'files'};
    members.push({rel,sha256,size});
  }
  if (c.provider==='encore' && await digest(files.get('THIRD-PARTY-NOTICES.md').file)!==require('./engine-packages').byVersion('encore','2.5.2').notice.sha256) return {issue:'files'};
  if (c.provider==='optiscaler-presr' && !await matchesCompanion(c,fetcher,signal)) return {issue:'companion'};
  return {members};
}
module.exports={offer,assess,expectedFiles,bundledMember,reasons};
