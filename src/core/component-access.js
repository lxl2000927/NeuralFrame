'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const atomicJsonSync=require('./atomic-json-sync');

const apiOrigin='https://api.github.com';
function quotaOf(response) {
  const h=response.headers;
  if (!h?.get) return;
  const numbers=['limit','remaining','reset'].map(k=>h.get('x-ratelimit-'+k));
  if (!numbers.every(v=>v!==null && /^\d+$/.test(v))) return;
  const [limit,remaining,reset]=numbers.map(Number);
  if (!Number.isSafeInteger(limit) || !limit || remaining>limit || !Number.isSafeInteger(reset*1000)) return;
  return {limit,remaining,resetAt:reset*1000};
}

// Only the release-metadata client may use this wrapper. Do not carry a
// credential through a redirect, into a mirror or into a downloadable asset.
function metadataFetcher(fetcher,token) {
  if (!token) return fetcher;
  return async (url,options={})=>{
    const target=new URL(url);
    if (target.origin!==apiOrigin || target.username || target.password ||
        !(target.pathname.startsWith('/repos/') || target.pathname==='/rate_limit'))
      return fetcher(url,options);
    try {
      return await fetcher(url,{...options,redirect:'error',credentials:'omit',cache:'no-store',
        headers:{...options.headers,Authorization:'Bearer '+token}});
    } catch {
      options.signal?.throwIfAborted();
      throw Error('GitHub API 连接失败');
    }
  };
}
function validToken(value) {
  return typeof value==='string' && /^(ghp_|github_pat_)[a-zA-Z0-9_]{20,240}$/.test(value);
}
function createAccess(userData,storage,platform=process.platform) {
  const file=path.join(userData,'component-github.json');
  function available() {
    try {
      return !!storage?.isEncryptionAvailable() && (platform!=='linux' ||
        ['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(storage.getSelectedStorageBackend?.()));
    } catch {return false;}
  }
  function status() {
    return {configured:fs.existsSync(file),available:available()};
  }
  function record() {
    if (fs.statSync(file).size>16384) throw Error();
    const data=JSON.parse(fs.readFileSync(file,'utf8'));
    if (!/^[a-f0-9-]{36}$/.test(data.revision)) throw Error();
    return data;
  }
  function current(revision) {
    if (!fs.existsSync(file)) return !revision;
    try {return record().revision===revision;}
    catch {return false;}
  }
  function read() {
    if (!fs.existsSync(file)) return {};
    try {
      if (!available()) throw Error();
      const {encrypted,revision}=record();
      const token=storage.decryptString(Buffer.from(encrypted,'base64'));
      if (!validToken(token)) throw Error();
      return {token,revision};
    } catch {return {problem:'locked'};}
  }
  let change=0;
  function clear() {
    change++;
    try {fs.unlinkSync(file);} catch (e) {if(e.code!=='ENOENT') throw e;}
  }
  async function update(value,fetcher) {
    if (value===null) {
      clear();
      return {ok:true,access:status()};
    }
    const token=typeof value==='string'?value.trim():'';
    if (!validToken(token)) return {ok:false,code:'invalid'};
    if (!available()) return {ok:false,code:'locked'};
    const version=++change;
    let quota;
    try {
      const response=await metadataFetcher(fetcher,token)(apiOrigin+'/rate_limit',{
        headers:{Accept:'application/vnd.github+json','User-Agent':'NeuralFrame-Component-Library'},
        signal:AbortSignal.timeout(12000)});
      await response.body?.cancel();
      if (response.status===401) return {ok:false,code:'invalid'};
      quota=quotaOf(response);
      if (!response.ok || !quota || quota.limit<=60) return {ok:false,code:'verify'};
    } catch {return {ok:false,code:'verify'};}
    if (version!==change || !available()) return {ok:false,code:'locked'};
    const encrypted=storage.encryptString(token).toString('base64');
    atomicJsonSync(fs,file,{revision:crypto.randomUUID(),encrypted},{mode:0o600,flush:true});
    return {ok:true,access:status(),quota};
  }
  return {status,read,current,update,clear};
}
module.exports={createAccess,metadataFetcher,quotaOf};
