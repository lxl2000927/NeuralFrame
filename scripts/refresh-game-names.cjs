'use strict';

// Developer-only refresh from Wikidata. The desktop app ships a single offline
// table and never sends the library, installed paths or filenames to a service.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const languages=['zh-cn','zh-hans','zh','zh-sg','zh-hant','zh-tw','zh-hk','zh-mo','zh-my'];
const queries={
  // Preserve a delisted edition's exact App ID for people who still own it.
  // Do not trust all deprecated identifiers or infer a title from the folder.
  steam:'{ ?game wdt:P1733 ?key . } UNION { VALUES (?game ?key) { (wd:Q121302309 "2586520") } ?game p:P1733/ps:P1733 ?key . }',
  gog:'?game (wdt:P12727|p:P2725/pq:P12727) ?key .',
  xbox:'?game wdt:P5885 ?key .',
  epic:'?game wdt:P6278 ?key .',
  windows:'?game wdt:P31 wd:Q7889 ; wdt:P400 wd:Q1406 .'
};
const idPattern={
  steam:/^[1-9]\d{0,11}$/,gog:/^[1-9]\d{0,11}$/,xbox:/^[a-z0-9]{12}$/,epic:/^[a-z0-9][a-z0-9_-]{1,159}$/
};
async function fetchRows(group) {
  const url=new URL('https://query.wikidata.org/sparql');
  url.searchParams.set('format','json');
  url.searchParams.set('query','SELECT DISTINCT ?game '+(group==='windows' ? '' : '?key ')+'?en ?label WHERE {\n '+
    queries[group]+'\n ?game rdfs:label ?en ; rdfs:label ?label .\n FILTER (lang(?en) IN ("en","mul"))\n FILTER (lang(?label) IN ('+
    languages.map(l=>JSON.stringify(l)).join(',')+'))\n}');
  const response=await fetch(url,{signal:AbortSignal.timeout(75000),headers:{
    'User-Agent':'NeuralFrame (https://github.com/lxl2000927/NeuralFrame) build-time CC0 game names',
    Accept:'application/sparql-results+json'
  }});
  if (!response.ok) throw Error('Wikidata returned HTTP '+response.status+' for '+group);
  return (await response.json()).results.bindings;
}
function valid(text) {
  return text && text.length<=160 && !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(text);
}
function build(sources) {
  const games=new Map(),owners=new Map();
  for (const group of Object.keys(queries)) for (const row of sources[group] || []) {
    const id=/^https?:\/\/www\.wikidata\.org\/entity\/(Q[1-9]\d*)$/.exec(row.game.value)?.[1];
    if (!id) continue;
    const key=row.key?.value?.toLowerCase();
    if (group!=='windows') {
      if (!key || !idPattern[group].test(key)) continue;
      // Editions can share an ID. Resolve ambiguity before picking languages.
      const tag=group+':'+key;
      owners.set(tag,!owners.has(tag) || owners.get(tag)===id ? id : null);
    }
    if (!games.has(id)) games.set(id,{keys:[],names:new Map(),storeOnly:true});
    const game=games.get(id);
    // The Microsoft Store also indexes films. An exact store ID remains
    // useful, but title matching requires Windows game or Epic evidence.
    if (group==='windows' || group==='epic') game.storeOnly=false;
    for (const field of [row.en,row.label]) {
      const name=field.value.trim(),lang=field['xml:lang'];
      if (valid(name) && (lang==='en' || lang==='mul' || languages.includes(lang))) game.names.set(lang,name);
    }
  }
  for (const [tag,id] of owners) if (id) games.get(id).keys.push(tag);
  const entries=[];
  for (const id of [...games.keys()].sort()) {
    const {keys,names,storeOnly}=games.get(id);
    const en=names.get('en') || names.get('mul');
    let zh=languages.map(lang=>names.get(lang)).find(name=>name && /\p{Script=Han}/u.test(name));
    if (!en || !zh || en===zh || (!keys.length && storeOnly)) continue;
    if (zh===names.get('zh')+' (游戏)') zh=names.get('zh');
    if (id==='Q112307228' && zh==='風暴之門') zh='风暴之门';
    entries.push({id,keys:keys.sort(),names:[zh,en],...(storeOnly && {storeOnly:true})});
  }
  return {source:'Wikidata (CC0)',schema:2,entries};
}
function format(data) {
  const {entries,...header}=data;
  return JSON.stringify(header,null,2).slice(0,-2)+',\n  "entries": [\n'+
    entries.map(entry=>'    '+JSON.stringify(entry)).join(',\n')+'\n  ]\n}\n';
}
function verify(data) {
  const rows=new Map(data.entries.map(row=>[row.id,row]));
  const keys=data.entries.flatMap(row=>row.keys);
  const floor={steam:4900,gog:1400,xbox:2000,epic:900};
  if (rows.size<7000 || rows.size!==data.entries.length || new Set(keys).size!==keys.length ||
      Object.entries(floor).some(([store,n])=>keys.filter(k=>k.startsWith(store+':')).length<n) ||
      rows.get('Q125157764')?.names[0]!=='蓝色星原：旅谣' ||
      !rows.get('Q134465660')?.keys.includes('epic:silver-palace-9c18fb'))
    throw Error('Incomplete Wikidata snapshot. Existing names were left in place.');
}
async function main() {
  const sources={};
  for (const group of Object.keys(queries)) sources[group]=await fetchRows(group);
  const data=build(sources);
  verify(data);
  const output=path.resolve(__dirname,'../src/core/game-search-names.json');
  const temporary=output+'.'+randomUUID()+'.tmp';
  try {
    fs.writeFileSync(temporary,format(data),{flag:'wx'});
    fs.renameSync(temporary,output);
  } finally { fs.rmSync(temporary,{force:true}); }
  console.log('Offline titles:',data.entries.length);
}
if (require.main===module) main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={build,format,verify};
