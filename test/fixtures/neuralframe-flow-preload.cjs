const {contextBridge,ipcRenderer}=require('electron');
const softwareRenderer = process.env.NEURALFRAME_QA_SAFE_GRAPHICS === '1';
const upstreamFixture=process.env.NEURALFRAME_QA_UPSTREAM==='1';
const silverExe='SilverPalace\\Binaries\\Win64\\SilverPalaceClient-Win64-Shipping.exe';
const primaryRel=dir=>upstreamFixture && dir==='D:\\QA\\Game' ? silverExe : 'game.exe';
let safeGraphicsPreference = softwareRenderer;
let closeToTray = false;
let rememberWindow = true;
let groupGamesByStore = false;
let historyFailure = false;
let apiSaveFailure = false;
let projectLinkFailure = false;
let nextGameMenuChoice = null;
const scanResults = new Map();
let scanCardsGate = null, releaseScanCards;
async function validateOverlay(value){
 const result=await ipcRenderer.invoke('qa-validate-overlay',value);
 if(!result.ok)throw Error(result.error);
 return result.value;
}
const audit={prepared:0,applied:0,previewed:0,requests:[],profileQueries:[],detailReads:0,statusReads:0,runtimeReads:0,detailPriorities:[],statusPriorities:[]};let downloaded=false,subscriber=()=>{};
const profiles=Object.fromEntries(['rtx40_laptop','rtx40_desktop','rtx50_desktop'].map(id=>[id,{
  id, sm:89, targetResolution:'1920x1080', nrResolutionScale:id==='rtx40_laptop'?0.75:1, nrMaxWorksets:id==='rtx40_laptop'?4:8, nrPasses:1, nrHookPoint:0
}]));
const modelOrigin = 'SmarterGamers/SmarterGamers-DLSS5-Swapper';
const selectable={kind:'selectable',ready:true,label:'可选择',reason:''};
let inventoryRows=[];
const inventoryRowsByDir=new Map();
let inventoryContext={};
let reviewedPlan, installReview;
let diagnosticBudget;
let diagnosticConflicts;
const preflightByGame=new Map();
const preflightQueueById=new Map();
const diagnosticsStatusByDir=new Map();
const favoriteDirs=new Set();
let removalVersionsQueue=[];
let removeResultQueue=[];
let componentLockFailure=null;
let inventoryLock=null, runtimeOverride=null, launchResult={ok:true}, backupAvailable;
let restoreFailure;
let diagnosticsSeq=0;
let diagnosticsPreviewQueue=[];
let diagnosticsSaveQueue=[];
const diagnosticsTokens=new Map();
const diagnosticsActiveTokenByDir=new Map();
function shapeLibraryView(payload, view) {
  if (view === 'catalog') {
    const { cache: _cache, ...rest } = payload;
    return rest;
  }
  if (view === 'engines') {
    const { cache: _cache, updates, ...rest } = payload;
    if (!updates) return rest;
    const engines=new Set(['encore','mfg-universal']);
    return {...rest,updates:{checkedAt:updates.checkedAt,errors:updates.errors,
      withdrawn:updates.withdrawn,
      candidates:updates.candidates.filter(c=>!c.stale && (engines.delete(c.component) ||
        (['encore','mfg-universal'].includes(c.component) && c.engine?.verified && c.engine?.compatible)))}};
  }
  return payload;
}
const fixtureGates = new Map();
let cancelledDetails = 0;
let componentReadSeq = 0;
function holdFixtureCall(kind) {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  fixtureGates.set(kind, {pending, finish});
}
function finishFixtureCall(kind, error) {
  fixtureGates.get(kind)?.finish(error);
  fixtureGates.delete(kind);
}
async function waitForFixtureCall(kind, onWait) {
  const gate = fixtureGates.get(kind);
  if (!gate) return false;
  onWait?.();
  const error = await gate.pending;
  if (error) throw Error(error);
  return true;
}
const pending={kind:'pending',ready:false,label:'已入库 · 等待适配',reason:''};
const routeManaged={kind:'route',ready:false,label:'由安装路线成组管理',reason:''};
let checkedAt = null;
const libraryUpdates = () => ({checkedAt,errors:[],candidates:checkedAt
  ? [{id:'rankftw-sf-qa',component:'dlss-nr',provider:'rhi-nr',repo:'RankFTW/rhi-repo',tag:'dlssnr-310.8.SF-v2',name:'nvngx_dlssnr_310.8.SF-v2.zip',size:116693212,downloadable:true,compatibility:selectable},
     ...['310.9.16','310.8.0-RTX40','310.8.SF','310.8.Lecram','310.8.0'].map(tag=>({id:'nr-'+tag,component:'dlss-nr',provider:'rhi-nr',repo:'RankFTW/rhi-repo',tag:'dlssnr-'+tag,name:'nvngx_dlssnr_'+tag+'.zip',size:2048,downloadable:true,compatibility:selectable})),
     {id:'sr-test',component:'dlss-sr',repo:'example/sr-only',tag:'v3.7.20',size:2048,downloadable:true,compatibility:selectable},
     {id:'sr-matched',component:'dlss-sr',repo:'example/sr-only',tag:'v3.7.10',size:2048,downloadable:true,cachedPackageId:'qa-sr',compatibility:selectable},
     {id:'mfg-test',component:'mfg-renodx',repo:'mavismmg/MFGAdaUnlock-RenoDx',tag:'1.9.0',size:2048,downloadable:true,compatibility:pending,cachedPackageId:audit.pendingDownloaded?'qa-mfg':undefined},
     {id:'feeder-test',component:'feeder',repo:'jlrouzies-fr/DLSS5-Feeder',tag:'1.20',size:2048,downloadable:true,compatibility:routeManaged}] : []});
const catalogModels = () => [
  {id:'310.8.SF-v2', name:'310.8.SF-v2 · NeuralFrame', upstreamRepo:modelOrigin, version:'310.8.0.0', sha256:'a'.repeat(64), architectures:['89'], downloadable:true, availableOnDisk:!!audit.sfDownloaded},
  {id:'310.8.SF-v2-rankftw', name:'310.8.SF-v2 · RankFTW', upstreamRepo:'RankFTW/rhi-repo', version:'310.8.2.0', sha256:'e'.repeat(64), architectures:['89'], downloadId:'rankftw-nr-310.8.SF-v2', downloadable:true, availableOnDisk:!!audit.rankSfDownloaded},
  {id:'310.8.0-RTX40', name:'Early Ada', sha256:'f'.repeat(64), architectures:['89'], availableOnDisk:false},
  {id:'310.9.16', name:'DLSS 5 NR 310.9.16.0 · RankFTW', version:'310.9.16.0', sha256:'d'.repeat(64), architectures:['89'], downloadId:'rankftw-nr-310.9.16', downloadable:true, availableOnDisk:!!audit.rankDownloaded},
  {id:'310.8.SF', name:'ShortFuse v1', sha256:'b'.repeat(64), architectures:['89'], availableOnDisk:false},
  {id:'310.8.Lecram', name:'Lecram', sha256:'c'.repeat(64), architectures:['120'], availableOnDisk:!!audit.lecramImported},
  {id:'stock', name:'Stock', sha256:null, architectures:['120'], availableOnDisk:false}
];
const jobListeners=new Set();
let externalRevision=0;
let uiLanguage=process.env.NEURALFRAME_QA_LANGUAGE || 'zh';
let recentRows=[],historyRows=[],libraryGamesOverride=null;
let addonRows;
let notifyLibraryProgress=()=>{}, cancelLibraryTransfer;
let libraryDiscardToken, overlayInstallations=[];
function emitLibraryProgress(event, deliver=true) {
  const receivedAllBytes=event.total>0 && event.loaded>=event.total;
  libraryDiscardToken=event.stage==='download' && !receivedAllBytes ? libraryDiscardToken || crypto.randomUUID() : undefined;
  if(deliver) notifyLibraryProgress({...event,discardToken:libraryDiscardToken});
}
let overlayPrefs={theme:'blue',enabled:true,custom:null,hotkey:{key:119,mods:0}};
let overlayPrefsDamaged=false;
let hardwareCheckedAt=Date.now()-60000, hardwareFailure=false;
let overlayBridgeState={listening:true,connected:false,addon:true,game:false};
let releaseOverlayList;
const firstOverlayList=new Promise(resolve=>{releaseOverlayList=resolve});
const wuwaDir='D:\\QA\\Wuthering Waves';
let proxyState = 'active';
let runtimeSample={}, runtimeCheckedAt, runtimeExe, receiptExe, graphicsCatalog=null;
const runtimeStartedAt = new Date(Date.now()-120_000).toISOString();
let engineCatalog=false, failLibraryOnce=false, componentStatusFixture=null;
let pendingDownloads=[{name:'QA component',size:1024}];
let updateCheckGate=null, releaseUpdateCheck;
let enhancedGate, releaseEnhanced;
const downloadGates=new Map();
const cancelledDownloads=new Set();
const engineMfg={version:'1.7.2',verified:true,compatible:true,recommended:true,capabilities:{diagnosticLogging:true}};
const engineEncore={version:'2.5.1',verified:true,compatible:true,recommended:true,capabilities:{nrPassPlacement:true,dlssCustomScaleMin:33,spatialUpscaling:true}};
const engineMfgOld={...engineMfg,version:'1.7.0',recommended:false,capabilities:{diagnosticLogging:false}};
const engineEncoreOld={...engineEncore,version:'2.3.0',recommended:false,capabilities:{nrPassPlacement:false,dlssCustomScaleMin:50}};
const componentSelections = {};
const versionPolicies = new Map();
const presetRevisions = {};
const encoreConfigs = {};
const graphicsConfigs = {};
const graphicsEvidence = {};
let bundledDlssVersion = '310.9.1.0';
let presetImportResult={ok:false,cancelled:true};
let releaseDiscovery,releaseBatch,releaseLibrary;
let libraryGate;
function holdLibraryRead(){libraryGate=new Promise(resolve=>{releaseLibrary=resolve;});}
if(process.env.NEURALFRAME_QA_PAUSE_LIBRARY)holdLibraryRead();
const discoveryGate=process.env.NEURALFRAME_QA_PAUSE_SCANS ? new Promise(resolve=>{releaseDiscovery=resolve;}) : null;
const batchGate=(process.env.NEURALFRAME_QA_PAUSE_SCANS||process.env.NEURALFRAME_QA_PAUSE_BATCH) ? new Promise(resolve=>{releaseBatch=resolve;}) : null;
// ---- read-only batch scan task fixture ----
let batchTask=null;const batchListeners=new Set(),batchManual=process.env.NEURALFRAME_QA_BATCH_MANUAL==='1';
const batchNames=['Workflow test','Unconfigured game','Legacy game','Broken game','Scan fault'];
const batchName=index=>batchNames[index]||('Game '+(index+1));
const batchCopy=value=>value==null?null:JSON.parse(JSON.stringify(value));
function batchRow(index){
 const status=index===0?'supported':index===4?'error':index===3?'unsupported':'verify';
 const routes=[2,3,4].includes(index)?[]:[index===1?'feeder':'native'];
 return{name:batchName(index),exe:'game.exe',candidateCount:index===1?2:1,status,api:'DirectX 12',bitness:64,
  nativeDlss:index!==2,nativeFg:false,nativeDlssFg:false,antiCheat:index===1,routes,recommendedRoute:routes[0]||'',
  driverHint:index===2?'afmf-fullscreen':null,message:index===4?'扫描失败，请在游戏详情中重新检测。':''};
}
function batchReport(status){return{schema:'neuralframe-compatibility-report',version:1,generatedAt:new Date().toISOString(),readOnly:true,
 complete:status==='done',total:batchTask.total,...(status==='done'?{}:{scanStatus:status}),rows:batchCopy(batchTask.rows)};}
function batchEmit(payload){for(const listener of batchListeners){try{listener(batchCopy(payload))}catch{}}}
function batchFinalize(status){
 batchTask.status=status;batchTask.currentGame=null;batchTask.finishedAt=new Date().toISOString();batchTask.report=batchReport(status);
 batchEmit({taskId:batchTask.id,status,task:batchCopy(batchTask)});
}
function batchReadNext(){
 const index=batchTask.rows.length;
 batchTask.currentGame=batchName(index);
 batchEmit({taskId:batchTask.id,status:'running',total:batchTask.total,index,currentGame:batchTask.currentGame});
}
function batchPushRow(){
 if(!batchTask||batchTask.status!=='running')return false;
 const index=batchTask.rows.length;
 if(index>=batchTask.total){batchFinalize('done');return false;}
 const row=batchRow(index);const dir=batchTask.plannedDirs?.[index]||'';batchTask.rows.push(row);batchTask.rowDirs.push(dir);batchTask.currentGame=null;
 audit.batchProgress=(audit.batchProgress||[]).concat({index:index+1,row:batchCopy(row)});
 batchEmit({taskId:batchTask.id,status:'running',total:batchTask.total,index:index+1,currentGame:null,row:batchCopy(row),dir});
 if(batchTask.rows.length>=batchTask.total)batchFinalize('done');
 else batchReadNext();
 return true;
}
async function batchRun(){
 await batchGate;
 if(batchManual)return;
 for(;;){await new Promise(resolve=>setTimeout(resolve,40));if(!batchTask||batchTask.status!=='running')return;if(!batchPushRow())return;}
}
const apiOverrides = new Map();
const reshadeProxies = new Map(), installedReShadeProxies = new Map();
const installedRenderers = new Map();
let managedExpired = false;
const optiBuildChoices = new Map(), installedOptiBuilds = new Map();
const optiBuilds = [{version:'0.2.0-patch1',label:'0.2.0-patch1'}, {version:'0.10.10',label:'0.10.10 · ShyVortex 原版 · Pre-SR / MFG'},
  {version:'0.10.11',label:'0.10.11 · ShyVortex 原版 · Pre-SR / MFG'},
  {version:'0.10.11+rtxfg',label:'0.10.11 · RTXManager · 简体中文菜单'},
  {version:'0.10.17',label:'0.10.17 · ShyVortex 原版 · Pre-SR / MFG'},
  {version:'0.10.16',label:'0.10.16 · ShyVortex 原版 · Pre-SR / MFG'},
  {version:'0.10.16+rtxfg',label:'0.10.16 · RTXManager · 简体中文菜单'},
  {version:'0.9.97',label:'0.9.97 · RTXManager · 简体中文菜单'}];
const monitorModes = new Map();
const encoreTargets = {};
const encoreScenario = {hidePrimary:false,nativeFg:false};
const proxyTarget = id => ({dlss5DefaultsVersion:3,dlss5HookStage:2,dlss5ResolutionScale:id==='rtx40_laptop'?75:100,
  dlss5ResolutionScaleAuto:false,dlss5PassCount:1,dlss5UpsampleFilter:3,dlss5CharacterMask:false,dlss5UiCorrection:1,dlss5OverallIntensity:1});
const artFixture = (width,height,color='#657b73') => 'data:image/svg+xml,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${color}"/></svg>`);
const linuxUpdate = process.env.NEURALFRAME_QA_SOFTWARE_UPDATE === 'linux';
const updateFixture = linuxUpdate || process.env.NEURALFRAME_QA_SOFTWARE_UPDATE === '1';
const runningVersion = updateFixture ? '0.1.3' : '0.1.0';
let updateProgress, finishSoftwareDownload, updateApplyError,updateState;
const softwareRelease = updateFixture
  ? {current:runningVersion, latest:'0.1.4', newer:true, notes:'QA release notes', platform:linuxUpdate?'linux-appimage':'windows-setup',
    canInstall:true, staged:false, assetName:linuxUpdate?'NeuralFrame-0.1.4.AppImage':'NeuralFrame-0.1.4-Setup-x64.exe', size:4194304}
  : {current:runningVersion, latest:null, newer:false};
contextBridge.exposeInMainWorld('qa',{
 setDiagnosticBudget:value=>{diagnosticBudget=value;},
 setClipboardUnavailable:value=>{audit.clipboardUnavailable=value;},
 setDiagnosticConflicts:value=>{diagnosticConflicts=value;},
 setGraphicsPreflight:(dir,value)=>{preflightByGame.set(dir,value);},
 setManagedExpired:value=>{managedExpired=value;},
 setUpdateApplyError:value=>{updateApplyError=value;},
 setSoftwareRelease:value=>{for(const k of Object.keys(softwareRelease))delete softwareRelease[k];Object.assign(softwareRelease,value);},
 setScanResult:(dir,value)=>{if(value==null)scanResults.delete(dir);else scanResults.set(dir,value);},
 holdScanCards:()=>{scanCardsGate=new Promise(resolve=>{releaseScanCards=resolve;});},
 finishScanCards:()=>{releaseScanCards?.();releaseScanCards=undefined;scanCardsGate=null;},
 finishSoftwareDownload:()=>finishSoftwareDownload?.(),
 setSoftwareProgress:received=>{
   softwareRelease.progress={received,total:softwareRelease.size};
   updateProgress?.(softwareRelease.progress);
 },
 setPresetImport:value=>{presetImportResult=value?{ok:true,preset:value}:{ok:false,cancelled:true};},
 setPresetImportResult:value=>{presetImportResult=value;},
 setBundledDlssVersion:value=>{bundledDlssVersion=value;},
 setRecents:value=>{recentRows=value;},setLibraryGames:value=>{libraryGamesOverride=value;},
 setHistoryRows:value=>{historyRows=value;},
 setAddonRows:value=>{addonRows=value;},
 finishDiscovery:()=>releaseDiscovery?.(), finishBatch:()=>releaseBatch?.(),holdLibraryRead,finishLibrary:()=>releaseLibrary?.(),emitBatchRow:()=>batchPushRow(),batchTask:()=>batchCopy(batchTask),
 setComponentStatusFixture:value=>{componentStatusFixture=value;},
 setPendingDownloads:value=>{pendingDownloads=value;},
 holdNextUpdateCheck:()=>{updateCheckGate=new Promise(resolve=>{releaseUpdateCheck=resolve});},
 holdEnhancedPreview:()=>{enhancedGate=new Promise(resolve=>{releaseEnhanced=resolve});},
 releaseEnhancedPreview:()=>{releaseEnhanced?.();enhancedGate=null;},
 releaseUpdateCheck:()=>{releaseUpdateCheck?.();},
 holdLibraryDownload:id=>{let resolve;const pending=new Promise(r=>resolve=r);downloadGates.set(id,{pending,resolve});},
 emitLibraryProgress,
 releaseLibraryDownload:id=>{const gate=downloadGates.get(id);gate?.resolve?.();downloadGates.delete(id);},
 setEngineCatalog:value=>{engineCatalog=value;},
 failNextLibraryRead:()=>{failLibraryOnce=true;},
 setRuntimeSample:value=>{runtimeSample=value;},
 setRuntimeExe:value=>{runtimeExe=value;},
 setReceiptExe:value=>{receiptExe=value;},
 setRuntimeCheckedAt:value=>{runtimeCheckedAt=value;},
 setGraphicsCatalog:value=>{graphicsCatalog=value;},
 setGraphicsEvidence:(dir,value)=>{graphicsEvidence[dir]=value;},
 setGraphicsOnDisk:(dir,patch)=>Object.assign(graphicsConfigs[dir] || {},patch),
 setOverlayPreferences:async patch=>{overlayPrefs=await validateOverlay({...overlayPrefs,...patch});},
 readOverlayPreferences:()=>overlayPrefs,
 damageOverlayPreferences:()=>{overlayPrefsDamaged=true;},
 setOverlayBridge:patch=>Object.assign(overlayBridgeState,patch),
 setHardwareFailure:fail=>{hardwareFailure=fail;},
 setGroupGamesByStore:value=>{groupGamesByStore=!!value;},
 setHistoryFailure:value=>{historyFailure=!!value;},
 setApiSaveFailure:value=>{apiSaveFailure=!!value;},
 setProjectLinkFailure:value=>{projectLinkFailure=!!value;},
 setNextGameMenuChoice:value=>{nextGameMenuChoice=value;},
 setOverlayInstallations:records=>{overlayInstallations=records;},
 setEncoreScenario:value=>Object.assign(encoreScenario,value),
 setEncoreSettings:patch=>Object.assign(encoreConfigs['D:\\QA\\New'] || {},patch),
 setComponentSelection:(dir,selection)=>{componentSelections[dir]=selection},
 setInventoryRows:rows=>{inventoryRows=rows;},
 setInventoryRowsForDir:(dir,rows)=>{if(rows==null)inventoryRowsByDir.delete(dir);else inventoryRowsByDir.set(dir,rows);},
 setInventoryContext:value=>{inventoryContext=value;},
 setReviewedPlan:plan=>{reviewedPlan=plan;},
 setInstallReview:review=>{installReview=review;},
 setInventoryLock:lock=>{inventoryLock=lock;},
 setRuntimeOverride:value=>{runtimeOverride=value;},
 setLaunchResult:value=>{launchResult=value;},
 setBackupAvailable:value=>{backupAvailable=value;},
 setRestoreFailure:value=>{restoreFailure=value;},
 queueRemovalVersions:(...items)=>{removalVersionsQueue.push(...items);},
 queueRemoveResult:(...items)=>{removeResultQueue.push(...items);},
 resetRemovalFixture:()=>{removalVersionsQueue=[];removeResultQueue=[];audit.removalLoads=0;audit.removalAttempts=[];delete audit.removedVersions;},
 setComponentLockFailure:msg=>{componentLockFailure=msg || null;},
 resetComponentLockAudit:()=>{audit.componentLocks=[];componentLockFailure=null;},
 setDiagnosticsStatus:(dir,patch)=>{if(!patch)diagnosticsStatusByDir.delete(dir);else diagnosticsStatusByDir.set(dir,patch);},
 queuePreflight:(id,...items)=>{const list=preflightQueueById.get(id)||[];list.push(...items);preflightQueueById.set(id,list);},
 clearPreflightQueue:id=>{if(id)preflightQueueById.delete(id);else preflightQueueById.clear();},
 queueDiagnosticsPreview:(...items)=>{diagnosticsPreviewQueue.push(...items);},
 queueDiagnosticsSave:(...items)=>{diagnosticsSaveQueue.push(...items);},
 holdDiagnosticsPreview:key=>holdFixtureCall('diag-preview:'+key),
 finishDiagnosticsPreview:(key,error)=>finishFixtureCall('diag-preview:'+key,error),
 resetDiagnosticsFixture:()=>{diagnosticsPreviewQueue=[];diagnosticsSaveQueue=[];diagnosticsTokens.clear();diagnosticsActiveTokenByDir.clear();audit.diagnosticsPreviews=[];audit.diagnosticsSaves=[];},
 holdGameRead:holdFixtureCall,finishGameRead:finishFixtureCall,
 cancelDetails:count=>{cancelledDetails=count;},
 holdSettingsSave:()=>holdFixtureCall('closeToTray'),finishSettingsSave:error=>finishFixtureCall('closeToTray',error),
 holdThemeSave:value=>holdFixtureCall('theme:'+value),finishThemeSave:(value,error)=>finishFixtureCall('theme:'+value,error),
 bumpExternalFiles:()=>++externalRevision,
 setProxyState: state=>{proxyState=state},audit:()=>JSON.parse(JSON.stringify(audit)),releaseOverlayList:()=>releaseOverlayList(),emitJob:event=>{for(const fn of jobListeners)fn(event)},reset:()=>{downloaded=false;audit.prepared=0;audit.applied=0;audit.previewed=0;audit.requests=[]}});
contextBridge.exposeInMainWorld('lab',{
 setSafeGraphics:async on=>{safeGraphicsPreference=on;return {ok:true,on,effective:softwareRenderer || on};},
 setCloseToTray:async on=>{
   (audit.trayWrites||=[]).push(on);
   await waitForFixtureCall('closeToTray');
   closeToTray=on;
   return closeToTray;
 },
 setRememberWindow:async on=>{
   rememberWindow=!!on;
   return rememberWindow;
 },
 onWindowVisibility:fn=>{const listener=(_event,visible)=>fn(visible);ipcRenderer.on('window-visibility',listener);return()=>ipcRenderer.removeListener('window-visibility',listener);},
 previewManagedUpdates:async()=>{
   await waitForFixtureCall('managed');
   return {ok:true,token:'qa-managed',games:[
     {name:'Workflow test',dir:'D:/QA/Game',status:'ready',files:1},
     {name:'Archived',dir:'E:/Excluded/Archived',status:'ready',files:1}
   ]};
 },
 applyManagedUpdates:async(_token,dirs)=>{
   (audit.managedSelections ||= []).push(dirs);
   if(managedExpired)return {ok:false,message:'批量升级预览已过期，请重新检查。'};
   return {ok:true,updatedCount:dirs.length,games:dirs.map(dir=>({dir,name:dir.split('/').pop(),updated:true}))};
 },
 open:async dir=>{audit.openedDir=dir;return '';},
 addons:async()=>{audit.addonReads=(audit.addonReads||0)+1;return addonRows || [{path:'D:\\QA\\fixture.addon64',file:'fixture.addon64',label:'Local add-on '+externalRevision,version:'1.0',active:false}]},
 addonToggle:async (file,on)=>{
   const item=addonRows?.find(row=>row.path===file);
   if(!item || (on && item.missing))return {ok:false,message:'Missing add-on'};
   (audit.addonToggles||=[]).push({file,on});
   const prior=on && addonRows.find(row=>row.active && row.file.toLowerCase()===item.file.toLowerCase());
   if(prior)prior.active=false;
   item.active=on;
   return {ok:true,replaced:prior?.file};
 },
 history:async()=>{audit.historyReads=(audit.historyReads||0)+1;if(historyFailure)throw Error('History unavailable');return{rows:historyRows,warning:false}},
 settings:async()=>({folders:[],stateFile:'D:\\QA\\library.json',posterDir:'D:\\QA\\covers',closeToTray,rememberWindow,autoScanDrives:false,safeGraphics:safeGraphicsPreference,groupGamesByStore}),
 setGroupGamesByStore:async on=>{groupGamesByStore=!!on;(audit.groupingWrites||=[]).push(groupGamesByStore);return groupGamesByStore;},
 gameMenu:async(dir,options)=>{(audit.gameMenus||=[]).push({dir,position:options?.position||null,busy:!!options?.busy,labels:options?.labels||null});const choice=nextGameMenuChoice;nextGameMenuChoice=null;return choice;},
 hide:async dir=>{(audit.hiddenDirs||=[]).push(dir);return true;},
 setPoster:async dir=>{(audit.posterDirs||=[]).push(dir);return artFixture(60,90,'#3a86ff');},
 previewResetDeployments:async()=>({ok:true,token:'reviewed-games',games:[{dir:'D:\\QA\\Game',name:'Fixture game',files:2}]}),
 reset:async()=>{audit.settingsResets=(audit.settingsResets||0)+1;return true;},
 resetWithCache:async token=>{(audit.storageResets||=[]).push(token||null);return {ok:true,removedPackages:1,removedBytes:1024,games:token?[{dir:'D:\\QA\\Game',name:'Fixture game',restored:true}]:[]};},
 onResetProgress:()=>()=>{},
 setTheme:async value=>{
   (audit.themeWrites||=[]).push(value);
   await waitForFixtureCall('theme:'+value);
   return value;
 },
 setLang:async value=>{uiLanguage=value==='en'?'en':'zh';audit.language=uiLanguage;return uiLanguage},
 overlayPreferences:async()=>overlayPrefsDamaged ? {ok:false,code:'INVALID_OVERLAY_PREFS',error:'Overlay preferences are damaged.'} : {ok:true,value:overlayPrefs},
 saveOverlayPreferences:async patch=>{
   (audit.overlaySaves||=[]).push(patch);
   try{
     const value=await validateOverlay({...overlayPrefs,...patch});
     overlayPrefsDamaged=false;
     return {ok:true,value:overlayPrefs=value};
   }
   catch(error){return{ok:false,error:error.message};}
 },
 overlays:async()=>{
   audit.overlayReads=(audit.overlayReads||0)+1;
   await firstOverlayList;
   return {ok:true,value:{overlays:[{id:'builtin',name:'F8',builtin:true,ready:true,architecture:64}],installations:overlayInstallations,errors:[]}};
 },
 saveMonitorAddon:async bits=>({ok:[32,64].includes(bits)}),
 overlayBridge:async()=>({ok:true,value:overlayBridgeState}),
 openComponentFolder:async (dir,rel,scope)=>{audit.openedComponentFolder={dir,rel,scope};return {ok:true};},
 librarySavePolicies:async (dir,patch)=>{
   (audit.savedPolicies||=[]).push({dir,patch});
   await waitForFixtureCall('savePolicies:'+dir);
   const policies={...versionPolicies.get(dir),...patch};
   versionPolicies.set(dir,policies);
   return {ok:true,policies};
 },
 librarySelection:async (dir,includePresetRollback)=>{audit.selectionReads=(audit.selectionReads||0)+1;await waitForFixtureCall('selection');return {ok:true,selected:componentSelections[dir]||{},policies:versionPolicies.get(dir),
   ...(includePresetRollback && presetRevisions[dir] && {presetRollback:presetRevisions[dir]})};},
 libraryComponents:async (dir, view)=>{
   (audit.libraryViews||=[]).push({dir:dir||null, view:view||null});
   if(dir){
     audit.gameLibraryReads=(audit.gameLibraryReads||0)+1;
     const readRecord={id:++componentReadSeq,dir,state:'started',gated:false,resolvedAt:null};
     (audit.componentReads||=[]).push(readRecord);
     await waitForFixtureCall('components',()=>{readRecord.state='waiting';readRecord.gated=true;});
     await waitForFixtureCall('components:'+dir,()=>{readRecord.state='waiting';readRecord.gated=true;});
     const rows=inventoryRowsByDir.has(dir)?inventoryRowsByDir.get(dir):inventoryRows;
     readRecord.state='resolved';
     readRecord.resolvedAt=++componentReadSeq;
     return{ok:true,inventory:{ok:true,rows,lock:inventoryLock,...inventoryContext},profile:{selected:componentSelections[dir]||{},policies:versionPolicies.get(dir)},
     optiscalerBuilds:componentStatusFixture?.optiscalerBuilds,defaultOptiVersion:componentStatusFixture?.defaultOptiVersion,
     updates:componentStatusFixture?.updates,definitions:componentStatusFixture?.definitions || {'dlss-sr':{name:'DLSS 超分辨率'}},packages:componentStatusFixture?.packages || [{id:'qa-sr',component:'dlss-sr',version:'3.7.10',source:'example/sr-only',present:true,compatibility:selectable,
       files:[{rel:'nvngx_dlss.dll',version:'3.7.10.0',bitness:64,sha256:'a'.repeat(64)}]}],runtimePacks:componentStatusFixture?.runtimePacks||[]};}
   audit.libraryReads=(audit.libraryReads||0)+1;
   if(failLibraryOnce){failLibraryOnce=false;return{ok:false,code:'errJobBusy'};}
   if(componentStatusFixture)return shapeLibraryView({ok:true,...componentStatusFixture}, view);
   const packages = audit.sfDownloaded ? [{id:'qa-model',component:'dlss-nr',version:'310.8.0.0',source:'lxl2000927/NeuralFrame',
     files:[{rel:'nvngx_dlssnr.dll',version:'310.8.0.0',bitness:64,sha256:catalogModels()[0].sha256}],
     present:true,compatibility:{ready:true,label:'可选择',reason:''}}] : [];
   packages.push({id:'qa-sr',component:'dlss-sr',version:'3.7.10',source:'example/sr-only',
     present:true,compatibility:{ready:true,label:'可选择',reason:''}});
   packages.push({id:'qa-overlay',component:'overlay',version:'zh 1.10',source:'NeuralFrame',present:true,compatibility:{kind:'internal',ready:false,label:'随软件维护',reason:''}});
   if(audit.pendingDownloaded)packages.push({id:'qa-mfg',component:'mfg-renodx',version:'1.9.0',source:'mavismmg/MFGAdaUnlock-RenoDx',present:true,compatibility:pending});
   if(engineCatalog)packages.push(...[
     {id:'qa-engine-mfg-170',component:'mfg-universal',engine:engineMfgOld},
     {id:'qa-engine-mfg-180',component:'mfg-universal',engine:{...engineMfg,version:'1.8.0',recommended:false,optionalUpdate:true,capabilities:{...engineMfg.capabilities,diagnosticLogging:true,xeMfgStreamline:true,modFolder:true,sceneFeed:true,sceneFeedStreamline:true,xemfgOffFrame:true}}},
     {id:'qa-engine-mfg-173',component:'mfg-universal',engine:{...engineMfg,version:'1.7.3',recommended:false,capabilities:{diagnosticLogging:true,xeMfgStreamline:true}}},
     {id:'qa-engine-encore-230',component:'encore',engine:engineEncoreOld},
     {id:'qa-engine-encore-252',component:'encore',engine:{...engineEncore,version:'2.5.2',recommended:false}},
   ].map(item=>({...item,version:item.engine.version,source:'upstream/original',present:true,compatibility:routeManaged})));
   return shapeLibraryView({ok:true,definitions:{'dlss-nr':{name:'DLSS 神经渲染模型',files:['nvngx_dlssnr.dll']},'dlss-sr':{name:'DLSS 超分辨率',files:['nvngx_dlss.dll']},
     'renodx-nr':{name:'RenoDX 神经渲染插件'},'renodx-multipass':{name:'RenoDX 多通道插件'},'mfg-renodx':{name:'MFG 解锁插件 · RenoDX'},feeder:{name:'Feeder 配套组件'},overlay:{name:'F8 紧凑叠加层',internal:true}},packages,
     runtimePacks:[{id:'sr-baseline',component:'dlss-sr',name:'DLSS 超分辨率',version:'3.7.10',size:2048,downloaded:true,packageIds:['qa-sr'],compatibility:selectable},
       {id:'nr-3108',component:'dlss-nr',name:'神经渲染模型 310.8.SF-v2',version:'310.8.0.0',repository:'lxl2000927/NeuralFrame',
         upstreams:[{name:modelOrigin,url:'https://github.com/'+modelOrigin,kind:'release'}],size:165840496,downloaded:!!audit.sfDownloaded,
         packageIds:audit.sfDownloaded ? ['qa-model'] : [],files:[{path:'streamline/nvngx_dlssnr.dll',size:165840496,sha256:catalogModels()[0].sha256}],compatibility:selectable},
       ...['renodx-nr','renodx-multipass'].map(id=>({id,component:id,version:'1.0',downloaded:false,compatibility:selectable})),
       ...(engineCatalog ? [{id:'mfg-universal',component:'mfg-universal',version:'1.7.2',downloaded:true,engine:engineMfg,compatibility:routeManaged},
         {id:'encore',component:'encore',version:engineEncore.version,downloaded:true,engine:engineEncore,compatibility:routeManaged},
         ...['sm86','sm86-043-stock','sm86-043','sm86-delta','sm86-delta-043','sm86-043-bugfix2-stock','sm86-042-stock'].map((id,i)=>({
           id,component:id.includes('delta')?'sm86-delta':'sm86',name:['Dlssg_for_sm86 0.4.2 · RTXManager','Dlssg_for_sm86 0.4.3 · 原版','Dlssg_for_sm86 0.4.3 · RTXManager','Delta 0.4.2 R3','Delta 0.4.3 R1','Dlssg_for_sm86 0.4.3-bugfix2 · 原版','Dlssg_for_sm86 0.4.2 · 原版'][i],
           downloaded:id!=='sm86-043' && !id.includes('bugfix2'),size:256,version:id.includes('bugfix2')?'0.4.3-bugfix2':id.includes('043')?'0.4.3':'0.4.2',
           compatibility:id==='sm86' || id==='sm86-043' ? {...routeManaged,legacyOnly:true,gameSelectable:false,reason:'仅供维护旧安装'} : {...routeManaged,gameSelectable:true}}))] : [])],
     root:'QA',warnings:[],updates:libraryUpdates()}, view);
 },
 libraryGithubToken:async value=>{
   if (value!==null && value!=='fixture-read-only') return {ok:false,code:'invalid'};
   const access={configured:value!==null,available:true};
   const quota=value===null ? undefined : {remaining:4988,limit:5000,resetAt:Date.now()+120000};
   Object.assign(componentStatusFixture.updates,{access,quota});
   return {ok:true,access,quota};
 },
 libraryCheck:async()=>{audit.updateChecks=(audit.updateChecks||0)+1;if(updateCheckGate){await updateCheckGate;updateCheckGate=null;}checkedAt=new Date().toISOString();return{ok:true,...(componentStatusFixture?.updates || libraryUpdates())}},
 libraryApply:async(dir,token,draft,mode,presetName)=>{
   const selection = mode === 'patch'
     ? Object.fromEntries(Object.entries({...componentSelections[dir], ...draft}).filter(([,id]) => id !== ''))
     : draft;
   (audit.componentRequests||=[]).push({dir,token,selection,draft,mode,...(presetName && {presetName})});
   const dependency = componentStatusFixture?.previewDependency;
   if (!token && dependency && !audit.prepareCalls?.some(call=>call.dependencies?.includes(dependency)))
     return {ok:false,dependencies:[dependency],downloads:[{name:'QA SR 3.10.1',size:4096}]};
   if(!token)return{ok:true,preview:{token:'component-plan',dir,kind:'component-update',rows:[],conflicts:[]}};
   if(token!=='component-plan')throw Error('wrong component token');
   if(presetName) presetRevisions[dir]={id:'qa-preset-revision',name:presetName,files:1,previous:componentSelections[dir]||{}};
   else delete presetRevisions[dir];
   componentSelections[dir]={...selection};return{ok:true};
 },
 libraryRollback:async(dir,id,token)=>{
   const receipt=presetRevisions[dir];
   if(!receipt || receipt.id!==id) return {ok:false,message:'回滚记录已变化，请刷新列表'};
   if(!token) return {ok:true,preview:{token:'undo-preset',kind:'component-rollback',dir,rows:[],conflicts:[]}};
   if(token!=='undo-preset')throw Error('wrong rollback token');
   componentSelections[dir]=receipt.previous;delete presetRevisions[dir];audit.presetUndone=id;return {ok:true};
 },
 libraryDownload:async(id,options)=>{
   libraryDiscardToken=undefined;
   audit.libraryDownload=id;audit.downloadOptions=options;(audit.downloadSequence||=[]).push(id);
   const gate=downloadGates.get(id);
   if(gate?.pending) await gate.pending;
   if(cancelledDownloads.delete(id))return {ok:false,cancelled:true};
   if(id==='sr-test'){
     audit.srDownloadAttempts=(audit.srDownloadAttempts||0)+1;
     if(audit.srDownloadAttempts>1) emitLibraryProgress({stage:'download',loaded:1024,total:2048,name:'QA SR'});
     await new Promise(resolve=>{cancelLibraryTransfer=resolve});
     return {ok:false,cancelled:true,discarded:audit.cancelOptions?.discard===true};
   }
   else if(id==='qa-opti-0100') audit.opti0100=true;
   else if(id==='mfg-test') {
     audit.pendingDownloaded=true;
     return {ok:true,componentName:'MFG 多帧生成插件 · RenoDX',package:{component:'mfg-renodx',version:'1.6.0'},
       compatibility:{kind:'pending',assessment:'unsupported',ready:false,reason:'该插件只支持已核验的 DLSS-G 版本组合和对应的控制接口。'}};
   }
   else if(id==='mfg-second') audit.secondDownloaded=true;
   else if(id==='mfg-third') audit.thirdDownloaded=true;
   else if(id==='rankftw-nr-310.8.SF-v2') audit.rankSfDownloaded=true;
   else if(id==='rankftw-nr-310.9.16') {
     audit.rankAttempts=(audit.rankAttempts||0)+1;
     if(audit.rankAttempts===1) return {ok:false,message:'Fixture download interrupted'};
     audit.rankDownloaded=true;
   } else throw Error('Unexpected download ID: '+id);
   return{ok:true};
 },
 onLibraryProgress:fn=>{notifyLibraryProgress=fn;return()=>{notifyLibraryProgress=()=>{};libraryDiscardToken=undefined;}},
 libraryCancel:async options=>{
   if(options?.discard && (!libraryDiscardToken || options.discardToken!==libraryDiscardToken))return {ok:false,code:'transferChanged'};
   libraryDiscardToken=undefined;
   audit.cancelledDownload=audit.libraryDownload;audit.cancelOptions=options;
   const gate=downloadGates.get(audit.libraryDownload);if(gate)cancelledDownloads.add(audit.libraryDownload);
   cancelLibraryTransfer?.();cancelLibraryTransfer=undefined;gate?.resolve?.();downloadGates.delete(audit.libraryDownload);releaseUpdateCheck?.();
   return {ok:true};
 },
 libraryImport:async component=>{audit.importComponent=component;return {ok:false,cancelled:true}},
 libraryCleanCache:async options=>{audit.cacheCleaned=true;audit.cacheCleanOptions=options;return{ok:true,removedPackages:0,removedBytes:0}},
 libraryCacheInfo:async()=>({ok:true,cache:componentStatusFixture?.cache || {packages:[],totalBytes:0,partialBytes:0,removableBytes:0}}),
 libraryRemovalVersions:async()=>{
   audit.removalLoads=(audit.removalLoads||0)+1;
   await waitForFixtureCall('removal-load');
   if(removalVersionsQueue.length){
     const next=removalVersionsQueue.shift();
     if(next?.throw)throw Error(next.throw);
     return next;
   }
   return {ok:true,versions:[
     {id:'older',name:'OptiScaler',version:'0.9',reason:''},{id:'newer',name:'OptiScaler',version:'0.10',reason:'游戏选择或历史记录正在引用'},
     {id:'other',name:'XeMFG',version:'1.7.2',reason:''},
   ].filter(v=>!audit.removedVersions?.includes(v.id))};
 },
 libraryRemoveVersions:async ids=>{
   (audit.removalAttempts||=[]).push(ids);
   if(removeResultQueue.length){
     const next=removeResultQueue.shift();
     if(next?.throw)throw Error(next.throw);
     return next;
   }
   audit.removedVersions=ids;return{ok:true,removedVersions:ids.length};
 },
 presetExport:async preset=>{audit.presetExported=preset;return{ok:true,file:'D:\\QA\\preset.json'};},
 presetImport:async()=>presetImportResult,
 gamesBatchScan:async dirs=>{
   audit.batchScanned=dirs;audit.batchCalls=(audit.batchCalls||0)+1;
   if(batchTask&&batchTask.status==='running')batchFinalize('stopped');
   batchTask={id:'qa-batch-'+audit.batchCalls,status:'running',total:dirs.length,startedAt:new Date().toISOString(),finishedAt:null,currentGame:null,rows:[],rowDirs:[],plannedDirs:[...dirs],report:null};
   audit.batchTaskId=batchTask.id;const started=batchCopy(batchTask);
   if(dirs.length){batchReadNext();setTimeout(()=>{void batchRun();},0);}
   else batchFinalize('done');
   return{ok:true,task:started};
 },
 gamesBatchScanState:async()=>({ok:true,task:batchCopy(batchTask)}),
 gamesBatchScanStop:async taskId=>{
   audit.batchStopCalls=(audit.batchStopCalls||0)+1;
   if(!batchTask||batchTask.id!==taskId||batchTask.status!=='running')return{ok:false,message:'扫描任务已结束或已更换'};
   batchTask.stopRequested=true;batchFinalize('stopped');return{ok:true,stopping:true};
 },
 onBatchScanProgress:fn=>{batchListeners.add(fn);return()=>batchListeners.delete(fn);},
 gamesExportScan:async(report,format)=>{audit.scanExported={report,format};return{ok:true,file:'D:\\QA\\report.'+format};},
 onUpdateProgress:fn=>{updateProgress=fn;return()=>{updateProgress=undefined;};},
 onUpdateState:fn=>{updateState=fn;return()=>{updateState=undefined;};},
 setBackgroundUpdates:async enabled=>{
   softwareRelease.backgroundUpdates=enabled;
   if(enabled && !softwareRelease.staged && !softwareRelease.downloading) {
     softwareRelease.downloading=true;
     softwareRelease.backgroundTransfer=true;
     finishSoftwareDownload=cancelled=>{
       softwareRelease.downloading=false;
       softwareRelease.backgroundTransfer=false;
       if(!cancelled) softwareRelease.staged=softwareRelease.prefetched=true;
       finishSoftwareDownload=undefined;
       updateState?.({...softwareRelease});
     };
     softwareRelease.progress={received:1048576,total:softwareRelease.size};
   } else if(!enabled && softwareRelease.backgroundTransfer) finishSoftwareDownload?.(true);
   return {...softwareRelease};
 },
 downloadUpdate:async()=>{
   if(!updateFixture)return {ok:false,message:'not available'};
   updateProgress?.({phase:'download',received:1048576,total:softwareRelease.size});
   const cancelled = await new Promise(resolve=>{finishSoftwareDownload=resolve;});
   finishSoftwareDownload=undefined;
   if(cancelled)return {...softwareRelease,ok:false,message:'已取消下载。'};
   softwareRelease.staged=true;return {...softwareRelease,ok:true};
 },
 cancelUpdateDownload:async()=>{finishSoftwareDownload?.(true);},
 applyUpdate:async()=>{if(updateApplyError)return {ok:false,message:updateApplyError};audit.openedSoftware=softwareRelease.assetName;return {ok:!!softwareRelease.staged};},
 rollbackUpdate:async()=>({ok:false}),
 enhancedImportModel:async (_file,meta)=>{
   audit.imports=(audit.imports||[]).concat(meta?.expectedModelId||'any');
   if (meta?.expectedModelId !== '310.8.Lecram') return {ok:false,cancelled:true};
   audit.lecramImported=true;
   return {ok:true,model:{id:meta.expectedModelId,compatibility:{status:'incompatible'}}};
 },
 checkUpdate:async()=>({...softwareRelease}),
 scanCards:async dirs=>{audit.scans=(audit.scans||0)+dirs.length;await discoveryGate;await scanCardsGate;return dirs.map(dir=>scanResults.get(dir) || {ok:true,api:'DirectX 12'});},
 recents:async()=>{audit.recentsReads=(audit.recentsReads||0)+1;return recentRows},onJob:fn=>{jobListeners.add(fn);return()=>jobListeners.delete(fn)},scan:async dir=>{audit.scans=(audit.scans||0)+1;(audit.scannedDirs||=[]).push(dir);await discoveryGate;return scanResults.get(dir) || {ok:true,api:'DirectX 12'}},
 boot:async()=>({version:runningVersion,theme:'dark',lang:uiLanguage,safeGraphics:softwareRenderer || safeGraphicsPreference,groupGamesByStore}),library:async()=>{audit.gameLists=(audit.gameLists||0)+1;if(libraryGate){await libraryGate;}if(libraryGamesOverride)return libraryGamesOverride;return[{key:'qa',name:'Workflow test',dir:'D:\\QA\\Game',launcher:'Test fixture',favorite:favoriteDirs.has('D:\\QA\\Game'),
   ...(upstreamFixture && {name:'Silver Palace',searchAliases:['白银之城','Silver Palace'],launcher:'Standalone'}),
   poster:{url:artFixture(60,90),tall:true},tile:artFixture(160,90)},
   {key:'qa-wuwa',name:'Wuthering Waves',dir:wuwaDir,launcher:'Test fixture',favorite:favoriteDirs.has(wuwaDir),poster:{url:artFixture(60,90),tall:true},tile:artFixture(160,90)},
   {key:'qa-new',name:'Unconfigured game',dir:'D:\\QA\\New',launcher:'Test fixture',favorite:favoriteDirs.has('D:\\QA\\New'),poster:{url:artFixture(60,90,'#b95432'),tall:true},tile:artFixture(160,90,'#b95432')}]},
 toggleFavorite:async(dir,on)=>{const next=on===undefined?!favoriteDirs.has(dir):Boolean(on);if(next)favoriteDirs.add(dir);else favoriteDirs.delete(dir);return{ok:true,favorite:next};},
 openProject:async key=>{audit.projectLink=key;(audit.projectLinks||=[]).push(key);return !projectLinkFailure;},
 copyText:async value=>{
  if(audit.clipboardUnavailable) throw new Error('Clipboard unavailable');
  audit.copiedText=value;return true;
 },
 bundledDlssVersion:async()=>bundledDlssVersion,
 artFetch:async()=>({}),details:async(dir,priority)=>{
   audit.detailReads++;audit.detailPriorities.push(priority||null);
   await waitForFixtureCall('details');
   if(cancelledDetails>0){cancelledDetails--;return {ok:false,cancelled:true};}
   const primary=dir+'\\'+primaryRel(dir),exePath=encoreTargets[dir]||primary;
   const exes=[{path:primary,rel:primaryRel(dir),api:'dxgi',apiLabel:'DirectX 12',bitness:64,size:4096,hasNativeDlss:true,hasNativeDlssFg:dir!=='D:\\QA\\New'||encoreScenario.nativeFg,hasNativeFg:dir!=='D:\\QA\\New'||encoreScenario.nativeFg}];
   if(dir==='D:\\QA\\New' || (dir==='D:\\QA\\Game' && graphicsCatalog?.alternateModelTarget)) {
     exes.push({path:dir+'\\Alt\\game.exe',rel:'Alt\\game.exe',api:'dxgi',apiLabel:'DirectX 11',bitness:64,size:4096,hasNativeDlss:false,hasNativeFg:false});
     exes.push({path:dir+'\\Legacy.exe',rel:'Legacy.exe',api:'d3d9',apiLabel:'DirectX 9',bitness:32,size:4096,hasNativeDlss:false,hasNativeFg:false});
     if(encoreScenario.hideAlternate)exes.splice(1,1);
     if(encoreScenario.hidePrimary)exes.shift();
   }
   for(const exe of exes) {
     if(exe.path===primary)Object.assign(exe,graphicsEvidence[dir]);
     exe.apiOverride=apiOverrides.get(exe.path) || 'auto';
     exe.reshadeProxy=reshadeProxies.get(exe.path) || 'dxgi';
     exe.recommendedRoute=exe.hasNativeDlss ? 'native' : 'feeder';
     if (exe.rel==='Alt\\game.exe' && exe.apiOverride==='d3d12') exe.classicMfgIssue='当前程序未检测到可供 NVIDIA 补帧使用的 DLSS-G 输入。';
     if(monitorModes.has(exe.path)) exe.performanceMonitor={installed:true,...monitorModes.get(exe.path)};
   }
   return{ok:true,exePath,api:'DirectX 12',addon:'renodx-mfgunlock.addon64',launcherProtected:dir===wuwaDir,
     targetPreflightId:preflightByGame.has(dir)?dir:undefined,
     linux:graphicsEvidence[dir]?.linux,
     protonRequired:graphicsEvidence[dir]?.protonRequired,
     files:[{name:'nvngx_dlss.dll',rel:'Engine\\Plugins\\DLSS\\Binaries\\ThirdParty\\Win64\\nvngx_dlss.dll',version:dir===wuwaDir?'310.5.0.0':'3.1.30.0'},
       {name:'nvngx_dlssg.dll',rel:'Engine\\Plugins\\StreamlineCore\\Binaries\\ThirdParty\\Win64\\nvngx_dlssg.dll',version:'310.6.0.0'}],
     currentDlss:{rel:'Engine\\Plugins\\DLSS\\Binaries\\ThirdParty\\Win64\\nvngx_dlss.dll',version:dir===wuwaDir?'310.5.0.0':'3.1.30.0'},
     newDlss:bundledDlssVersion,recommendedRoute:'native',installedRoute:graphicsConfigs[dir]?.route || (encoreConfigs[dir]?'encore':audit.installedRoute),
     optiscaler:installedOptiBuilds.has(dir) ? {installed:true,version:installedOptiBuilds.get(dir),...(upstreamFixture && {
       settings:{Passes:'1',Intensity:'0.75',...(process.env.NEURALFRAME_QA_MISSING_SR && {AmpereMfgSrMode:'M-INT8'})},
       ...(process.env.NEURALFRAME_QA_MISSING_SR && {missingAcceleration:['AmpereMfgSrMode']}),
       presets:{enabled:true,folder:primary.slice(0,primary.lastIndexOf('\\'))+'\\nr-presets',items:[
         {name:'夜景',values:{WorkingScale:'0.67',Passes:'2',Intensity:'0.5'}},{name:'精细自定义',values:{}},
         ...(['0.10.16','0.10.16+rtxfg','0.10.17'].includes(installedOptiBuilds.get(dir)) ? [{name:'分轮测试',values:{Passes:'3',Pass3Style:'1',Pass2WorkingScale:'0.75'}}] : [])]}})} : undefined,
     preferredOptiVersion:optiBuildChoices.get(dir) || optiBuilds[0].version,
     ...installedRenderers.get(exePath),
     installedReShadeProxy:installedReShadeProxies.get(exePath),
     installedExe:receiptExe || encoreTargets[dir]?.slice(dir.length+1),exes};
 },
 setApiOverride:async(_dir,exe,value)=>{await waitForFixtureCall('apiSave',()=>{audit.apiPending=true;});if(apiSaveFailure)return {ok:false,message:'无法保存渲染 API 选择，请重试。'};apiOverrides.set(exe,value);return {ok:true};},
 setReshadeProxy:async(_dir,exe,value)=>{reshadeProxies.set(exe,value);return {ok:true};},
 optiscalerBuilds:async dir=>({current:optiBuildChoices.get(dir) || optiBuilds[0].version,builds:audit.opti0100 ?
   [...optiBuilds,{version:'0.10.0',label:'0.10.0 · RTXManager · 简体中文菜单'}] : optiBuilds}),
 setOptiscalerBuild:async(dir,version)=>{optiBuildChoices.set(dir,version);return version;},
 install:async(dir,exe,route,api,token,optiSettings)=>{
   (audit.installRequests||=[]).push({dir,exe,route,api,token,...(optiSettings&&{optiSettings})});
   if(!token)return{ok:true,preview:{token:'route-plan',dir,kind:'install',optionalDependencies:route==='feeder'?['lumenite']:[],rows:[{rel:'route.dll',action:'add',after:{version:'1.0'}}],conflicts:[],...installReview}};
   if(token!=='route-plan')throw Error('wrong installation token');
   const target=graphicsEvidence[dir];
   if(target?.api && exe===dir+'\\game.exe') installedRenderers.set(exe,{installedApi:api==='auto'?target.api:['d3d11','d3d12'].includes(api)?'dxgi':api,
     installedApiLabel:api==='auto'?target.apiLabel:api.startsWith('d3d')?'DirectX '+api.slice(3):api});
   if(route==='renodx'||route==='feeder') installedReShadeProxies.set(exe,api==='d3d12'?'dxgi':reshadeProxies.get(exe)||'dxgi');
   if(route==='optiscaler') installedOptiBuilds.set(dir,optiBuildChoices.get(dir) || optiBuilds[0].version);
   else installedOptiBuilds.delete(dir);
   audit.installedRoute=route;return{ok:true};
 },
 enhancedHardware:async force=>{
   if(force) audit.forcedHardware=(audit.forcedHardware||0)+1;
   await waitForFixtureCall('hardware');
   if(hardwareFailure)return {ok:false,message:'QA hardware unavailable'};
   if(force) hardwareCheckedAt=Date.now();
   return {ok:true,hardwareProfile:'rtx40_laptop',hardwareProfileSource:'detected',hardwareProfiles:profiles,
     hardware:{checkedAt:hardwareCheckedAt,gpu:graphicsCatalog?.gpu || {name:'RTX 4070 Laptop GPU',architecture:{sm:'89'}},display:{resolution:'2560x1600',refreshRateHz:audit.forcedHardware?165:60}}};
 },
 gamePreflight:async(id,selection)=>{
   (audit.preflights??=[]).push({id,selection});
   const key=selection?`${selection.index}:${selection.route}:${selection.mfgMode}`:'installed';
   await waitForFixtureCall('preflight:'+key);
   await waitForFixtureCall('preflight:'+key+':'+id);
   if(!selection && preflightQueueById.get(id)?.length){
     const next=preflightQueueById.get(id).shift();
     if(next?.throw)throw Error(next.throw);
     return next;
   }
   const fixture=preflightByGame.get(id);
   return fixture?.[key] || [];
 },
 openGraphicsSettings:async target=>{(audit.graphicsSettings??=[]).push(target);return{ok:false};},
 enhancedStatus:async(dir,override,priority)=>{
   audit.statusReads++;audit.profileQueries.push(override||null);audit.statusPriorities.push(priority||null);
   await waitForFixtureCall('status');
   const nativeRuntimeStack=dir===wuwaDir ? {indexAvailable:true,sr:{rel:'nvngx_dlss.dll',version:'310.5.0.0'},fg:{rel:'nvngx_dlssg.dll',version:'310.6.0.0'},streamline:{rel:'sl.interposer.dll',version:'2.8.0.0'}} : undefined;
   return {ok:true,exePath:encoreTargets[dir]||dir+'\\'+primaryRel(dir),launcherProtected:dir===wuwaDir,nativeRuntimeStack,graphicsRoute:graphicsConfigs[dir],
     encore:encoreConfigs[dir]?{exePath:encoreTargets[dir],installed:true,filesPresent:true,hasNativeDlss:true,version:engineCatalog?engineEncore.version:engineEncoreOld.version,engine:engineCatalog?engineEncore:engineEncoreOld,settings:encoreConfigs[dir]}:undefined,
     standaloneProfile:dir===wuwaDir?{defaults:proxyTarget('rtx40_laptop'),
       target:{...proxyTarget(override||'rtx40_laptop'),...(proxyState==='custom' && {dlss5ResolutionScale:65,dlss5CharacterMask:true})},
       saved:{...proxyTarget('rtx40_laptop'),...(proxyState==='custom' && {dlss5ResolutionScale:65,dlss5CharacterMask:true}),dlss5:true},adapterVersion:1}:null,
     hardware:{os:graphicsCatalog?.os || (upstreamFixture?'Windows 11':undefined),gpu:graphicsCatalog?.gpu || (upstreamFixture ?
       {name:'NVIDIA GeForce RTX 3060',driver:process.env.NEURALFRAME_QA_DRIVER || '580.01',architecture:{sm:'86'}} :
       {name:'RTX 4070 Laptop GPU',architecture:{sm:'89'}})},neural:{mode:'off',availableModels:catalogModels(),dependencies:{hasConsumer:audit.installedRoute==='optiscaler'}},mfg:{currentConfig:{mode:'off'},
       ...(graphicsConfigs[dir] ? {version:'other-provider'} : {}),
       ...(engineCatalog && dir===wuwaDir ? {engine:engineMfgOld,advanced:{model:1,structure:0.7,tone:0.8,character:1,characterMask:false}} : {})},
     diagnostics:{preflightId:diagnosticsStatusByDir.get(dir)?.preflightId ?? (preflightByGame.has(dir)?dir:undefined),gameName:'Workflow test',hardwareProfileLabel:'RTX 40 笔记本',resourcePreset:'auto',resourceTier:'saving',resourceLabel:'75% 省显存',graphicsApi:'DirectX 12',neuralStatus:'尚未测试',mfgStatus:'实验性支持',combinedBadge:diagnosticsStatusByDir.get(dir)?.combinedBadge ?? '尚未测试',
        ...(diagnosticsStatusByDir.get(dir)?.combinedStatus ? {combinedStatus:diagnosticsStatusByDir.get(dir).combinedStatus} : {}),
       coExecution:{vramBudget:diagnosticBudget,dllConflicts:diagnosticConflicts,dlssCompat:{summary:'游戏保留启动器校验的 DLSS 文件。神经渲染与补帧使用主程序旁的 version.dll。'}}},
     resourcePreset:graphicsCatalog?.resourcePreset || 'auto',resourceTier:'saving',autoResourceTier:'saving',
     hardwareProfile:override||'rtx40_laptop',hardwareProfileSource:override?'selected':dir==='D:\\QA\\New'?'detected':'manifest',hardwareProfiles:profiles,
     ...(graphicsCatalog?{hardwareProfileInfo:graphicsCatalog.profiles[override||'rtx40_laptop'],hardwareProfiles:graphicsCatalog.profiles,
       configuredRuntimeStack:graphicsCatalog.configuredRuntimeStack,configuredRuntimeStacks:graphicsCatalog.configuredRuntimeStacks,
       neural:{mode:graphicsCatalog.neuralMode || 'off',availableModels:graphicsCatalog.models,runtimeStacks:graphicsCatalog.stacks,...graphicsCatalog.modelStatus},
       mfg:{currentConfig:{mode:graphicsCatalog.mfgMode || 'off'},dlssg:graphicsCatalog.dlssg,
         gpuSupport:{nativeX2:true,nativeX3X4:false,unlockRequiredForX3X4:true}}}:{})};
 },
 componentRuntime:async dir=>{
   audit.runtimeReads++;
   if (runtimeOverride) return {ok:true,checkedAt:Date.now(),...runtimeOverride};
   if(dir===wuwaDir){
     if(proxyState==='error')throw Error('Fixture runtime query failed');
     if(proxyState==='stopped')return{ok:true,checkedAt:Date.now(),processState:'stopped',nr:{state:'stopped',label:'游戏未运行',detail:''},mfg:{state:'stopped',label:'游戏未运行',detail:''}};
     const settings={...proxyTarget('rtx40_laptop'),dlss5ResolutionScale:proxyState==='changed'?100:75,
       ...(proxyState==='custom' && {dlss5ResolutionScale:65,dlss5CharacterMask:true})};const ts=runtimeCheckedAt??Date.now();
     return{ok:true,checkedAt:ts,processState:'running',process:{exe:runtimeExe || dir+'\\game.exe',startedAt:runtimeStartedAt},nr:{state:proxyState==='pending'?'pending':'active',label:proxyState==='pending'?'参数等待应用':'正在执行神经渲染',detail:'当前执行计数持续增长',at:ts},
       mfg:{state:'active',label:'帧生成生效 · 提供程序 3 帧',detail:'已应用动态补帧；提供程序呈现 3 帧。',at:ts,requestedMode:'dynamic',appliedMode:'dynamic',dynamicSupported:true},
       standalone:{at:ts,enabled:true,pending:proxyState==='pending',settings,evaluations:500,failures:0,actual:proxyState==='pending'?null:{stage:2,scale:settings.dlss5ResolutionScale,passes:1,width:2560,height:1600,extentWidth:1920,extentHeight:1200,gpuMs:12.5},
         stack:{fg:'310.9.16.0',streamline:'2.14.16.0',ota:true}}};
   }
   const ts=runtimeCheckedAt??Date.now();
   return{ok:true,checkedAt:ts,processState:'running',process:{exe:runtimeExe || dir+'\\game.exe',startedAt:runtimeStartedAt},nr:{state:'unloaded',label:'尚未加载',detail:'QA fixture',at:ts},mfg:{state:'active',label:'已生效',detail:'QA fixture',at:ts,...runtimeSample}};
 },
 componentLock:async(dir,enabled)=>{
   (audit.componentLocks||=[]).push({dir,enabled});
   await waitForFixtureCall('component-lock');
   if(componentLockFailure)return{ok:false,message:componentLockFailure};
   inventoryLock=enabled?{at:new Date().toISOString()}:null;
   return{ok:true};
 },
 componentInventory:async()=>{
   if (inventoryRows === null) throw Error('fixture inventory failure');
   return {ok:!!inventoryRows,rows:inventoryRows || [],lock:inventoryLock,...inventoryContext};
 },
 launchGameExe:async(dir,exe)=>{audit.launchTarget={dir,exe};await waitForFixtureCall('launch');return launchResult;},
 restoreStatus:async dir=>{await waitForFixtureCall('backup');return {canRestore:backupAvailable ?? !!graphicsConfigs[dir]};},
 restoreGame:async(dir,token)=>{
   (audit.restoreTokens ||= []).push(token || null);
   if(restoreFailure){ const failure=restoreFailure;restoreFailure=undefined;return failure; }
   if(!token)return{ok:true,preview:{token:'restore-plan',dir,kind:'restore',lock:inventoryLock,clearedSelections:Object.keys(componentSelections[dir]||{}).length,rows:[],conflicts:[]}};
   if(token!=='restore-plan')throw Error('wrong restore token');
   inventoryLock=null;delete componentSelections[dir];versionPolicies.delete(dir);delete graphicsConfigs[dir];audit.restored=dir;return{ok:true};
 },
 enhancedApply:async(_dir,patch,token)=>{audit.requests.push({patch,token:token||null});if(enhancedGate&&!token)await enhancedGate;if(!downloaded && patch.route!=='optifg')return{ok:false,dependencies:['runtime:test'],downloads:pendingDownloads};
   if(!token){
     audit.previewed++;
     if(reviewedPlan)return{ok:true,preview:reviewedPlan};
     const rows=patch.route==='optifg'?[{rel:'OptiScaler.ini',action:'replace'}]:[{rel:'QA.dll',action:'add',after:{version:'1.0'}}];
     if(patch.route==='encore' && Array.isArray(patch.encore.runtimeFiles)){
       rows[0]={rel:'version.dll',action:'add',purpose:'required'};
       if(patch.encore.runtimeFiles.includes('sr'))rows.push({rel:'nvngx_dlss.dll',action:'keep',purpose:'reuse'});
       if(patch.encore.runtimeFiles.includes('nr'))rows.push({rel:'nvngx_dlssnr.dll',action:'add',purpose:'optional'});
     }
     return{ok:true,preview:{token:'confirmed-plan',dir:_dir,kind:'enhanced',rows,conflicts:[]}};
   }
   if(token !== (reviewedPlan?.token ?? 'confirmed-plan')) throw Error('wrong preview token');
   audit.applied++;
   if(patch.replaceComponentModel && patch.expectedComponentModel === componentSelections[_dir]?.['dlss-nr']) delete componentSelections[_dir]['dlss-nr'];
   if(patch.performanceMonitor!==undefined)monitorModes.set(patch.exePath,typeof patch.performanceMonitor==='number'
     ? {mode:patch.performanceMonitor,corner:1} : {mode:1,corner:1,...monitorModes.get(patch.exePath),...patch.performanceMonitor});
   if(patch.route==='xemfg') {
     const previous=graphicsConfigs[_dir]?.route==='xemfg' ? graphicsConfigs[_dir] : {};
     graphicsConfigs[_dir]={route:'xemfg',exePath:patch.exePath,filesPresent:true,providerVersion:'1.7.2',...previous,
       ...(patch.graphics?.xeMode && {xeMode:patch.graphics.xeMode}),
       ...(patch.graphics?.multiplier ? {multiplier:patch.graphics.multiplier,enabled:true,dynamic:false} : {})};
   }
   if(patch.route==='xemfg-optiscaler')graphicsConfigs[_dir]={route:patch.route,exePath:patch.exePath,providerVersion:'1.7.2',filesPresent:true,upgradeHost:patch.graphics?.upgradeHost || graphicsConfigs[_dir]?.upgradeHost};
   if(patch.route==='optifg')graphicsConfigs[_dir]={route:patch.route,exePath:patch.exePath,providerVersion:'0.2.0-patch1',filesPresent:true,
     enabled:graphicsConfigs[_dir]?.route==='optifg' ? graphicsConfigs[_dir].enabled : true,engine:'FSR FG',neural:false};
   if(['anr','anr-addon','sm86','sm86-delta'].includes(patch.route))
     graphicsConfigs[_dir]={route:patch.route,exePath:patch.exePath,filesPresent:true,...patch.graphics};
   if(patch.route==='encore'){encoreConfigs[_dir]={...patch.encore,neuralMode:patch.neuralMode,neuralModelId:patch.neuralModelId,mfgMode:patch.mfgMode};encoreTargets[_dir]=patch.exePath;}return{ok:true}},
 componentPrepare:async(dependencies,options)=>{if(dependencies?.includes('runtime:nr-3108'))audit.sfDownloaded=true;audit.prepared++;audit.prepareOptions=options;(audit.prepareCalls||=[]).push({dependencies,options});if(dependencies?.includes('lumenite'))return{ok:false,message:'LumeniteFX offline'};subscriber({name:'QA component',stage:'ready'});downloaded=true;return{ok:true}},componentCancelPrepare:async options=>{audit.prepareCancelOptions=options;return {ok:true};},onComponentProgress:fn=>{subscriber=fn;return()=>{subscriber=()=>{}}},
 addGame:async()=>{audit.addGameCalls=(audit.addGameCalls||0)+1;return{ok:true,dir:'D:\\QA\\Game'}},addGameByPath:async dir=>{audit.droppedDirectory=dir;return dir},addFolder:async()=>true,
 previewDiagnostics:async (dir, mode='share', activity='')=>{
   const resolvedMode=mode==='full'?'full':'share';
   (audit.diagnosticsPreviews||=[]).push({dir, mode:resolvedMode, activity:activity ?? ''});
   await waitForFixtureCall('diag-preview:'+resolvedMode);
   await waitForFixtureCall('diag-preview:'+dir+':'+resolvedMode);
   if(diagnosticsPreviewQueue.length){
     const next=diagnosticsPreviewQueue.shift();
     if(next?.ok && typeof next.shareToken==='string' && next.shareToken){
       diagnosticsTokens.set(next.shareToken, {dir, mode:resolvedMode});
       diagnosticsActiveTokenByDir.set(dir, next.shareToken);
     }
     return next;
   }
   const shareToken='diag-'+resolvedMode+'-'+(++diagnosticsSeq);
   const previewText=resolvedMode==='full'
     ? ['NeuralFrame Full Diagnostics', 'GameDir: '+dir, 'UserProfile: C:\\Users\\Tester', 'LogSource: ReShade.log (12 KB)',
         activity ? 'SessionActivity:\n'+activity : 'SessionActivity: (none)'].join('\n')
     : await ipcRenderer.invoke('qa-share-report',dir);
   diagnosticsTokens.set(shareToken, {dir, mode:resolvedMode});
   diagnosticsActiveTokenByDir.set(dir, shareToken);
   return {ok:true, previewText, shareToken};
 },
 discardDiagnosticsPreview:async token=>{
   const entry=diagnosticsTokens.get(token);
   if(!entry)return false;
   (audit.diagnosticsDiscards||=[]).push({...entry,token});
   if(diagnosticsActiveTokenByDir.get(entry.dir)===token)diagnosticsActiveTokenByDir.delete(entry.dir);
   return diagnosticsTokens.delete(token);
 },
 saveDiagnostics:async (dir, activity='', mode='share', shareToken)=>{
   const resolvedMode=mode==='full'?'full':'share';
   (audit.diagnosticsSaves||=[]).push({dir, activity:activity ?? '', mode:resolvedMode, shareToken:shareToken || null});
   if(diagnosticsSaveQueue.length) return diagnosticsSaveQueue.shift();
   if(activity) return {ok:false, message:'保存请求不应携带原始活动日志。'};
   const record=shareToken && diagnosticsTokens.get(shareToken);
   if(!record || record.dir!==dir || record.mode!==resolvedMode || diagnosticsActiveTokenByDir.get(dir)!==shareToken){
     return {ok:false, message:'诊断预览令牌已过期或不匹配，请重新预览。'};
   }
   diagnosticsTokens.delete(shareToken);
   diagnosticsActiveTokenByDir.delete(dir);
   return {ok:true, file:'D:\\QA\\diagnostics-'+resolvedMode+'.txt'};
 },
 pathForFile:file=>file?.path||'',window:async()=>{}
});
