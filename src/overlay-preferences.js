'use strict';
const fs=require('node:fs'),path=require('node:path'),{EventEmitter}=require('node:events');
const events=new EventEmitter();
const defaults=()=>({enabled:true,theme:'blue',hotkey:{key:119,mods:0},custom:null});
function validKey(key){return Number.isInteger(key)&&key!==118&&((key>=48&&key<=90)||(key>=112&&key<=135)||[32,33,34,35,37,38,39,40,45,46].includes(key));}
// A custom theme is one accent colour plus a label; every other shade in the
// panel is derived from it, so there is nothing else to store or validate.
function validCustom(c){
  return c===null||c===undefined||(typeof c==='object'&&/^#[0-9a-f]{6}$/i.test(c.accent||'')&&
    typeof c.name==='string'&&c.name.trim().length>0&&c.name.length<=32);
}
function validate(v){
  const normalizedTheme = v && v.theme === 'green' ? 'blue' : v && v.theme;
  if(!v||typeof v.enabled!=='boolean'||!['blue','teal','purple','custom'].includes(normalizedTheme)||!v.hotkey||!validKey(v.hotkey.key)||!Number.isInteger(v.hotkey.mods)||v.hotkey.mods<0||v.hotkey.mods>7)throw Error('Invalid overlay settings. F7, Home and Escape are reserved; Windows-key shortcuts are not supported.');
  if(!validCustom(v.custom))throw Error('Invalid custom overlay theme. Pick a colour and give it a name.');
  // Selecting a theme that was never created would leave the panel unstyled.
  if(normalizedTheme==='custom'&&!v.custom)throw Error('Create a custom theme before selecting it.');
  const custom=v.custom?{accent:v.custom.accent.toLowerCase(),name:v.custom.name.trim()}:null;
  return {enabled:v.enabled,theme:normalizedTheme,hotkey:{key:v.hotkey.key,mods:v.hotkey.mods},custom};
}
function write(file, value) {
  const temp = file + '.tmp';
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.writeFileSync(temp, JSON.stringify(value), {mode:0o600});
  fs.renameSync(temp, file);
}
function read(dir, {migrateHotkey = false} = {}) {
  const file = path.join(dir, 'overlay-preferences.json');
  let content;
  try { content = fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return defaults(); throw error; }
  let value, reserved;
  try {
    const parsed = JSON.parse(content.replace(/^\uFEFF/, ''));
    reserved = parsed?.hotkey?.key === 118;
    if (reserved) parsed.hotkey = defaults().hotkey;
    value = validate(parsed);
  } catch (error) {
    throw Object.assign(Error('Overlay preferences are damaged.', {cause:error}), {code:'INVALID_OVERLAY_PREFS'});
  }
  if (reserved && migrateHotkey) write(file, value);
  return value;
}
function save(dir,patch){
  if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(k=>!['enabled','theme','hotkey','custom'].includes(k)))throw Error('Invalid overlay preference');
  let base;
  try{base=read(dir);}catch(error){if(error.code!=='INVALID_OVERLAY_PREFS')throw error;base=defaults();}
  const value=validate({...base,...patch});
  write(path.join(dir,'overlay-preferences.json'), value);
  events.emit('change',dir,value);return value;
}
module.exports={defaults,validate,validKey,read,save,events};
