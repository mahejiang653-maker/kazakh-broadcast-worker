import {audioSummary,buildInstruct,decodeWav,jobFingerprint,joinOmniWavs,OMNI_LOCK,planOmniText,sha256} from './omnivoice-lab';
import type {OmniJobSpec,OmniReference,OmniChunk,OmniSettings,OmniModel,OmniTransport,VoiceDesign} from './omnivoice-lab';

export type SegmentState={status:'pending'|'generating'|'complete'|'failed';attempts:number;error?:string;seconds?:number};
export type OmniJobState={id:string;version:string;status:'running'|'complete'|'paused'|'failed';chunks:OmniChunk[];segments:SegmentState[];anchor?:OmniReference;updated:number};
export type JobStorage={get<T>(key:string):Promise<T|undefined>;put(key:string,value:unknown):Promise<void>};
export type SegmentRequest={text:string;model:OmniModel;transport:OmniTransport;mode:'design'|'clone';voice:VoiceDesign;instruct:string;settings:OmniSettings;reference:OmniReference|null;index:number;attempt:number;jobId:string;usage:'noncommercial-research'};

export const browserJobStorage:JobStorage={
  async get<T>(key:string){const db=await openDb();try{return await new Promise<T|undefined>((resolve,reject)=>{const r=db.transaction('data').objectStore('data').get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}finally{db.close();}},
  async put(key:string,value:unknown){const db=await openDb();try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction('data','readwrite');tx.objectStore('data').put(value,key);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??new Error('无法保存任务。'));});}finally{db.close();}},
};
async function openDb(){return new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('qazaq-omnivoice-lab-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('data');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(new Error('请关闭另一个配音页面后重试。'));});}

export async function runOmniJob(spec:OmniJobSpec,store:JobStorage,synthesize:(body:SegmentRequest,signal:AbortSignal)=>Promise<Blob>,onProgress:((state:OmniJobState)=>void)|undefined,signal:AbortSignal,retryIndex?:number){
  const check=()=>{if(signal.aborted)throw new Error('任务已暂停，已完成的段落已保存。');};check();
  if(spec.mode==='clone'&&(!spec.reference?.authorized||!spec.reference.text.trim()))throw new Error('需要本人或已授权的参考音频及准确文字。');
  const id=await jobFingerprint(spec),key=`job:${id}`;
  // Persist the full condition as well as WAV parts, so a reload can restore
  // the manuscript, reference and settings without retyping a long article.
  await store.put('last-spec',spec);
  await store.put(`spec:${id}`,spec);
  let state=await store.get<OmniJobState>(key);
  const chunks=planOmniText(spec.text,{strategy:spec.strategy,targetSeconds:spec.targetSeconds});
  if(!state)state={id,version:OMNI_LOCK.version,status:'running',chunks,segments:chunks.map(()=>({status:'pending',attempts:0})),updated:Date.now()};
  if(state.chunks.length!==chunks.length||state.version!==OMNI_LOCK.version)throw new Error('任务条件已变化，请新建任务。');
  if(retryIndex!==undefined){
    if(!Number.isInteger(retryIndex)||!state.segments[retryIndex])throw new Error('无效段落。');
    if(retryIndex===0&&spec.anchorDesign&&state.anchor)throw new Error('第一段是固定主播参考；更换参考需新建任务，避免后续音色条件混用。');
    if(state.segments[retryIndex].attempts>=2)throw new Error('本段已达到两次生成上限。');
    state.segments[retryIndex].status='pending';
  }
  const publish=async()=>{state!.updated=Date.now();await store.put(key,state);onProgress?.(structuredClone(state!));};
  state.status='running';await publish();
  try{
    for(let index=0;index<chunks.length;index++){
      check();let segment=state.segments[index];
      if(segment.status==='complete'){
        if(await store.get<Blob>(`part:${id}:${index}`))continue;
        segment={...segment,status:'pending'};state.segments[index]=segment;
      }
      // An interrupted request may still finish into the server cache. Reuse
      // its attempt/seed identity after a hard reload instead of creating a variant.
      if(segment.status==='generating'){segment.attempts=Math.max(0,segment.attempts-1);segment.status='pending';}
      if(segment.attempts>=2)throw new Error(`第 ${index+1} 段已达到两次上限；请检查服务或调整任务。`);
      segment.status='generating';segment.attempts++;segment.error=undefined;await publish();
      try{
        const reference=spec.reference??state.anchor??null;
        const audio=await synthesize({text:chunks[index].text,model:spec.model,transport:spec.transport,mode:reference?'clone':spec.mode,
          voice:spec.voice,instruct:buildInstruct(spec.voice),settings:spec.settings,reference,index,attempt:segment.attempts,jobId:id,usage:'noncommercial-research'},signal);
        check();const decoded=decodeWav(await audio.arrayBuffer()),stats=audioSummary(decoded.samples);
        const rate=chunks[index].text.trim().split(/\s+/u).length/stats.seconds;
        if(stats.seconds<.3||stats.speechSeconds<.2||stats.clippedFraction>.0025||rate<.12||rate>8)throw new Error('本段存在静音、削波或明显时长异常，请局部重试；完整性仍需听审/转写核验。');
        await store.put(`part:${id}:${index}`,audio);
        if(index===0&&spec.mode==='design'&&spec.anchorDesign&&chunks.length>1){
          if(stats.seconds>30)throw new Error('首段超过 30 秒，请选择更短的语义分段以建立固定主播参考。');
          state.anchor={audio,hash:await sha256(await audio.arrayBuffer()),text:chunks[0].text,authorized:true,source:'synthetic'};
        }
        segment.status='complete';segment.seconds=stats.seconds;await publish();
      }catch(error){if(signal.aborted)segment.attempts=Math.max(0,segment.attempts-1);segment.status=signal.aborted?'pending':'failed';segment.error=error instanceof Error?error.message:'本段生成失败。';throw error;}
    }
    check();const parts=[];
    for(let i=0;i<chunks.length;i++){const audio=await store.get<Blob>(`part:${id}:${i}`);if(!audio)throw new Error('音频不完整，不能导出。');parts.push({audio,boundary:chunks[i].boundary});}
    const audio=await joinOmniWavs(parts);check();state.status='complete';await publish();return {audio,state};
  }catch(error){state.status=signal.aborted?'paused':'failed';await publish();throw error;}
}

export async function referencePayload(reference:OmniReference|null){
  if(!reference)return null;
  if(!reference.authorized)throw new Error('参考声音尚未确认授权。');
  const bytes=new Uint8Array(await reference.audio.arrayBuffer());let raw='';for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return {audioBase64:btoa(raw),hash:reference.hash,text:reference.text,authorized:reference.authorized,source:reference.source};
}
export async function synthesizeOmniSegment(body:SegmentRequest,signal:AbortSignal){
  const reference=await referencePayload(body.reference);
  const response=await fetch('/api/omnivoice-lab',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,reference}),signal});
  if(!response.ok){const data=await response.json().catch(()=>null);throw new Error(data?.error??`生成服务返回 ${response.status}。`);}
  if(!response.headers.get('Content-Type')?.includes('audio/wav'))throw new Error('服务未返回 WAV 音频。');
  return response.blob();
}
