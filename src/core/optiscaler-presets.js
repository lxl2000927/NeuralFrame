'use strict';

// Native presets belong to the player. Only project the four parameters
// shared with the manager, never import switches, paths or arbitrary INI keys.
const fs=require('node:fs');
const path=require('node:path');
const {safePath}=require('./file-journal');
const {fields,presetsSupported}=require('../shared/optiscaler-controls');
const {getIni}=require('./feeder-config');
const {parseConfig,configText}=require('./xemfg-optiscaler');
const limit=64, maxBytes=64*1024;
const keys={dlssnr:['presetversion',...Object.keys(fields).map(key=>key.toLowerCase())]};

function parameters(bytes) {
  const text=parseConfig(new TextDecoder('utf-8',{fatal:true}).decode(bytes),keys);
  if (!text || getIni(text,'DlssNr','PresetVersion')!=='1') return null;
  const values={};
  for (const [key,allowed] of Object.entries(fields)) {
    const raw=getIni(text,'DlssNr',key)?.toLowerCase();
    if (raw==null) continue;
    const value=key==='RunBeforeSR' ? ({'1':'true','0':'false'}[raw] || raw)
      : /^\d+(?:\.\d+)?$/.test(raw) ? String(Number(raw)) : raw;
    if (allowed.includes(value)) values[key]=value;
  }
  return values;
}

// Called only for an inspected, installed host in the detail view. Bound both
// enumeration and reads so a directory full of unrelated files stays cheap.
async function inspect(gameDir,install) {
  const host=install?.optiscaler;
  if (install?.route!=='optiscaler' || !host?.installed || !presetsSupported(host.version)) return;
  const result={items:[],enabled:false};
  try {
    const exe=safePath(gameDir,install.exe),dir=path.dirname(exe);
    const config=configText(safePath(dir,'OptiScaler.ini'),{dlssnr:['enabled']});
    result.enabled=getIni(config,'DlssNr','Enabled')?.toLowerCase()==='true';
    const folder=safePath(dir,'nr-presets');
    let entries;
    try { entries=await fs.promises.opendir(folder); }
    catch (error) { if (error.code==='ENOENT') return result; throw error; }
    result.folder=folder;
    let seen=0,candidates=0;
    for await (const entry of entries) {
      if (++seen>512) { result.truncated=true; break; }
      if (!entry.isFile() || !/^.+\.ini$/i.test(entry.name) || /[<>:"/\\|?*\x00-\x1f]/.test(entry.name) ||
          /^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(entry.name)) continue;
      if (++candidates>limit) { result.truncated=true; break; }
      let handle;
      try {
        const file=safePath(folder,entry.name);
        handle=await fs.promises.open(file,'r');
        const stat=await handle.stat();
        if (!stat.isFile() || stat.nlink!==1 || stat.size<1 || stat.size>maxBytes) continue;
        const buffer=Buffer.alloc(stat.size);
        const {bytesRead}=await handle.read(buffer,0,stat.size,0);
        if (bytesRead!==stat.size) continue;
        const values=parameters(buffer);
        if (values) result.items.push({name:entry.name.slice(0,-4),values});
      } catch { /* A damaged or concurrently renamed preset does not hide the others. */ }
      finally { await handle?.close(); }
    }
    result.items.sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
  } catch { result.unavailable=true; }
  return result;
}
module.exports={inspect};
