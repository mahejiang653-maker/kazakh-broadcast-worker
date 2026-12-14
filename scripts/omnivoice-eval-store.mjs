import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

// Keep exact WAV bytes and the attempt ledger across evaluation processes.
// Atomic replacement leaves the previous checkpoint readable after a crash.
async function pack(value){
  if(value instanceof Blob)return {$omniBlob:Buffer.from(await value.arrayBuffer()).toString('base64'),type:value.type};
  if(Array.isArray(value))return Promise.all(value.map(pack));
  if(value&&typeof value==='object')return Object.fromEntries(await Promise.all(Object.entries(value).map(async([k,v])=>[k,await pack(v)])));
  return value;
}
function unpack(value){
  if(value&&typeof value==='object'&&typeof value.$omniBlob==='string')return new Blob([Buffer.from(value.$omniBlob,'base64')],{type:value.type});
  if(Array.isArray(value))return value.map(unpack);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,unpack(v)]));
  return value;
}
export function createEvaluationStorage(folder){
  const path=key=>join(folder,createHash('sha256').update(key).digest('hex')+'.json');
  return {
    async get(key){try{return unpack(JSON.parse(await readFile(path(key),'utf8')));}catch(e){if(e.code==='ENOENT')return undefined;throw e;}},
    async put(key,value){await mkdir(folder,{recursive:true});const target=path(key),temp=target+'.'+randomUUID()+'.tmp';await writeFile(temp,JSON.stringify(await pack(value)));await rename(temp,target);},
  };
}
